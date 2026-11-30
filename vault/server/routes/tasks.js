'use strict';

const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const Anthropic = require('@anthropic-ai/sdk');
const { callModel } = require('../services/callModel');
const { getModelsForUser } = require('../services/modelResolver');
const { logUsage } = require('../utils/logUsage');
const crypto = require('crypto');
const { ownedTaskIds, ownsTask } = require('../utils/ownership');
const bin = require('../services/recycleBin');
const { snapshotTask } = require('../services/recycleBin/adapters/tasks');

// Ownership. Every route that addresses a task, a subtask, a comment or a dependency by id works only on
// the caller's own tasks. A task is theirs if it, or the task it is a subtask of, carries their user id
// (template-made subtasks have none of their own). Someone else's behave exactly like ones that do not
// exist: the same 404, or the same empty result the route already gave for a missing record.
const {
  createAttachmentUpload, rejectIfDisguisedExecutable, assertWithinQuota,
  insertAttachment, attachmentsForEntity, deleteAttachmentsForEntityIds,
} = require('../utils/attachments');

// docs/crm-deals-schema.md §11 — same shared policy as touchpoint attachments.
const uploadTaskAttachment = createAttachmentUpload(req => `tasks/${req.params.id}`);

const anthropic = new Anthropic();

async function callModelWithUsage(req, modelId, prompt, options = {}) {
  const result = await callModel(modelId, prompt, { ...options, returnUsage: true });
  logUsage({ userId: req.user?.id, model: modelId, inputTokens: result.inputTokens, outputTokens: result.outputTokens, latencyMs: result.latencyMs, feature: 'tasks' });
  return result.text;
}

async function streamModelSSE(res, { userId, modelId, system, userContent, maxTokens, onError }) {
  if (!modelId.startsWith('claude-')) {
    try {
      const result = await callModel(modelId, userContent, { maxTokens, ...(system ? { system } : {}), returnUsage: true });
      logUsage({ userId, model: modelId, inputTokens: result.inputTokens, outputTokens: result.outputTokens, latencyMs: result.latencyMs, feature: 'tasks' });
      res.write(`data: ${JSON.stringify(result.text || '')}\n\n`);
    } catch (err) {
      if (onError) onError(err);
    }
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }
  const params = { model: modelId, max_tokens: maxTokens, messages: [{ role: 'user', content: userContent }] };
  if (system) params.system = system;
  const stream = anthropic.messages.stream(params);
  stream.on('text', (text) => { res.write(`data: ${JSON.stringify(text)}\n\n`); });
  stream.on('finalMessage', (message) => {
    logUsage({ userId, model: modelId, inputTokens: message?.usage?.input_tokens, outputTokens: message?.usage?.output_tokens, feature: 'tasks' });
    res.write('data: [DONE]\n\n');
    res.end();
  });
  stream.on('error', (err) => { if (onError) onError(err); res.write('data: [DONE]\n\n'); res.end(); });
}

async function getTags(taskId) {
  const { rows } = await pool.query('SELECT tag FROM task_tags WHERE "taskId"=$1', [taskId]);
  return rows.map(r => r.tag);
}

async function getSubtaskStats(taskId) {
  const { rows } = await pool.query('SELECT status FROM tasks WHERE "parentTaskId"=$1', [taskId]);
  return { subtaskCount: rows.length, subtaskDone: rows.filter(s => s.status === 'done').length };
}

async function getKrInfo(keyResultId) {
  if (!keyResultId) return { keyResultTitle: null, objectiveTitle: null };
  const { rows } = await pool.query(
    'SELECT kr.title as "krTitle", o.title as "objTitle" FROM key_results kr LEFT JOIN objectives o ON o.id = kr."objectiveId" WHERE kr.id = $1',
    [keyResultId]
  );
  const kr = rows[0];
  return { keyResultTitle: kr?.krTitle || null, objectiveTitle: kr?.objTitle || null };
}

async function getBlockerCount(taskId) {
  const { rows } = await pool.query(
    "SELECT COUNT(*) as c FROM task_dependencies td JOIN tasks t ON t.id = td.\"blockedByTaskId\" WHERE td.\"taskId\" = $1 AND t.status != 'done'",
    [taskId]
  );
  return Number(rows[0]?.c || 0);
}

async function getSourceSessionTitle(sessionId) {
  if (!sessionId) return null;
  const { rows } = await pool.query('SELECT title FROM sessions WHERE "sessionId"=$1', [sessionId]);
  return rows[0]?.title || null;
}

async function getSourceNoteTitle(noteId, userId) {
  if (!noteId) return null;
  const { rows } = await pool.query('SELECT title FROM notes WHERE id=$1 AND user_id=$2', [noteId, userId]);
  return rows[0]?.title || null;
}

// tickets are shared by everyone with Tickets, so no owner filter; the page shows the link only to people with Tickets
async function getSourceTicketTitle(ticketId) {
  if (!ticketId) return null;
  const { rows } = await pool.query('SELECT title FROM tickets WHERE id=$1', [ticketId]);
  return rows[0]?.title || null;
}

async function buildTask(row) {
  const [tags, subtaskStats, krInfo, blockerCount, sourceSessionTitle, attachments, sourceNoteTitle, sourceTicketTitle] = await Promise.all([
    getTags(row.id),
    getSubtaskStats(row.id),
    getKrInfo(row.keyResultId),
    getBlockerCount(row.id),
    getSourceSessionTitle(row.sourceSessionId),
    attachmentsForEntity('task', row.id),
    getSourceNoteTitle(row.sourceNoteId, row.userId),
    getSourceTicketTitle(row.ticketId),
  ]);
  return { ...row, tags, ...subtaskStats, ...krInfo, blockerCount, sourceSessionTitle, attachments, sourceNoteTitle, sourceTicketTitle };
}

// A repeating task that has just been finished makes its next occurrence (same title, notes, tags, next date).
async function spawnNextRecurrence(updatedTask, userId) {
  if (!updatedTask.recurrence || updatedTask.recurrence === 'none') return;
  // Use dueDate if set, otherwise use today as the base for the next occurrence
  const baseDate = updatedTask.dueDate
    ? updatedTask.dueDate.slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const nextDate = calculateNextDate(baseDate, updatedTask.recurrence);
  if (!nextDate) return;
  const newCount = (updatedTask.recurrenceCount || 0) + 1;
  const { rows: recurrInserted } = await pool.query(
    "INSERT INTO tasks (title,notes,status,priority,category,\"projectId\",recurrence,\"recurrenceConfig\",\"dueDate\",\"order\",\"recurrenceCount\",\"recurrenceGroupId\",\"userId\",\"updatedAt\") VALUES ($1,$2,'todo',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW()) RETURNING id",
    [updatedTask.title, updatedTask.notes, updatedTask.priority, updatedTask.category, updatedTask.projectId, updatedTask.recurrence, updatedTask.recurrenceConfig, nextDate, updatedTask.order, newCount, updatedTask.recurrenceGroupId || null, userId]
  );
  const newTaskId = recurrInserted[0].id;
  const tags = await getTags(updatedTask.id);
  for (const tag of tags) {
    await pool.query('INSERT INTO task_tags ("taskId",tag) VALUES ($1,$2)', [newTaskId, tag]);
  }
}

// a task made from a ticket: the ticket's history notes it, and the ticket moves to Waiting or back (docs/tickets.md "Tasks move the ticket")
async function syncTicketFromTask(userId, taskId) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await require('../services/tickets').syncFromTask(db, userId, taskId);
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    console.error('[tasks] ticket sync failed:', err.message);
  } finally { db.release(); }
}

// Change a task's status on behalf of something that is not the task screen (a to-do ticked in a note, docs/notes.md "Live to-dos"): the
// same follow-ups as ticking it in Tasks (activity log, the next repeat, contract obligations, fitness sessions). Returns the task, or null
// if it is not this person's or is already in that status.
// `via` names where the change came from in the task's activity log ("from a note", "from a chat card").
async function changeTaskStatus(userId, taskId, newStatus, via = 'from a note') {
  if (!['todo', 'in-progress', 'done'].includes(newStatus)) return null;
  const { rows: [task] } = await pool.query('SELECT * FROM tasks WHERE id=$1 AND "userId"=$2', [taskId, userId]);
  if (!task || task.status === newStatus) return null;
  await pool.query('UPDATE tasks SET status=$1,"updatedAt"=NOW() WHERE id=$2', [newStatus, taskId]);
  const labels = { todo: 'To Do', 'in-progress': 'In Progress', done: 'Done' };
  await pool.query("INSERT INTO task_comments (\"taskId\",type,content) VALUES ($1,'system',$2)", [taskId, `Status changed from ${labels[task.status] || task.status} to ${labels[newStatus]} (${via})`]);
  const { rows: [updated] } = await pool.query('SELECT * FROM tasks WHERE id=$1', [taskId]);
  const isNowDone = newStatus === 'done';
  const wasAlreadyDone = task.status === 'done';
  if (isNowDone && !wasAlreadyDone) await spawnNextRecurrence(updated, userId);
  if (isNowDone !== wasAlreadyDone) {
    try { await require('../services/contractReview/contractService').syncObligationStateFromTask(Number(taskId), isNowDone); } catch (err) { console.error('[tasks] obligation state sync failed:', err.message); }
    try { await require('../services/fitness/fitnessTasks').syncSessionFromTask(Number(taskId), isNowDone); } catch (err) { console.error('[tasks] fitness sync failed:', err.message); }
    await syncTicketFromTask(userId, taskId);
  }
  // a task sent from a Plan: its plan step takes the same status (docs/plans.md "Send to Tasks")
  try { await require('../services/planTasks').syncStepFromTask(Number(taskId), newStatus); } catch (err) { console.error('[tasks] plan step sync failed:', err.message); }
  return updated;
}

function calculateNextDate(dateStr, recurrence) {
  const d = new Date(dateStr + 'T00:00:00Z');
  switch (recurrence) {
    case 'daily': d.setUTCDate(d.getUTCDate() + 1); break;
    case 'weekly': d.setUTCDate(d.getUTCDate() + 7); break;
    case 'fortnightly': d.setUTCDate(d.getUTCDate() + 14); break;
    case 'monthly': d.setUTCMonth(d.getUTCMonth() + 1); break;
    case 'quarterly': d.setUTCMonth(d.getUTCMonth() + 3); break;
    case 'annually': d.setUTCFullYear(d.getUTCFullYear() + 1); break;
    default: return null;
  }
  return d.toISOString().slice(0, 10);
}

// GET /api/tasks — top-level tasks with optional filters
router.get('/', async (req, res) => {
  try {
    const { status, priority, category, projectId, tag, dueBefore, dueAfter, search, activityStatus } = req.query;
    let sql = 'SELECT * FROM tasks WHERE "parentTaskId" IS NULL AND "userId"=$1';
    const p = [req.user.id];
    let idx = 2;
    if (status) { sql += ` AND status=$${idx++}`; p.push(status); }
    if (priority) { sql += ` AND priority=$${idx++}`; p.push(priority); }
    if (category) { sql += ` AND category=$${idx++}`; p.push(category); }
    if (projectId) { sql += ` AND "projectId"=$${idx++}`; p.push(Number(projectId)); }
    if (dueBefore) { sql += ` AND "dueDate"<=$${idx++}`; p.push(dueBefore); }
    if (dueAfter) { sql += ` AND "dueDate">=$${idx++}`; p.push(dueAfter); }
    if (search) { sql += ` AND (title ILIKE $${idx} OR notes ILIKE $${idx + 1})`; p.push(`%${search}%`, `%${search}%`); idx += 2; }
    if (tag) { sql += ` AND id IN (SELECT "taskId" FROM task_tags WHERE tag=$${idx++})`; p.push(tag); }
    if (activityStatus) { sql += ` AND "activityStatus"=$${idx++}`; p.push(activityStatus); }
    sql += ' ORDER BY "order" ASC NULLS LAST, CASE priority WHEN \'high\' THEN 1 WHEN \'medium\' THEN 2 ELSE 3 END, "dueDate" ASC NULLS LAST, "createdAt" DESC';
    const { rows } = await pool.query(sql, p);
    res.json(await Promise.all(rows.map(buildTask)));
  } catch (err) {
    console.error('[tasks GET]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tasks/:id/subtasks
router.get('/:id/subtasks', async (req, res) => {
  try {
    if (!(await ownsTask(req.user.id, req.params.id))) return res.json([]);
    const { rows } = await pool.query('SELECT * FROM tasks WHERE "parentTaskId"=$1 ORDER BY "createdAt" ASC', [req.params.id]);
    res.json(await Promise.all(rows.map(buildTask)));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/tasks/reorder — must be before /:id to avoid route conflict
router.put('/reorder', async (req, res) => {
  try {
    const { items } = req.body; // [{ id, order }]
    if (!Array.isArray(items)) return res.status(400).json({ error: 'items array required' });
    const mine = new Set(await ownedTaskIds(req.user.id, items.map(i => i && i.id)));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const { id, order } of items) {
        if (!mine.has(Number(id))) continue;
        await client.query('UPDATE tasks SET "order"=$1, "updatedAt"=NOW() WHERE id=$2', [order, id]);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[tasks reorder]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/tasks/bulk — bulk update — must be before /:id to avoid route conflict
router.put('/bulk', async (req, res) => {
  try {
    const { ids, updates } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: 'ids array required' });
    const allowed = ['status', 'priority', 'category'];
    const sets = allowed.filter(k => k in updates);
    if (sets.length === 0) return res.status(400).json({ error: 'no valid update fields' });
    const setClauses = sets.map((k, i) => `${k}=$${i + 1}`).join(', ');
    const setValues = sets.map(k => updates[k]);
    const idPlaceholder = `$${sets.length + 1}`;
    const mine = await ownedTaskIds(req.user.id, ids);
    const { rows: before } = mine.length ? await pool.query('SELECT id, status FROM tasks WHERE id = ANY($1::int[])', [mine.map(Number)]) : { rows: [] };
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const id of mine) {
        await client.query(
          `UPDATE tasks SET ${setClauses}, "updatedAt"=NOW() WHERE id=${idPlaceholder}`,
          [...setValues, id]
        );
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    // a Fitness session's task completed or reopened in bulk: carry it to the session (same bridge as the single-task route)
    if ('status' in updates) {
      const { syncSessionFromTask } = require('../services/fitness/fitnessTasks');
      for (const id of mine) await syncSessionFromTask(Number(id), updates.status === 'done');
      // tasks sent from a Plan: their plan steps take the same status
      const { syncStepFromTask } = require('../services/planTasks');
      for (const id of mine) await syncStepFromTask(Number(id), updates.status).catch((err) => { console.error('[tasks] plan step sync failed:', err.message); });
      for (const b of before) if ((b.status === 'done') !== (updates.status === 'done')) await syncTicketFromTask(req.user.id, b.id);
    }
    res.json({ ok: true, updated: mine.length });
  } catch (err) {
    console.error('[tasks bulk update]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/tasks/bulk — bulk delete — must be before /:id to avoid route conflict
router.delete('/bulk', async (req, res) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: 'ids array required' });
    // Only the caller's own tasks are touched; ids that are not theirs are skipped, as if they did not exist.
    const mine = await ownedTaskIds(req.user.id, ids);
    // Each task goes to the shared recycle bin (30 days) with its subtasks, tags, comments and files, one bin item per task.
    // A subtask picked along with its parent travels inside the parent's item, not as a second one.
    const client = await pool.connect();
    const binIds = [];
    try {
      await client.query('BEGIN');
      const { rows: parents } = await client.query('SELECT id, "parentTaskId" FROM tasks WHERE id = ANY($1::int[])', [mine]);
      const picked = new Set(parents.map(p => p.id));
      for (const id of parents.filter(p => !picked.has(p.parentTaskId)).map(p => p.id)) {
        const snap = await snapshotTask(client, req.user.id, id);
        if (!snap) continue;
        binIds.push(await bin.moveToBin(client, { userId: req.user.id, type: 'task', id, title: snap.title, detail: snap.detail, payload: snap.payload }));
        await client.query('DELETE FROM tasks WHERE id=$1 AND "userId"=$2', [id, req.user.id]); // its subtasks go with it (ON DELETE CASCADE)
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    res.json({ ok: true, deleted: mine.length, binIds, retentionDays: bin.RETENTION_DAYS });
  } catch (err) {
    console.error('[tasks bulk delete]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tasks/morning-digest — must be before /:id routes
router.get('/morning-digest', async (req, res) => {
  try {
    const todayStart = new Date().toISOString().slice(0, 10);
    const todayEnd = todayStart + 'T23:59:59';
    const { rows: overdueRows } = await pool.query(
      `SELECT t.*, COALESCE(c.name, c2.name) AS "clientName" FROM tasks t
       LEFT JOIN projects p ON p.id = t."projectId"
       LEFT JOIN clients c ON c.id = p."clientId"
       LEFT JOIN clients c2 ON c2.id = t."clientId"
       WHERE t."parentTaskId" IS NULL AND t."userId"=$1 AND t.status IN ('todo','in-progress') AND t."dueDate" IS NOT NULL AND t."dueDate" < $2
       ORDER BY t."dueDate" ASC, CASE t.priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END LIMIT 10`,
      [req.user.id, todayStart]
    );
    const { rows: todayRows } = await pool.query(
      `SELECT t.*, COALESCE(c.name, c2.name) AS "clientName" FROM tasks t
       LEFT JOIN projects p ON p.id = t."projectId"
       LEFT JOIN clients c ON c.id = p."clientId"
       LEFT JOIN clients c2 ON c2.id = t."clientId"
       WHERE t."parentTaskId" IS NULL AND t."userId"=$1 AND t.status IN ('todo','in-progress') AND t."dueDate" >= $2 AND t."dueDate" <= $3
       ORDER BY t."dueDate" ASC, CASE t.priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END LIMIT 10`,
      [req.user.id, todayStart, todayEnd]
    );
    const overdue = await Promise.all(overdueRows.map(buildTask));
    const today = await Promise.all(todayRows.map(buildTask));
    let suggestion = '';
    if (overdue.length > 0 || today.length > 0) {
      const lines = [
        ...overdue.map(t => `[OVERDUE] ${t.title} (${t.priority} priority, due ${t.dueDate?.slice(0, 10)})`),
        ...today.map(t => `[TODAY] ${t.title} (${t.priority} priority${t.dueDate?.includes('T') ? ', at ' + t.dueDate.slice(11, 16) : ''})`),
      ];
      try {
        const { light: lightModel } = await getModelsForUser(req.user?.id);
        suggestion = await callModelWithUsage(
          req,
          lightModel,
          `My tasks:\n${lines.join('\n')}\n\nWhat should I focus on first?`,
          { maxTokens: 150, system: 'You are a productivity assistant. Given the user\'s task list, recommend what to focus on first today and explain briefly why in 2-3 sentences. Be direct and specific.' }
        );
      } catch { suggestion = ''; }
    }
    res.json({ overdue, today, suggestion });
  } catch (err) {
    console.error('[morning-digest]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tasks/:id — was missing; needed by Addendum 2's outcome-logging
// prompt (fetches a completed task's title to display, since it may no
// longer be in any open-tasks list by the time the user gets there). Placed
// after every plain named GET route (morning-digest above) per this file's
// "named routes before /:id" convention — a /:id declared earlier would
// shadow GET /morning-digest by matching "morning-digest" as an id.
router.get('/:id', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM tasks WHERE id=$1 AND "userId"=$2', [req.params.id, req.user.id]);
    if (!rows[0]) return res.status(404).json({ error: 'not found' });
    res.json(await buildTask(rows[0]));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks/weekly-review-suggestions — SSE stream — must be before /:id routes
router.post('/weekly-review-suggestions', async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM tasks WHERE status != 'done' AND \"parentTaskId\" IS NULL AND \"userId\"=$1 ORDER BY CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, \"dueDate\" ASC NULLS LAST LIMIT 20",
      [req.user.id]
    );
    const tasks = await Promise.all(rows.map(buildTask));
    if (tasks.length === 0) {
      res.json({ text: 'No open tasks found. You\'re all caught up — use the new week to plan fresh goals!' });
      return;
    }
    const lines = tasks.map(t =>
      `- ${t.title} [${t.priority} priority, status: ${t.status}${t.dueDate ? ', due ' + t.dueDate.slice(0, 10) : ''}${t.estimatedMinutes ? ', ~' + t.estimatedMinutes + 'min' : ''}]`
    ).join('\n');
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    const { light: lightModel } = await getModelsForUser(req.user?.id);
    await streamModelSSE(res, {
      userId: req.user?.id,
      modelId: lightModel,
      system: 'You are a productivity coach. Based on the user\'s open tasks, give 3-5 concrete, actionable suggestions for the coming week. Be specific, encouraging, and prioritise by impact. Use bullet points.',
      userContent: `Here are my open tasks:\n${lines}\n\nWhat should I focus on this week?`,
      maxTokens: 400,
      onError: (err) => console.error('[weekly-review-suggestions]', err),
    });
  } catch (err) {
    console.error('[weekly-review-suggestions]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks/suggest — infer priority and due date from selected text using Haiku
router.post('/suggest', async (req, res) => {
  const { text, context } = req.body;
  if (!text?.trim()) return res.status(400).json({ error: 'text required' });
  try {
    const today = new Date().toISOString().slice(0, 10);
    const contextBlock = context ? `\n\nSurrounding context:\n${context.substring(0, 400)}` : '';
    const { light: lightModel } = await getModelsForUser(req.user?.id);
    const raw = await callModelWithUsage(
      req,
      lightModel,
      `Today is ${today}. Based on this task: "${text.substring(0, 200)}"${contextBlock}\n\nSuggest a priority and due date. Reply with only valid JSON, no markdown: {"priority":"high"|"medium"|"low","dueDate":"YYYY-MM-DD"|null}`,
      { maxTokens: 60 }
    ) || '{}';
    const parsed = JSON.parse(raw);
    res.json({
      priority: ['high', 'medium', 'low'].includes(parsed.priority) ? parsed.priority : 'medium',
      dueDate: parsed.dueDate || null,
    });
  } catch (err) {
    res.json({ priority: 'medium', dueDate: null });
  }
});

// POST /api/tasks/import — bulk CSV import — must be before /:id routes
router.post('/import', async (req, res) => {
  try {
    const { tasks: rows } = req.body;
    if (!Array.isArray(rows) || rows.length === 0) return res.status(400).json({ error: 'tasks array required' });
    const validStatuses = ['todo', 'in-progress', 'done'];
    const validPriorities = ['high', 'medium', 'low'];
    let created = 0, skipped = 0;
    const errors = [];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (let i = 0; i < rows.length; i++) {
        const t = rows[i];
        if (!t.title || !t.title.trim()) { errors.push({ row: i + 1, reason: 'title required' }); skipped++; continue; }
        const status = validStatuses.includes(t.status) ? t.status : 'todo';
        const priority = validPriorities.includes(t.priority) ? t.priority : 'medium';
        let projectId = null;
        if (t.projectId) {
          const { rows: projRows } = await client.query('SELECT id FROM projects WHERE id=$1', [Number(t.projectId)]);
          projectId = projRows[0] ? Number(t.projectId) : null;
        }
        const { rows: inserted } = await client.query(
          'INSERT INTO tasks (title,notes,status,priority,category,"projectId","dueDate","estimatedMinutes","timeSpentMinutes","isMilestone","userId","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW()) RETURNING id',
          [
            t.title.trim(), t.notes || null, status, priority,
            t.category || null, projectId, t.dueDate || null,
            t.estimatedMinutes != null ? Number(t.estimatedMinutes) : null,
            t.timeSpentMinutes != null ? Number(t.timeSpentMinutes) : 0,
            t.isMilestone ? 1 : 0,
            req.user.id,
          ]
        );
        const taskId = inserted[0].id;
        if (t.tags) {
          const tags = String(t.tags).split(',').map(s => s.trim()).filter(Boolean);
          for (const tag of tags) {
            await client.query('INSERT INTO task_tags ("taskId",tag) VALUES ($1,$2)', [taskId, tag]);
          }
        }
        created++;
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    res.json({ created, skipped, errors });
  } catch (err) {
    console.error('[tasks import]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks/:id/share — generate share token — must be before /:id routes
router.post('/:id/share', async (req, res) => {
  try {
    if (!(await ownsTask(req.user.id, req.params.id))) return res.status(404).json({ error: 'not found' });
    const { rows } = await pool.query('SELECT id, "shareToken" FROM tasks WHERE id=$1', [req.params.id]);
    const task = rows[0];
    if (!task) return res.status(404).json({ error: 'not found' });
    const token = task.shareToken || crypto.randomBytes(16).toString('hex');
    if (!task.shareToken) {
      await pool.query('UPDATE tasks SET "shareToken"=$1, "updatedAt"=NOW() WHERE id=$2', [token, req.params.id]);
    }
    const appUrl = process.env.APP_URL || 'https://curam-vault.up.railway.app';
    res.json({ shareUrl: `${appUrl}/shared/task/${token}`, token });
  } catch (err) {
    console.error('[tasks share]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/tasks/:id/share — revoke share token — must be before /:id routes
router.delete('/:id/share', async (req, res) => {
  try {
    if (!(await ownsTask(req.user.id, req.params.id))) return res.status(404).json({ error: 'not found' });
    const { rows } = await pool.query('SELECT id FROM tasks WHERE id=$1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'not found' });
    await pool.query('UPDATE tasks SET "shareToken"=NULL, "updatedAt"=NOW() WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[tasks unshare]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks/extract — extract tasks from a chat session — must be before /:id routes
router.post('/extract', async (req, res) => {
  try {
    const { sessionId, projectId } = req.body;
    if (!sessionId) return res.status(400).json({ error: 'sessionId required' });
    const { rows: msgRows } = await pool.query(
      'SELECT role, content FROM messages WHERE "sessionId"=$1 ORDER BY "createdAt" DESC LIMIT 20',
      [sessionId]
    );
    if (msgRows.length === 0) return res.status(400).json({ error: 'no messages found' });
    const messages = msgRows.reverse();
    const conversation = messages.map(m => `${m.role}: ${m.content}`).join('\n\n');
    const { light: lightModel } = await getModelsForUser(req.user?.id);
    const raw = await callModelWithUsage(
      req,
      lightModel,
      conversation,
      { maxTokens: 2048, system: 'You are a task extraction assistant. Read this conversation and extract all action items, next steps, and tasks mentioned. Return ONLY a valid JSON array of task objects with fields: title, priority (high/medium/low), category, dueDate (ISO string or null), notes. No other text.' }
    ) || '[]';
    let extracted;
    try {
      const clean = raw.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '').trim();
      extracted = JSON.parse(clean);
      if (!Array.isArray(extracted)) throw new Error('not array');
    } catch {
      return res.status(422).json({ error: 'AI returned invalid JSON', raw });
    }
    const created = [];
    for (const t of extracted) {
      if (!t.title) continue;
      const { rows: inserted } = await pool.query(
        "INSERT INTO tasks (title,notes,status,priority,category,\"projectId\",\"dueDate\",\"sourceSessionId\",\"userId\",\"updatedAt\") VALUES ($1,$2,'todo',$3,$4,$5,$6,$7,$8,NOW()) RETURNING id",
        [t.title, t.notes || null, t.priority || 'medium', t.category || null, projectId || null, t.dueDate || null, sessionId, req.user.id]
      );
      const id = inserted[0].id;
      const { rows: newTask } = await pool.query('SELECT * FROM tasks WHERE id=$1', [id]);
      created.push(await buildTask(newTask[0]));
    }
    res.json({ tasks: created, count: created.length });
  } catch (err) {
    console.error('[tasks extract]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks/ai-generate — must be before /:id routes
router.post('/ai-generate', async (req, res) => {
  try {
    const { prompt, projectId, parentTaskId: aiParentId } = req.body;
    if (!prompt) return res.status(400).json({ error: 'prompt required' });
    const systemPrompt = aiParentId
      ? 'You are a task planning assistant. Generate subtasks for the given task. Return ONLY a valid JSON array of objects with fields: title, notes (optional), estimatedMinutes (number of minutes or null). No other text.'
      : 'You are a task planning assistant. Extract or generate a structured task list from the user input. Return ONLY a valid JSON array of task objects with fields: title, notes (optional), priority (high/medium/low), category (optional), dueDate (ISO date string or null), estimatedMinutes (number of minutes or null). No other text.';
    const { light: lightModel } = await getModelsForUser(req.user?.id);
    const raw = await callModelWithUsage(
      req,
      lightModel,
      prompt,
      { maxTokens: 2048, system: systemPrompt }
    ) || '[]';
    let aiTasks;
    try {
      const clean = raw.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '').trim();
      aiTasks = JSON.parse(clean);
      if (!Array.isArray(aiTasks)) throw new Error('not array');
    } catch {
      return res.status(422).json({ error: 'AI returned invalid JSON', raw });
    }
    const created = [];
    for (const t of aiTasks) {
      if (!t.title) continue;
      const { rows: inserted } = await pool.query(
        "INSERT INTO tasks (title,notes,status,priority,category,\"projectId\",\"parentTaskId\",\"dueDate\",\"estimatedMinutes\",\"userId\",\"updatedAt\") VALUES ($1,$2,'todo',$3,$4,$5,$6,$7,$8,$9,NOW()) RETURNING id",
        [t.title, t.notes || null, t.priority || 'medium', t.category || null, projectId || null, aiParentId || null, t.dueDate || null, t.estimatedMinutes != null ? Number(t.estimatedMinutes) : null, req.user.id]
      );
      const taskId = inserted[0].id;
      if (!aiParentId && Array.isArray(t.subtasks)) {
        for (const sub of t.subtasks) {
          const title = typeof sub === 'string' ? sub : sub.title;
          if (title) {
            await pool.query(
              "INSERT INTO tasks (title,status,priority,\"parentTaskId\",\"updatedAt\") VALUES ($1,'todo','medium',$2,NOW())",
              [title, taskId]
            );
          }
        }
      }
      const { rows: newTask } = await pool.query('SELECT * FROM tasks WHERE id=$1', [taskId]);
      created.push(await buildTask(newTask[0]));
    }
    res.json(created);
  } catch (err) {
    console.error('[tasks ai-generate]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks/:id/duplicate — must be before /:id routes
router.post('/:id/duplicate', async (req, res) => {
  try {
    if (!(await ownsTask(req.user.id, req.params.id))) return res.status(404).json({ error: 'not found' });
    const { rows } = await pool.query('SELECT * FROM tasks WHERE id=$1', [req.params.id]);
    const task = rows[0];
    if (!task) return res.status(404).json({ error: 'not found' });
    const { rows: inserted } = await pool.query(
      `INSERT INTO tasks
        (title,notes,status,priority,category,"projectId",recurrence,"recurrenceConfig",
         "dueDate","estimatedMinutes","isUrgent","renewalDimension","keyResultId","isMilestone","order","userId","updatedAt")
       VALUES ($1,$2,'todo',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW()) RETURNING id`,
      [
        task.title + ' (copy)', task.notes, task.priority, task.category, task.projectId,
        task.recurrence, task.recurrenceConfig,
        task.dueDate, task.estimatedMinutes, task.isUrgent, task.renewalDimension, task.keyResultId,
        task.isMilestone || 0, task.order, req.user.id,
      ]
    );
    const newId = inserted[0].id;
    const tags = await getTags(task.id);
    for (const tag of tags) {
      await pool.query('INSERT INTO task_tags ("taskId",tag) VALUES ($1,$2)', [newId, tag]);
    }
    const { rows: subsRows } = await pool.query('SELECT * FROM tasks WHERE "parentTaskId"=$1 ORDER BY id', [task.id]);
    for (const sub of subsRows) {
      await pool.query(
        "INSERT INTO tasks (title,status,priority,\"estimatedMinutes\",\"parentTaskId\",\"updatedAt\") VALUES ($1,'todo',$2,$3,$4,NOW())",
        [sub.title, sub.priority, sub.estimatedMinutes, newId]
      );
    }
    const { rows: newTaskRows } = await pool.query('SELECT * FROM tasks WHERE id=$1', [newId]);
    res.json({ ...(await buildTask(newTaskRows[0])), _new: true });
  } catch (err) {
    console.error('[tasks duplicate]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tasks/:id/comments — must be before /:id routes
router.get('/:id/comments', async (req, res) => {
  try {
    if (!(await ownsTask(req.user.id, req.params.id))) return res.json([]);
    const { rows } = await pool.query('SELECT * FROM task_comments WHERE "taskId"=$1 ORDER BY "createdAt" ASC', [req.params.id]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks/:id/comments — must be before /:id routes
router.post('/:id/comments', async (req, res) => {
  try {
    if (!(await ownsTask(req.user.id, req.params.id))) return res.status(404).json({ error: 'not found' });
    const { rows } = await pool.query('SELECT id FROM tasks WHERE id=$1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'not found' });
    const { content, type = 'user' } = req.body;
    if (!content) return res.status(400).json({ error: 'content required' });
    const { rows: inserted } = await pool.query(
      'INSERT INTO task_comments ("taskId",type,content) VALUES ($1,$2,$3) RETURNING id',
      [req.params.id, type, content]
    );
    const { rows: comment } = await pool.query('SELECT * FROM task_comments WHERE id=$1', [inserted[0].id]);
    res.json(comment[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/tasks/comments/:commentId — must be before /:id routes
router.delete('/comments/:commentId', async (req, res) => {
  try {
    const { rows: [comment] } = await pool.query('SELECT "taskId" FROM task_comments WHERE id=$1', [req.params.commentId]);
    if (!comment || !(await ownsTask(req.user.id, comment.taskId))) return res.status(404).json({ error: 'not found' });
    await pool.query('DELETE FROM task_comments WHERE id=$1', [req.params.commentId]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tasks/:id/activity — CRM interactions logged against this task
// (docs/crm-activity-model.md Addendum 2). Only meaningful for a
// client-linked task, but harmless (empty array) otherwise.
router.get('/:id/activity', async (req, res) => {
  try {
    const { rows: [task] } = await pool.query('SELECT id FROM tasks WHERE id=$1 AND "userId"=$2', [req.params.id, req.user.id]);
    if (!task) return res.status(404).json({ error: 'not found' });

    const { rows } = await pool.query(`
      SELECT ci.id, ci.type, ci.date, ci.title, ci.note, cc.name AS "contactName"
      FROM client_interactions ci
      LEFT JOIN client_contacts cc ON cc.id = ci."contactId"
      WHERE ci."taskId"=$1
      ORDER BY ci.date DESC, ci."createdAt" DESC
    `, [req.params.id]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tasks/:id/dependencies
router.get('/:id/dependencies', async (req, res) => {
  try {
    if (!(await ownsTask(req.user.id, req.params.id))) return res.json({ blockers: [], dependents: [] });
    const { rows: blockers } = await pool.query(
      'SELECT t.id, t.title, t.status, t.priority FROM task_dependencies td JOIN tasks t ON t.id = td."blockedByTaskId" WHERE td."taskId" = $1',
      [req.params.id]
    );
    const { rows: dependents } = await pool.query(
      'SELECT t.id, t.title, t.status, t.priority FROM task_dependencies td JOIN tasks t ON t.id = td."taskId" WHERE td."blockedByTaskId" = $1',
      [req.params.id]
    );
    // Never list a task that is not the caller's, even if an old link points at one.
    const mine = new Set(await ownedTaskIds(req.user.id, [...blockers, ...dependents].map(r => r.id)));
    res.json({ blockers: blockers.filter(r => mine.has(r.id)), dependents: dependents.filter(r => mine.has(r.id)) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks/:id/dependencies
router.post('/:id/dependencies', async (req, res) => {
  try {
    const { blockedByTaskId } = req.body;
    if (!blockedByTaskId) return res.status(400).json({ error: 'blockedByTaskId required' });
    const taskId = Number(req.params.id);
    const blockerId = Number(blockedByTaskId);
    if (taskId === blockerId) return res.status(400).json({ error: 'task cannot block itself' });
    // Both tasks must be the caller's, checked before anything about dependencies is read or written.
    if (!(await ownsTask(req.user.id, taskId)) || !(await ownsTask(req.user.id, blockerId))) return res.status(404).json({ error: 'not found' });
    // BFS circular dependency check: if taskId is reachable from blockerId, adding this dep would create a cycle
    const visited = new Set();
    const queue = [blockerId];
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === taskId) return res.status(400).json({ error: 'circular dependency detected' });
      if (visited.has(current)) continue;
      visited.add(current);
      const { rows: upstream } = await pool.query('SELECT "blockedByTaskId" FROM task_dependencies WHERE "taskId" = $1', [current]);
      upstream.forEach(r => queue.push(r.blockedByTaskId));
    }
    await pool.query('INSERT INTO task_dependencies ("taskId", "blockedByTaskId") VALUES ($1,$2) ON CONFLICT DO NOTHING', [taskId, blockerId]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[task dependencies POST]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/tasks/:id/dependencies/:blockedByTaskId
router.delete('/:id/dependencies/:blockedByTaskId', async (req, res) => {
  try {
    if (!(await ownsTask(req.user.id, req.params.id))) return res.status(404).json({ error: 'not found' });
    await pool.query('DELETE FROM task_dependencies WHERE "taskId"=$1 AND "blockedByTaskId"=$2', [req.params.id, req.params.blockedByTaskId]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks
router.post('/', async (req, res) => {
  try {
    const { title, notes, status, priority, category, projectId, parentTaskId, dueDate, tags, recurrence, recurrenceConfig, estimatedMinutes, keyResultId, isUrgent, renewalDimension, sourceSessionId, activityStatus, isMilestone, clientId, dealId } = req.body;
    if (!title) return res.status(400).json({ error: 'title required' });
    const recurrenceGroupId = (recurrence && recurrence !== 'none') ? crypto.randomUUID() : null;
    const validActivityStatuses = ['none', 'started', 'paused', 'waiting'];
    const safeActivityStatus = validActivityStatuses.includes(activityStatus) ? activityStatus : 'none';
    const { rows } = await pool.query(
      'INSERT INTO tasks (title,notes,status,priority,category,"projectId","parentTaskId","dueDate",recurrence,"recurrenceConfig","estimatedMinutes","keyResultId","isUrgent","renewalDimension","sourceSessionId","recurrenceGroupId","activityStatus","isMilestone","clientId","dealId","userId","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,NOW()) RETURNING id',
      [title, notes || null, status || 'todo', priority || 'medium', category || null, projectId || null, parentTaskId || null, dueDate || null, recurrence || 'none', recurrenceConfig ? JSON.stringify(recurrenceConfig) : null, estimatedMinutes != null ? Number(estimatedMinutes) : null, keyResultId || null, isUrgent ? 1 : 0, renewalDimension || null, sourceSessionId || null, recurrenceGroupId, safeActivityStatus, isMilestone ? 1 : 0, clientId || null, dealId || null, req.user.id]
    );
    const id = rows[0].id;
    if (Array.isArray(tags)) {
      for (const tag of tags) {
        if (tag.trim()) await pool.query('INSERT INTO task_tags ("taskId",tag) VALUES ($1,$2)', [id, tag.trim()]);
      }
    }
    const { rows: newTask } = await pool.query('SELECT * FROM tasks WHERE id=$1', [id]);
    res.json(await buildTask(newTask[0]));
  } catch (err) {
    console.error('[tasks POST]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/tasks/:id
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: existing } = await pool.query('SELECT * FROM tasks WHERE id=$1 AND "userId"=$2', [id, req.user.id]);
    const task = existing[0];
    if (!task) return res.status(404).json({ error: 'not found' });
    const v = (k) => k in req.body ? req.body[k] : task[k];
    const rcfg = 'recurrenceConfig' in req.body
      ? (req.body.recurrenceConfig ? JSON.stringify(req.body.recurrenceConfig) : null)
      : task.recurrenceConfig;
    const newEstimated = 'estimatedMinutes' in req.body
      ? (req.body.estimatedMinutes != null ? Number(req.body.estimatedMinutes) : null)
      : task.estimatedMinutes;
    const newKeyResultId = 'keyResultId' in req.body
      ? (req.body.keyResultId != null ? Number(req.body.keyResultId) : null)
      : task.keyResultId;
    const newTimeSpent = 'timeSpentMinutes' in req.body
      ? (req.body.timeSpentMinutes != null ? Number(req.body.timeSpentMinutes) : 0)
      : task.timeSpentMinutes;
    const newIsUrgent = 'isUrgent' in req.body ? (req.body.isUrgent ? 1 : 0) : (task.isUrgent || 0);
    const newRenewalDimension = 'renewalDimension' in req.body ? (req.body.renewalDimension || null) : task.renewalDimension;
    const validActivityStatuses = ['none', 'started', 'paused', 'waiting'];
    const newActivityStatus = 'activityStatus' in req.body && validActivityStatuses.includes(req.body.activityStatus) ? req.body.activityStatus : (task.activityStatus || 'none');
    const newIsMilestone = 'isMilestone' in req.body ? (req.body.isMilestone ? 1 : 0) : (task.isMilestone || 0);
    await pool.query(
      'UPDATE tasks SET title=$1,notes=$2,status=$3,priority=$4,category=$5,"projectId"=$6,"parentTaskId"=$7,"dueDate"=$8,recurrence=$9,"recurrenceConfig"=$10,"estimatedMinutes"=$11,"keyResultId"=$12,"timeSpentMinutes"=$13,"isUrgent"=$14,"renewalDimension"=$15,"activityStatus"=$16,"isMilestone"=$17,"clientId"=$18,"dealId"=$19,"updatedAt"=NOW() WHERE id=$20',
      [v('title'), v('notes'), v('status'), v('priority'), v('category'), v('projectId'), v('parentTaskId'), v('dueDate'), v('recurrence'), rcfg, newEstimated, newKeyResultId, newTimeSpent, newIsUrgent, newRenewalDimension, newActivityStatus, newIsMilestone, v('clientId'), v('dealId'), id]
    );
    if (Array.isArray(req.body.tags)) {
      await pool.query('DELETE FROM task_tags WHERE "taskId"=$1', [id]);
      for (const tag of req.body.tags) {
        if (tag.trim()) await pool.query('INSERT INTO task_tags ("taskId",tag) VALUES ($1,$2)', [id, tag.trim()]);
      }
    }
    // Log activity for meaningful changes
    const logActivity = async (msg) => {
      await pool.query("INSERT INTO task_comments (\"taskId\",type,content) VALUES ($1,'system',$2)", [id, msg]);
    };
    if ('status' in req.body && req.body.status !== task.status) {
      const labels = { todo: 'To Do', 'in-progress': 'In Progress', done: 'Done' };
      await logActivity(`Status changed from ${labels[task.status] || task.status} to ${labels[req.body.status] || req.body.status}`);
      // a task sent from a Plan: its plan step takes the same status (docs/plans.md "Send to Tasks")
      try { await require('../services/planTasks').syncStepFromTask(Number(id), req.body.status); } catch (err) { console.error('[tasks] plan step sync failed:', err.message); }
    }
    if ('priority' in req.body && req.body.priority !== task.priority) {
      await logActivity(`Priority changed from ${task.priority} to ${req.body.priority}`);
    }
    if ('dueDate' in req.body && req.body.dueDate !== task.dueDate) {
      await logActivity(req.body.dueDate ? `Due date set to ${req.body.dueDate.slice(0, 10)}` : 'Due date removed');
    }
    // Handle recurrence: if marked done and has recurrence, create next occurrence
    const { rows: updatedRows } = await pool.query('SELECT * FROM tasks WHERE id=$1', [id]);
    const updatedTask = updatedRows[0];
    const wasAlreadyDone = task.status === 'done';
    const isNowDone = v('status') === 'done';
    if (isNowDone && !wasAlreadyDone) await spawnNextRecurrence(updatedTask, req.user.id);
    const { rows: finalRows } = await pool.query('SELECT * FROM tasks WHERE id=$1', [id]);
    const built = await buildTask(finalRows[0]);

    // Addendum 2 (docs/crm-activity-model.md): a CRM-linked task can be
    // completed from any of ~20 surfaces (Kanban, Calendar, mobile, etc.),
    // none of which know to prompt for a CRM outcome — so the prompt is
    // surfaced generically here, the one place every completion passes
    // through, and left to apiClient.js to act on.
    if (isNowDone && !wasAlreadyDone && updatedTask.clientId) {
      const { rows: [client] } = await pool.query('SELECT name FROM clients WHERE id=$1', [updatedTask.clientId]);
      if (client) {
        built.crmFollowUp = { clientId: updatedTask.clientId, clientName: client.name, taskId: updatedTask.id };
      }
    }

    // Contract Review: a Task created from "Send to Tasks" on an obligation
    // (ContractService.linkObligationToTask) should reflect back onto that
    // obligation when completed/reopened here — the one exception to the
    // otherwise one-directional touchpoint/obligation -> Task bridge.
    if (isNowDone !== wasAlreadyDone) {
      const { syncObligationStateFromTask } = require('../services/contractReview/contractService');
      await syncObligationStateFromTask(Number(id), isNowDone).catch((err) => {
        console.error('[tasks] obligation state sync failed:', err.message);
      });
    }

    // Fitness: a task that follows a planned session is open or closed together with that session, in both directions.
    if (isNowDone !== wasAlreadyDone) {
      const { syncSessionFromTask } = require('../services/fitness/fitnessTasks');
      await syncSessionFromTask(Number(id), isNowDone);
      const { rows: again } = await pool.query('SELECT * FROM tasks WHERE id=$1', [id]);
      if (again[0]) Object.assign(built, { status: again[0].status });
    }
    if (isNowDone !== wasAlreadyDone) await syncTicketFromTask(req.user.id, id);

    res.json(built);
  } catch (err) {
    console.error('[tasks PUT]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/tasks/:id
router.delete('/:id', async (req, res) => {
  const client = await pool.connect();
  const siblingIds = [];
  try {
    await client.query('BEGIN');
    // The task, its subtasks, tags, comments and files go to the shared recycle bin (30 days), so Undo can bring them back.
    const snap = await snapshotTask(client, req.user.id, Number(req.params.id) || 0);
    if (!snap) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Task not found' }); }
    const binId = await bin.moveToBin(client, { userId: req.user.id, type: 'task', id: snap.payload.task.id, title: snap.title, detail: snap.detail, payload: snap.payload });

    const groupId = snap.payload.task.recurrenceGroupId;
    if (req.query.stopSeries === 'true' && groupId) {
      // Stopping a series also removes the later, not-yet-done occurrences. Those are repeats of this task, so they are
      // removed for good (files included) rather than binned; only the task you deleted can be restored.
      const { rows: siblings } = await client.query(
        'SELECT id FROM tasks WHERE "recurrenceGroupId"=$1 AND status!=\'done\' AND id!=$2 AND "userId"=$3',
        [groupId, snap.payload.task.id, req.user.id]
      );
      for (const s of siblings) {
        const { rows: subs } = await client.query('SELECT id FROM tasks WHERE "parentTaskId"=$1', [s.id]);
        siblingIds.push(s.id, ...subs.map(r => r.id));
      }
      await client.query('DELETE FROM tasks WHERE id = ANY($1::int[])', [siblings.map(s => s.id)]);
    }
    await client.query('DELETE FROM tasks WHERE id=$1 AND "userId"=$2', [snap.payload.task.id, req.user.id]); // subtasks go with it (ON DELETE CASCADE)
    await client.query('COMMIT');
    // Attachments have no FK to tasks (see server/utils/attachments.js): the removed repeats' files are cleaned up now;
    // this task's own files stay while it waits in the bin.
    await deleteAttachmentsForEntityIds('task', siblingIds).catch(() => {});
    res.json({ ok: true, binId, retentionDays: bin.RETENTION_DAYS });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[tasks DELETE]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// GET /api/tasks/:id/ics — one-way calendar export (docs/crm-deals-schema.md §12).
// Deliberately not two-way sync: no OAuth, no stored credentials, no cron —
// just a formatted download of this task's current dueDate. Any calendar
// app that accepts .ics can import it.
function escapeIcsText(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/,/g, '\\,').replace(/;/g, '\\;').replace(/\n/g, '\\n');
}
function toIcsDate(dueDate) {
  const hasTime = String(dueDate).includes('T');
  const d = new Date(dueDate);
  const pad = n => String(n).padStart(2, '0');
  if (hasTime) {
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
  }
  // Date-only due dates become an all-day event (VALUE=DATE), not midnight UTC.
  return String(dueDate).slice(0, 10).replace(/-/g, '');
}

router.get('/:id/ics', async (req, res) => {
  try {
    const { rows: [task] } = await pool.query(
      'SELECT * FROM tasks WHERE id=$1 AND "userId"=$2', [req.params.id, req.user.id]
    );
    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (!task.dueDate) return res.status(400).json({ error: 'Task has no due date to export' });

    const isAllDay = !String(task.dueDate).includes('T');
    const dtValue = toIcsDate(task.dueDate);
    const dtLine = isAllDay ? `DTSTART;VALUE=DATE:${dtValue}` : `DTSTART:${dtValue}`;

    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Curam Vault//Tasks//EN',
      'BEGIN:VEVENT',
      `UID:vault-task-${task.id}@curam-vault`,
      dtLine,
      `SUMMARY:${escapeIcsText(task.title)}`,
      task.notes ? `DESCRIPTION:${escapeIcsText(task.notes)}` : null,
      'END:VEVENT',
      'END:VCALENDAR',
    ].filter(Boolean).join('\r\n');

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="task-${task.id}.ics"`);
    res.send(ics);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks/:id/attachments (docs/crm-deals-schema.md §11)
// Delete/download live at the generic /api/attachments/:id (server/routes/attachments.js).
router.post('/:id/attachments', uploadTaskAttachment.single('file'), async (req, res) => {
  try {
    const { rows: [task] } = await pool.query(
      'SELECT id FROM tasks WHERE id=$1 AND "userId"=$2', [req.params.id, req.user.id]
    );
    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (!req.file) return res.status(400).json({ error: 'file is required' });

    await assertWithinQuota(req.user.id, req.file.size);
    await rejectIfDisguisedExecutable(req.file.path);

    const attachment = await insertAttachment({
      userId: req.user.id, entityType: 'task', entityId: Number(req.params.id), file: req.file,
    });
    res.status(201).json(attachment);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// POST /api/tasks/:id/subtasks
router.post('/:id/subtasks', async (req, res) => {
  try {
    if (!(await ownsTask(req.user.id, req.params.id))) return res.status(404).json({ error: 'parent not found' });
    const { rows } = await pool.query('SELECT id FROM tasks WHERE id=$1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'parent not found' });
    if (!req.body.title) return res.status(400).json({ error: 'title required' });
    const { rows: inserted } = await pool.query(
      "INSERT INTO tasks (title,status,priority,\"parentTaskId\",\"userId\",\"updatedAt\") VALUES ($1,'todo','medium',$2,$3,NOW()) RETURNING id",
      [req.body.title, req.params.id, req.user.id]
    );
    const { rows: newTask } = await pool.query('SELECT * FROM tasks WHERE id=$1', [inserted[0].id]);
    res.json(newTask[0]);
  } catch (err) {
    console.error('[tasks subtask POST]', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
module.exports.changeTaskStatus = changeTaskStatus; // used by the notes route (live to-dos)

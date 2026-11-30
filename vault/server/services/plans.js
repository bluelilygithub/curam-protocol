'use strict';

// Plans: rules and SQL. Every query is by the signed-in person; a plan or step that is not theirs is simply "not found". The date maths is in
// planSchedule.js (no database). The HTTP layer is routes/plans.js. See docs/plans.md.

const sched = require('./planSchedule');
const planCal = require('./planCalendar');
const fromDiagram = require('./planFromDiagram');
const fromNote = require('./planFromNote');
const { PlanError } = require('./planErrors');

const MAX_PLANS_PER_USER = 100;
const MAX_STEPS_PER_PLAN = 300;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 4000;
const MAX_NOTES = 4000;
const MAX_DURATION_DAYS = 3650;
const STEP_STATUSES = ['todo', 'in-progress', 'done'];
const PLAN_STATUSES = ['draft', 'active', 'done', 'archived'];
const WORK_WEEKS = ['weekdays', 'all'];
const DEFAULT_TITLE = 'Untitled plan';
const NEW_PLAN_HOLIDAYS = 'qld'; // new plans skip Queensland public holidays; plans made before this kept 'none' so their dates did not move

const stripControl = (v) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ');
const cleanTitle = (v, fallback = DEFAULT_TITLE) => stripControl(v).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) || fallback;
const cleanText = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim().slice(0, max);

function cleanDate(v, label) {
  if (v == null || v === '') return null;
  if (!sched.isISO(v)) throw new PlanError(`${label} must be a date like 2026-12-07.`);
  return v;
}
function cleanDuration(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > MAX_DURATION_DAYS || Math.round(n) !== n) throw new PlanError(`Days must be a whole number from 0 to ${MAX_DURATION_DAYS}.`);
  return n;
}
function oneOf(v, list, label) {
  if (!list.includes(v)) throw new PlanError(`${label} is not known.`);
  return v;
}
const MAX_LAG = 60;
function cleanLag(v) {
  if (v == null || v === '') return 0;
  const n = Number(v);
  if (!Number.isInteger(n) || n < -MAX_LAG || n > MAX_LAG) throw new PlanError(`A lag must be a whole number of working days from -${MAX_LAG} to ${MAX_LAG}.`);
  return n;
}
function cleanHolidays(v) { return oneOf(v, planCal.HOLIDAY_SETS, 'That holiday choice'); }
function cleanShutdowns(v) {
  try { return planCal.cleanShutdowns(v, sched.isISO); } catch (err) { throw new PlanError(err.message); }
}
const idOf = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : 0; };

// DATE columns come back as JS Dates; ask for text so they stay 'YYYY-MM-DD'.
const PLAN_COLS = `id, title, description, status, "startDate"::text AS "startDate", "targetEndDate"::text AS "targetEndDate", "workWeek", holidays, shutdowns, "sourceKind", "sourceId", "clientId", "clientProjectId", "createdAt", "updatedAt"`;
const STEP_COLS = `id, "planId", title, notes, "parentStepId", position, "startDate"::text AS "startDate", "durationDays", "isMilestone", status, "createdAt", "updatedAt"`;

async function ownedPlan(db, userId, planId, { lock = false } = {}) {
  const id = idOf(planId);
  const { rows } = id ? await db.query(`SELECT ${PLAN_COLS} FROM plans WHERE id = $1 AND "userId" = $2${lock ? ' FOR UPDATE' : ''}`, [id, userId]) : { rows: [] };
  if (!rows[0]) throw new PlanError('That plan was not found.', 404);
  return rows[0];
}
async function ownedStep(db, userId, planId, stepId) {
  const id = idOf(stepId);
  const { rows } = id ? await db.query(`SELECT ${STEP_COLS} FROM plan_steps WHERE id = $1 AND "planId" = $2 AND "userId" = $3`, [id, idOf(planId), userId]) : { rows: [] };
  if (!rows[0]) throw new PlanError('That step was not found.', 404);
  return rows[0];
}

/**
 * The client and client project a plan belongs to, checked. A client project is a `projects` row with projectType 'client'; it belongs to one
 * client, so choosing a project also chooses its client, and a project of another client is refused. Both must be the caller's own.
 * `body` may carry clientId and/or clientProjectId (null clears); a key that is absent keeps what `current` has. Naming only a project chooses
 * that project's client. Changing the client without naming a project drops a project that belongs to the old client. Returns { clientId, clientProjectId }.
 */
async function resolveClientLink(db, userId, body = {}, current = { clientId: null, clientProjectId: null }) {
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  const blank = (v) => v == null || v === '';
  let clientId = has('clientId') ? (blank(body.clientId) ? null : idOf(body.clientId)) : current.clientId;
  let projectId = has('clientProjectId') ? (blank(body.clientProjectId) ? null : idOf(body.clientProjectId)) : current.clientProjectId;
  if (has('clientId') && !blank(body.clientId) && !clientId) throw new PlanError('That client was not found.', 404);
  if (has('clientProjectId') && !blank(body.clientProjectId) && !projectId) throw new PlanError('That client project was not found.', 404);
  // changing or clearing the client without naming a project: the old project no longer fits
  if (has('clientId') && !has('clientProjectId') && (clientId || null) !== (current.clientId || null)) projectId = null;
  if (projectId) {
    const { rows } = await db.query('SELECT id, "clientId" FROM projects WHERE id = $1 AND "userId" = $2 AND "projectType" = \'client\'', [projectId, userId]);
    if (!rows[0]) throw new PlanError('That client project was not found.', 404);
    // a project knows its client: naming only a project chooses that project's client; naming both must agree
    if (clientId == null || (has('clientProjectId') && !has('clientId'))) clientId = rows[0].clientId;
    else if (rows[0].clientId !== clientId) throw new PlanError('That project belongs to a different client.', 400);
  }
  if (clientId) {
    const { rows } = await db.query('SELECT 1 FROM clients WHERE id = $1 AND "userId" = $2', [clientId, userId]);
    if (!rows[0]) throw new PlanError('That client was not found.', 404);
  }
  return { clientId: clientId || null, clientProjectId: projectId || null };
}

/** The person's plans, newest change first. `filter` may carry clientId and/or clientProjectId to keep to one client or client project. */
async function list(db, userId, filter = {}) {
  const where = ['p."userId" = $1']; const params = [userId];
  for (const [key, col] of [['clientId', 'clientId'], ['clientProjectId', 'clientProjectId']]) {
    const raw = filter[key];
    if (raw == null || raw === '') continue;
    const id = idOf(raw);
    if (!id) return []; // not a real id: nothing matches
    params.push(id); where.push(`p."${col}" = $${params.length}`);
  }
  const { rows } = await db.query(
    `SELECT p.id, p.title, p.description, p.status, p."startDate"::text AS "startDate", p."targetEndDate"::text AS "targetEndDate", p."workWeek", p."updatedAt",
            p."clientId", p."clientProjectId", c.name AS "clientName", cp.name AS "clientProjectName",
            COUNT(s.id) AS "stepCount", COUNT(s.id) FILTER (WHERE s.status = 'done') AS "doneCount"
       FROM plans p
       LEFT JOIN plan_steps s ON s."planId" = p.id AND s."userId" = p."userId"
       LEFT JOIN clients c ON c.id = p."clientId" AND c."userId" = p."userId"
       LEFT JOIN projects cp ON cp.id = p."clientProjectId" AND cp."userId" = p."userId"
      WHERE ${where.join(' AND ')} GROUP BY p.id, c.name, cp.name ORDER BY p."updatedAt" DESC, p.id DESC`, params);
  return rows.map((r) => ({ ...r, stepCount: Number(r.stepCount), doneCount: Number(r.doneCount) }));
}

async function loadSteps(db, userId, planId) {
  const { rows: steps } = await db.query(`SELECT ${STEP_COLS} FROM plan_steps WHERE "planId" = $1 AND "userId" = $2 ORDER BY position, id`, [planId, userId]);
  const { rows: deps } = await db.query(
    `SELECT d."stepId", d."blockedByStepId", d."lagDays" FROM plan_step_deps d JOIN plan_steps s ON s.id = d."stepId"
      WHERE d."planId" = $1 AND s."userId" = $2 ORDER BY d.id`, [planId, userId]);
  return { steps, deps };
}

/** The plan with its steps, dependencies, links and where every step lands. */
async function get(db, userId, planId) {
  const plan = await ownedPlan(db, userId, planId);
  const { rows: names } = await db.query(
    `SELECT (SELECT name FROM clients WHERE id = $1 AND "userId" = $3) AS "clientName", (SELECT name FROM projects WHERE id = $2 AND "userId" = $3) AS "clientProjectName"`,
    [plan.clientId, plan.clientProjectId, userId]);
  plan.clientName = names[0].clientName || null;
  plan.clientProjectName = names[0].clientProjectName || null;
  const { steps, deps } = await loadSteps(db, userId, plan.id);
  const { rows: links } = await db.query(`SELECT id, "stepId", kind, "refId", label, "createdAt" FROM plan_links WHERE "planId" = $1 AND "userId" = $2 ORDER BY id`, [plan.id, userId]);
  // Steps that have been sent to Tasks and whose task still exists (a deleted task drops out): stepId -> { taskId, status }.
  const { rows: sent } = await db.query(
    `SELECT l."stepId", t.id AS "taskId", t.status FROM plan_links l JOIN tasks t ON t.id::text = l."refId" AND t."userId" = l."userId"
      WHERE l."planId" = $1 AND l."userId" = $2 AND l.kind = 'task' AND l."stepId" IS NOT NULL ORDER BY l.id`, [plan.id, userId]);
  const tasks = {};
  for (const r of sent) tasks[r.stepId] = { taskId: r.taskId, status: r.status };
  return { plan, steps, deps, links, tasks, ...computed(plan, steps, deps) };
}

function computed(plan, steps, deps) {
  let result; let pinCauses;
  const cal = planCal.calendarFor(plan); // working week, public holidays and shutdowns
  const input = { steps, deps, startDate: plan.startDate, targetEndDate: plan.targetEndDate, workWeek: cal };
  try {
    result = sched.schedule(input);
    pinCauses = sched.pinsCausingOverrun(input, result);
  } catch (err) {
    if (err.code === 'CYCLE') return { schedule: null, error: err.message };
    throw err;
  }
  const placed = {};
  for (const [id, r] of result.steps) placed[id] = r;
  // Only offered when the plan has an end date but no start: "start on X to finish on time".
  const suggestedStart = !plan.startDate && plan.targetEndDate ? sched.startFromEnd({ steps, deps, targetEndDate: plan.targetEndDate, workWeek: cal }) : null;
  // the named days off (holidays and shutdowns) around the plan, for the timeline's shading and the page's own day counting
  const from = result.projectStart || plan.startDate || plan.targetEndDate || suggestedStart;
  const toCands = [result.projectEnd, plan.targetEndDate, from].filter(Boolean).sort();
  const daysOff = from ? planCal.namedDaysOff(cal, sched.plusDays(from, -14), sched.plusDays(toCands[toCands.length - 1], 120)) : {};
  return {
    schedule: { steps: placed, projectStart: result.projectStart, projectEnd: result.projectEnd, workDays: result.workDays, scheduled: result.scheduled, fit: result.fit, suggestedStart, pinCauses, criticalChain: result.criticalChain || [], daysOff },
  };
}

async function create(db, userId, body = {}) {
  const { rows: n } = await db.query('SELECT COUNT(*) AS n FROM plans WHERE "userId" = $1', [userId]);
  if (Number(n[0].n) >= MAX_PLANS_PER_USER) throw new PlanError(`You already have ${MAX_PLANS_PER_USER} plans. Delete one to make room.`, 409, 'LIMIT');
  const startDate = cleanDate(body.startDate, 'Start date');
  const targetEndDate = cleanDate(body.targetEndDate, 'End date');
  if (startDate && targetEndDate && targetEndDate < startDate) throw new PlanError('The end date is before the start date.');
  const link = await resolveClientLink(db, userId, body);
  const { rows } = await db.query(
    `INSERT INTO plans ("userId", title, description, status, "startDate", "targetEndDate", "workWeek", holidays, shutdowns, "sourceKind", "sourceId", "clientId", "clientProjectId")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [userId, cleanTitle(body.title), cleanText(body.description, MAX_DESCRIPTION),
      body.status == null ? 'active' : oneOf(body.status, PLAN_STATUSES, 'That status'), startDate, targetEndDate,
      body.workWeek == null ? 'weekdays' : oneOf(body.workWeek, WORK_WEEKS, 'That work week'),
      body.holidays == null ? NEW_PLAN_HOLIDAYS : cleanHolidays(body.holidays), JSON.stringify(cleanShutdowns(body.shutdowns)),
      body.sourceKind ? cleanText(body.sourceKind, 40) : null, body.sourceId != null && body.sourceId !== '' ? cleanText(body.sourceId, 100) : null,
      link.clientId, link.clientProjectId]);
  await syncProject(db, userId, link.clientProjectId);
  return get(db, userId, rows[0].id);
}

async function update(db, userId, planId, body = {}) {
  const plan = await ownedPlan(db, userId, planId, { lock: true });
  const next = {
    title: 'title' in body ? cleanTitle(body.title, plan.title) : plan.title,
    description: 'description' in body ? cleanText(body.description, MAX_DESCRIPTION) : plan.description,
    status: 'status' in body ? oneOf(body.status, PLAN_STATUSES, 'That status') : plan.status,
    startDate: 'startDate' in body ? cleanDate(body.startDate, 'Start date') : plan.startDate,
    targetEndDate: 'targetEndDate' in body ? cleanDate(body.targetEndDate, 'End date') : plan.targetEndDate,
    workWeek: 'workWeek' in body ? oneOf(body.workWeek, WORK_WEEKS, 'That work week') : plan.workWeek,
    holidays: 'holidays' in body ? cleanHolidays(body.holidays) : plan.holidays,
    shutdowns: 'shutdowns' in body ? cleanShutdowns(body.shutdowns) : plan.shutdowns,
  };
  if (next.startDate && next.targetEndDate && next.targetEndDate < next.startDate) throw new PlanError('The end date is before the start date.');
  const link = await resolveClientLink(db, userId, body, { clientId: plan.clientId, clientProjectId: plan.clientProjectId });
  await db.query(
    `UPDATE plans SET title=$3, description=$4, status=$5, "startDate"=$6, "targetEndDate"=$7, "workWeek"=$8, "clientId"=$9, "clientProjectId"=$10, holidays=$11, shutdowns=$12, "updatedAt"=NOW() WHERE id=$1 AND "userId"=$2`,
    [plan.id, userId, next.title, next.description, next.status, next.startDate, next.targetEndDate, next.workWeek, link.clientId, link.clientProjectId, next.holidays, JSON.stringify(next.shutdowns || [])]);
  for (const pid of new Set([plan.clientProjectId, link.clientProjectId])) await syncProject(db, userId, pid); // its dates, status or project may have changed: the old and the new project
  return get(db, userId, plan.id);
}

/** Re-sync a client project's dates with its plans (projectPlanDates.js). Never lets a plan change fail: it is logged and the plan stays as saved. */
async function syncProject(db, userId, projectId) {
  if (!projectId) return;
  try { await require('./projectPlanDates').syncProjectDates(db, userId, projectId); } catch (err) { console.error('[plans] project dates sync failed:', err.message); }
}

/** Mark the plan changed, and re-sync the dates of the client project it is filed under (a step, a length or a link may have moved them). */
async function touch(db, userId, planId, { sync = true } = {}) {
  const { rows } = await db.query('UPDATE plans SET "updatedAt" = NOW() WHERE id = $1 AND "userId" = $2 RETURNING "clientProjectId"', [planId, userId]);
  if (sync && rows[0] && rows[0].clientProjectId) await syncProject(db, userId, rows[0].clientProjectId);
}

async function hasDeps(db, stepId) {
  const { rows } = await db.query('SELECT 1 FROM plan_step_deps WHERE "stepId" = $1 OR "blockedByStepId" = $1 LIMIT 1', [stepId]);
  return rows.length > 0;
}

/** A step may only be put under another step in the same plan, never under itself or one of its own children. */
async function checkParent(db, userId, planId, stepId, parentStepId) {
  if (parentStepId == null) return null;
  const parent = await ownedStep(db, userId, planId, parentStepId).catch(() => { throw new PlanError('The group you chose is not in this plan.'); });
  if (stepId && parent.id === stepId) throw new PlanError('A step cannot be inside itself.');
  if (stepId) {
    const { rows } = await db.query('SELECT id, "parentStepId" FROM plan_steps WHERE "planId" = $1 AND "userId" = $2', [planId, userId]);
    const up = new Map(rows.map((r) => [r.id, r.parentStepId]));
    for (let cur = parent.id, hops = 0; cur != null && hops < 1000; cur = up.get(cur), hops++) {
      if (cur === stepId) throw new PlanError('A step cannot be moved inside one of its own sub-steps.');
    }
  }
  // A group takes its dates from its children, so a step that waits on something (or is waited on) cannot become one.
  if (await hasDeps(db, parent.id)) throw new PlanError('That step has dependencies, so it cannot hold sub-steps. Remove its dependencies first.', 409);
  return parent.id;
}

async function addStep(db, userId, planId, body = {}) {
  const plan = await ownedPlan(db, userId, planId, { lock: true });
  const { rows: n } = await db.query('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS pos FROM plan_steps WHERE "planId" = $1 AND "userId" = $2', [plan.id, userId]);
  if (Number(n[0].n) >= MAX_STEPS_PER_PLAN) throw new PlanError(`A plan can have ${MAX_STEPS_PER_PLAN} steps. Split this one into two plans.`, 409, 'LIMIT');
  const title = cleanTitle(body.title, '');
  if (!title) throw new PlanError('Give the step a name.');
  const isMilestone = body.isMilestone === true;
  const parentStepId = await checkParent(db, userId, plan.id, 0, body.parentStepId == null ? null : idOf(body.parentStepId) || -1);
  const { rows } = await db.query(
    `INSERT INTO plan_steps ("planId", "userId", title, notes, "parentStepId", position, "startDate", "durationDays", "isMilestone", status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [plan.id, userId, title, cleanText(body.notes, MAX_NOTES), parentStepId, Number(n[0].pos) + 1, cleanDate(body.startDate, 'Start date'),
      isMilestone ? 0 : (body.durationDays == null ? 1 : Math.max(1, cleanDuration(body.durationDays))), isMilestone,
      body.status == null ? 'todo' : oneOf(body.status, STEP_STATUSES, 'That status')]);
  await touch(db, userId, plan.id);
  return ownedStep(db, userId, plan.id, rows[0].id);
}

/** Add a step and what it waits on (`body.waitsOn`, step ids) in one transaction, so a refused link leaves no step behind. */
async function addStepWithDeps(pool, userId, planId, body = {}) {
  const waitsOn = Array.isArray(body.waitsOn) ? body.waitsOn : [];
  if (!waitsOn.length) return addStep(pool, userId, planId, body);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const step = await addStep(db, userId, planId, body);
    // each entry is a step id, or { stepId, lagDays }
    for (const w of waitsOn) await addDependency(db, userId, planId, step.id, w && typeof w === 'object' ? w.stepId : w, w && typeof w === 'object' ? w.lagDays : 0);
    await db.query('COMMIT');
    return step;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { db.release(); }
}

async function updateStep(db, userId, planId, stepId, body = {}) {
  const plan = await ownedPlan(db, userId, planId, { lock: true });
  const step = await ownedStep(db, userId, plan.id, stepId);
  const isMilestone = 'isMilestone' in body ? body.isMilestone === true : step.isMilestone;
  let durationDays = 'durationDays' in body ? cleanDuration(body.durationDays) : step.durationDays;
  durationDays = isMilestone ? 0 : Math.max(1, durationDays);
  let parentStepId = step.parentStepId;
  if ('parentStepId' in body) parentStepId = await checkParent(db, userId, plan.id, step.id, body.parentStepId == null ? null : idOf(body.parentStepId) || -1);
  await db.query(
    `UPDATE plan_steps SET title=$4, notes=$5, "parentStepId"=$6, "startDate"=$7, "durationDays"=$8, "isMilestone"=$9, status=$10, "updatedAt"=NOW()
      WHERE id=$1 AND "planId"=$2 AND "userId"=$3`,
    [step.id, plan.id, userId,
      'title' in body ? (cleanTitle(body.title, '') || step.title) : step.title,
      'notes' in body ? cleanText(body.notes, MAX_NOTES) : step.notes,
      parentStepId, 'startDate' in body ? cleanDate(body.startDate, 'Start date') : step.startDate, durationDays, isMilestone,
      'status' in body ? oneOf(body.status, STEP_STATUSES, 'That status') : step.status]);
  await touch(db, userId, plan.id);
  return ownedStep(db, userId, plan.id, step.id);
}

async function deleteStep(db, userId, planId, stepId) {
  const plan = await ownedPlan(db, userId, planId, { lock: true });
  const step = await ownedStep(db, userId, plan.id, stepId);
  // Keep a copy for a short Undo: the step, its sub-steps, every waits-on link touching them and their links out (e.g. to a task).
  const { rows: steps } = await db.query(
    `WITH RECURSIVE sub AS (SELECT id FROM plan_steps WHERE id = $1 UNION ALL SELECT s.id FROM plan_steps s JOIN sub ON s."parentStepId" = sub.id)
     SELECT ${STEP_COLS} FROM plan_steps WHERE id IN (SELECT id FROM sub) AND "userId" = $2 ORDER BY id`, [step.id, userId]);
  const ids = steps.map((s) => s.id);
  const { rows: deps } = await db.query('SELECT "stepId", "blockedByStepId", "lagDays" FROM plan_step_deps WHERE "planId" = $1 AND ("stepId" = ANY($2) OR "blockedByStepId" = ANY($2))', [plan.id, ids]);
  const { rows: links } = await db.query('SELECT "stepId", kind, "refId", label, "createdAt" FROM plan_links WHERE "planId" = $1 AND "userId" = $2 AND "stepId" = ANY($3)', [plan.id, userId, ids]);
  await db.query('DELETE FROM plan_steps WHERE id = $1 AND "planId" = $2 AND "userId" = $3', [step.id, plan.id, userId]); // its sub-steps, dependencies and links go with it
  await touch(db, userId, plan.id);
  return keepForUndo({ userId, planId: plan.id, rootId: step.id, steps, deps, links });
}

// Deleted steps are held in this server's memory for a short Undo, never in the database: a restart (or a second server) loses them,
// and Undo then says it is too late. The client shows Undo for 10 seconds; the copy lives a little longer to cover a slow network.
const UNDO_MS = 20000;
const undoStore = new Map();
function keepForUndo(snapshot) {
  const now = Date.now();
  for (const [k, v] of undoStore) if (v.expires < now) undoStore.delete(k);
  const token = require('crypto').randomBytes(16).toString('hex');
  undoStore.set(token, { ...snapshot, expires: now + UNDO_MS });
  return token;
}

/** Undo a step delete: put the step back with the same id and place, its sub-steps, links in and out that still make sense, and its links out. */
async function restoreStep(pool, userId, planId, token) {
  const snap = undoStore.get(String(token || ''));
  if (!snap || snap.userId !== userId || snap.planId !== idOf(planId) || snap.expires < Date.now()) {
    throw new PlanError('Too late to undo that delete. Add the step again.', 410, 'UNDO_EXPIRED');
  }
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const plan = await ownedPlan(db, userId, planId, { lock: true });
    const { rows: n } = await db.query('SELECT COUNT(*) AS n FROM plan_steps WHERE "planId" = $1 AND "userId" = $2', [plan.id, userId]);
    if (Number(n[0].n) + snap.steps.length > MAX_STEPS_PER_PLAN) throw new PlanError(`A plan can have ${MAX_STEPS_PER_PLAN} steps, so that cannot be put back.`, 409, 'LIMIT');
    const root = snap.steps.find((s) => s.id === snap.rootId);
    if (root.parentStepId != null) {
      await ownedStep(db, userId, plan.id, root.parentStepId).catch(() => { throw new PlanError('The group it was in has gone, so it cannot be put back.', 409); });
      if (await hasDeps(db, root.parentStepId)) throw new PlanError('The step it was inside now waits on something, so it cannot hold sub-steps again. Add the step again.', 409);
    }
    // parents before children, so each sub-step's parent exists when it goes in
    const done = new Set(); const order = [];
    while (order.length < snap.steps.length) {
      for (const s of snap.steps) if (!done.has(s.id) && (s.id === snap.rootId || done.has(s.parentStepId))) { order.push(s); done.add(s.id); }
    }
    for (const s of order) {
      await db.query(
        `INSERT INTO plan_steps (id, "planId", "userId", title, notes, "parentStepId", position, "startDate", "durationDays", "isMilestone", status, "createdAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [s.id, plan.id, userId, s.title, s.notes, s.parentStepId, s.position, s.startDate, s.durationDays, s.isMilestone, s.status, s.createdAt]);
    }
    // links in and out: only to steps still in the plan, never to a group, and never closing a circle made since the delete
    const { rows: present } = await db.query('SELECT id, "parentStepId" FROM plan_steps WHERE "planId" = $1 AND "userId" = $2', [plan.id, userId]);
    const here = new Set(present.map((r) => r.id));
    const groups = new Set(present.map((r) => r.parentStepId).filter((v) => v != null));
    const { rows: current } = await db.query('SELECT "stepId", "blockedByStepId" FROM plan_step_deps WHERE "planId" = $1', [plan.id]);
    let skipped = 0;
    for (const d of snap.deps) {
      if (!here.has(d.stepId) || !here.has(d.blockedByStepId) || groups.has(d.stepId) || groups.has(d.blockedByStepId) || sched.wouldCycle(current, d.stepId, d.blockedByStepId)) { skipped++; continue; }
      await db.query('INSERT INTO plan_step_deps ("planId", "stepId", "blockedByStepId", "lagDays") VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [plan.id, d.stepId, d.blockedByStepId, Number(d.lagDays) || 0]);
      current.push(d);
    }
    for (const l of snap.links) {
      await db.query('INSERT INTO plan_links ("userId", "planId", "stepId", kind, "refId", label, "createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [userId, plan.id, l.stepId, l.kind, l.refId, l.label, l.createdAt]);
    }
    await touch(db, userId, plan.id);
    await db.query('COMMIT');
    undoStore.delete(String(token));
    return { restored: snap.steps.length, skippedLinks: skipped };
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { db.release(); }
}

async function addDependency(db, userId, planId, stepId, blockedByStepId, lagDays = 0) {
  const lag = cleanLag(lagDays);
  const plan = await ownedPlan(db, userId, planId, { lock: true });
  const a = await ownedStep(db, userId, plan.id, stepId);
  const b = await ownedStep(db, userId, plan.id, blockedByStepId);
  if (a.id === b.id) throw new PlanError('A step cannot wait on itself.');
  const { rows: groups } = await db.query('SELECT DISTINCT "parentStepId" AS id FROM plan_steps WHERE "planId" = $1 AND "userId" = $2 AND "parentStepId" IS NOT NULL', [plan.id, userId]);
  if (groups.some((g) => g.id === a.id || g.id === b.id)) throw new PlanError('A group takes its dates from its sub-steps. Link the sub-steps instead.', 409);
  const { rows: deps } = await db.query('SELECT "stepId", "blockedByStepId" FROM plan_step_deps WHERE "planId" = $1', [plan.id]);
  if (sched.wouldCycle(deps, a.id, b.id)) throw new PlanError('That would make the steps wait on each other in a circle.', 409, 'CYCLE');
  await db.query('INSERT INTO plan_step_deps ("planId", "stepId", "blockedByStepId", "lagDays") VALUES ($1,$2,$3,$4) ON CONFLICT ("stepId", "blockedByStepId") DO UPDATE SET "lagDays" = EXCLUDED."lagDays"', [plan.id, a.id, b.id, lag]);
  await touch(db, userId, plan.id);
}

/** Change the lag (working days, negative for a lead) on "stepId waits on blockedByStepId". */
async function setDependencyLag(db, userId, planId, stepId, blockedByStepId, lagDays) {
  const plan = await ownedPlan(db, userId, planId, { lock: true });
  await ownedStep(db, userId, plan.id, stepId);
  const { rowCount } = await db.query('UPDATE plan_step_deps SET "lagDays" = $4 WHERE "planId" = $1 AND "stepId" = $2 AND "blockedByStepId" = $3',
    [plan.id, idOf(stepId), idOf(blockedByStepId), cleanLag(lagDays)]);
  if (!rowCount) throw new PlanError('That link was not found.', 404);
  await touch(db, userId, plan.id);
}

async function removeDependency(db, userId, planId, stepId, blockedByStepId) {
  const plan = await ownedPlan(db, userId, planId, { lock: true });
  await ownedStep(db, userId, plan.id, stepId);
  await db.query('DELETE FROM plan_step_deps WHERE "planId" = $1 AND "stepId" = $2 AND "blockedByStepId" = $3', [plan.id, idOf(stepId), idOf(blockedByStepId)]);
  await touch(db, userId, plan.id);
}

/**
 * Plan steps for the Tasks calendar: every step of the person's draft and active plans that is not finished, not a group and not already a task
 * in Tasks (a sent step shows as the task itself), placed on its last day. Optional `from` / `to` ('YYYY-MM-DD') keep it to a range. Read-only.
 */
async function calendarSteps(db, userId, { from = null, to = null } = {}) {
  const f = from ? cleanDate(from, 'From') : null;
  const t = to ? cleanDate(to, 'To') : null;
  const { rows: planRows } = await db.query(`SELECT ${PLAN_COLS} FROM plans WHERE "userId" = $1 AND status IN ('draft','active') ORDER BY id`, [userId]);
  if (!planRows.length) return [];
  const ids = planRows.map((p) => p.id);
  const { rows: stepRows } = await db.query(`SELECT ${STEP_COLS} FROM plan_steps WHERE "userId" = $1 AND "planId" = ANY($2) ORDER BY position, id`, [userId, ids]);
  const { rows: depRows } = await db.query(
    `SELECT d."planId", d."stepId", d."blockedByStepId" FROM plan_step_deps d JOIN plan_steps s ON s.id = d."stepId" WHERE d."planId" = ANY($1) AND s."userId" = $2`, [ids, userId]);
  const { rows: sentRows } = await db.query(
    `SELECT l."stepId" FROM plan_links l JOIN tasks tk ON tk.id::text = l."refId" AND tk."userId" = l."userId"
      WHERE l."planId" = ANY($1) AND l."userId" = $2 AND l.kind = 'task' AND l."stepId" IS NOT NULL`, [ids, userId]);
  const sent = new Set(sentRows.map((r) => r.stepId));
  const events = [];
  for (const plan of planRows) {
    const steps = stepRows.filter((s) => s.planId === plan.id);
    const deps = depRows.filter((d) => d.planId === plan.id);
    const placed = (computed(plan, steps, deps).schedule || {}).steps || {};
    for (const s of steps) {
      const at = placed[s.id];
      if (!at || at.isGroup || !at.end || s.status === 'done' || sent.has(s.id)) continue;
      if ((f && at.end < f) || (t && at.end > t)) continue;
      events.push({ planId: plan.id, planTitle: plan.title, stepId: s.id, title: s.title, startDate: at.start, endDate: at.end, isMilestone: !!s.isMilestone, status: s.status });
    }
  }
  return events;
}

/** The draft for a diagram, with the person's lengths and dates applied and where everything lands. Nothing is saved. */
function previewFromDraft(draft, body = {}) {
  const startDate = cleanDate(body.startDate, 'Start date');
  const targetEndDate = cleanDate(body.targetEndDate, 'End date');
  if (startDate && targetEndDate && targetEndDate < startDate) throw new PlanError('The end date is before the start date.');
  const workWeek = body.workWeek == null ? 'weekdays' : oneOf(body.workWeek, WORK_WEEKS, 'That work week');
  const holidays = body.holidays == null ? NEW_PLAN_HOLIDAYS : cleanHolidays(body.holidays);
  const shutdowns = cleanShutdowns(body.shutdowns);
  const steps = fromDiagram.applyDurations(draft.steps, body.durations);
  let schedule;
  try { schedule = fromDiagram.place(steps, { startDate, targetEndDate, workWeek: planCal.calendarFor({ workWeek, holidays, shutdowns }) }); } catch (err) { if (err.code === 'CYCLE') throw new PlanError(err.message); throw err; }
  return { steps, droppedLoops: draft.droppedLoops || 0, leftOut: draft.leftOut || [], emptyHeadings: draft.emptyHeadings || 0, schedule, startDate, targetEndDate, workWeek, holidays, shutdowns };
}

function previewFromDiagram(body = {}) {
  return previewFromDraft(fromDiagram.buildDraft(body.diagram, { includeNo: body.includeNo === true }), body);
}

/** A note of the caller's, or "not found". */
async function ownedNote(db, userId, noteId) {
  const id = idOf(noteId);
  const { rows } = id ? await db.query('SELECT id, title, body, client_id, project_id FROM notes WHERE id = $1 AND user_id = $2', [id, userId]) : { rows: [] };
  if (!rows[0]) throw new PlanError('That note was not found.', 404);
  return rows[0];
}

/**
 * The client and client project a plan made from this note starts with: the note's client, and its project when that is one of the client's
 * projects (a note can also be filed under an ordinary workspace, which is not a client project and is ignored).
 */
async function noteClientDefaults(db, userId, note) {
  let clientId = note.client_id || null; let clientProjectId = null;
  if (note.project_id) {
    const { rows } = await db.query('SELECT id, "clientId" FROM projects WHERE id = $1 AND "userId" = $2 AND "projectType" = \'client\'', [note.project_id, userId]);
    if (rows[0]) { clientProjectId = rows[0].id; clientId = rows[0].clientId || clientId; }
  }
  if (clientId) {
    const { rows } = await db.query('SELECT 1 FROM clients WHERE id = $1 AND "userId" = $2', [clientId, userId]);
    if (!rows[0]) { clientId = null; clientProjectId = null; }
  }
  return { clientId, clientProjectId };
}

/** The same preview, from a note's lists (planFromNote.js). `order` is 'lists' | 'sequence' | 'parallel'. Nothing is saved. */
async function previewFromNote(db, userId, body = {}) {
  const note = await ownedNote(db, userId, body.noteId);
  const draft = fromNote.buildDraft(note.body, { order: body.order == null ? 'lists' : body.order });
  return { ...previewFromDraft(draft, body), note: { id: note.id, title: note.title, ...(await noteClientDefaults(db, userId, note)) } };
}

/**
 * Make the plan from a draft: the plan, its steps (groups first, so a sub-step can point at its group), their dependencies, and a link back to
 * the thing it came from, all or nothing. `source` is { kind: 'drawing' | 'note', rawId } or null; the thing is checked to be the caller's
 * inside the transaction, so a link is only ever written to something the person owns.
 */
async function createFromPreview(pool, userId, body, preview, source) {
  const kind = source && source.kind;
  const rawId = source && source.rawId;
  const sourceId = rawId == null || rawId === '' ? 0 : idOf(rawId);
  const missing = kind === 'note' ? 'That note was not found.' : 'That diagram was not found.';
  if (rawId != null && rawId !== '' && !sourceId) throw new PlanError(missing, 404);
  let projectForSync = null;
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    let drawing = null; // { id, title }: the diagram or note the plan comes from
    if (sourceId) {
      const { rows } = kind === 'note'
        ? await db.query('SELECT id, title FROM notes WHERE id = $1 AND user_id = $2', [sourceId, userId])
        : await db.query('SELECT id, title FROM drawings WHERE id = $1 AND "userId" = $2', [sourceId, userId]);
      if (!rows[0]) throw new PlanError(missing, 404);
      drawing = rows[0];
    }
    const { rows: n } = await db.query('SELECT COUNT(*) AS n FROM plans WHERE "userId" = $1', [userId]);
    if (Number(n[0].n) >= MAX_PLANS_PER_USER) throw new PlanError(`You already have ${MAX_PLANS_PER_USER} plans. Delete one to make room.`, 409, 'LIMIT');
    // the client and client project: what the person chose (null clears), otherwise a note's own client and project
    const chose = Object.prototype.hasOwnProperty.call(body, 'clientId') || Object.prototype.hasOwnProperty.call(body, 'clientProjectId');
    let wanted = {};
    if (chose) wanted = { ...(Object.prototype.hasOwnProperty.call(body, 'clientId') ? { clientId: body.clientId } : {}), ...(Object.prototype.hasOwnProperty.call(body, 'clientProjectId') ? { clientProjectId: body.clientProjectId } : {}) };
    else if (kind === 'note' && drawing) wanted = await noteClientDefaults(db, userId, await db.query('SELECT client_id, project_id FROM notes WHERE id = $1 AND user_id = $2', [drawing.id, userId]).then((r) => r.rows[0] || {}));
    const link = await resolveClientLink(db, userId, wanted);
    projectForSync = link.clientProjectId;
    const { rows: planRows } = await db.query(
      `INSERT INTO plans ("userId", title, description, status, "startDate", "targetEndDate", "workWeek", holidays, shutdowns, "sourceKind", "sourceId", "clientId", "clientProjectId")
       VALUES ($1,$2,$3,'active',$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [userId, cleanTitle(body.title || (drawing && drawing.title), kind === 'note' ? 'Plan from a note' : 'Plan from a diagram'), cleanText(body.description, MAX_DESCRIPTION),
        preview.startDate, preview.targetEndDate, preview.workWeek, preview.holidays || NEW_PLAN_HOLIDAYS, JSON.stringify(preview.shutdowns || []), drawing ? (kind === 'note' ? 'note' : 'drawing') : null, drawing ? String(drawing.id) : null, link.clientId, link.clientProjectId]);
    const planId = planRows[0].id;
    const idOf2 = new Map();
    let position = 0;
    for (const s of preview.steps) { // in the source's order: a group always comes before the steps inside it
      const { rows } = await db.query(
        `INSERT INTO plan_steps ("planId", "userId", title, notes, "parentStepId", position, "durationDays", "isMilestone", status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [planId, userId, cleanTitle(s.title, 'Step'), cleanText(s.notes, MAX_NOTES), s.parentRef != null ? (idOf2.get(s.parentRef) || null) : null, ++position, s.durationDays, !!s.isMilestone && !s.isGroup,
          STEP_STATUSES.includes(s.status) ? s.status : 'todo']);
      idOf2.set(s.ref, rows[0].id);
    }
    for (const s of preview.steps) for (const b of s.waitsOn) {
      await db.query('INSERT INTO plan_step_deps ("planId", "stepId", "blockedByStepId") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [planId, idOf2.get(s.ref), idOf2.get(b)]);
    }
    if (drawing) await db.query('INSERT INTO plan_links ("userId", "planId", kind, "refId", label) VALUES ($1,$2,$3,$4,$5)', [userId, planId, kind === 'note' ? 'note' : 'drawing', String(drawing.id), cleanTitle(drawing.title, '')]);
    await db.query('COMMIT');
    await syncProject(pool, userId, projectForSync);
    return get(pool, userId, planId);
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { db.release(); }
}

/** Make the plan from a diagram (the Make a plan button in Diagrams). */
async function createFromDiagram(pool, userId, body = {}) {
  return createFromPreview(pool, userId, body, previewFromDiagram(body), { kind: 'drawing', rawId: body.drawingId });
}

/** Make the plan from a note (the Make a plan button in Notes). */
async function createFromNote(pool, userId, body = {}) {
  return createFromPreview(pool, userId, body, await previewFromNote(pool, userId, body), { kind: 'note', rawId: body.noteId });
}

/** The person's plans that were made from one thing (a diagram or a note): { id, title } each, newest first. */
async function listBySource(db, userId, kind, id) {
  const k = cleanText(kind, 40); const ref = cleanText(id, 100);
  if (!k || !ref) throw new PlanError('Say which diagram.');
  const { rows } = await db.query(
    `SELECT id, title FROM plans WHERE "userId" = $1 AND "sourceKind" = $2 AND "sourceId" = $3 ORDER BY "createdAt" DESC, id DESC LIMIT 50`, [userId, k, ref]);
  return rows;
}

module.exports = {
  PlanError, resolveClientLink, previewFromDiagram, previewFromNote, createFromDiagram, createFromNote, ownedNote, listBySource, MAX_PLANS_PER_USER, MAX_STEPS_PER_PLAN, MAX_TITLE, STEP_STATUSES, PLAN_STATUSES, WORK_WEEKS,
  cleanTitle, cleanText, cleanDate, cleanDuration, PLAN_COLS, STEP_COLS,
  computed, syncProject, calendarSteps, touch, list, get, create, update, addStep, addStepWithDeps, updateStep, deleteStep, restoreStep, addDependency, setDependencyLag, removeDependency, cleanLag, MAX_LAG, ownedPlan, loadSteps,
};

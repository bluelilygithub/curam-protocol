'use strict';

// Live LLM tool calling for visual chat cards. Milestone 1 asked the model to emit a fenced
// ```vault-task-card block; this service replaces that brittle prose contract with one native
// tool, `vault_task`, scoped to ONE task belonging to the authenticated user. There is no
// listing action and no way to reach another user's task: every read and write is filtered
// on `tasks."userId" = userId`.
//
// Nothing here is exposed unless chat.js has resolved chatVisualCards = true for the caller,
// and the tool is never offered on Ollama / DeepSeek paths. Logs carry only the action name
// and a coarse status — never titles, notes, ids or model-supplied text.

const { pool } = require('../db');
const { getLogger } = require('../middleware/requestContext');

const TOOL_NAME = 'vault_task';
const ACTIONS = Object.freeze(['create', 'update', 'lookup']);
const PRIORITIES = Object.freeze(['high', 'medium', 'low']);
const STATUSES = Object.freeze(['todo', 'in-progress', 'done']);
const ALLOWED_BY_ACTION = Object.freeze({
  create: ['action', 'title', 'notes', 'priority', 'dueDate'],
  update: ['action', 'taskId', 'title', 'notes', 'priority', 'dueDate', 'completed'],
  lookup: ['action', 'taskId'],
});
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TITLE = 200;
const MAX_NOTES = 1000;
const MAX_CALLS_PER_TURN = 1;

const TOOL_DESCRIPTION = [
  'Create, update, or look up exactly ONE specific task in the signed-in person\'s own Vault task list.',
  'Never use this tool for general conversation, advice, or to list/browse tasks.',
  'Use action "create" with a title, "update" with a taskId and the fields to change, or "lookup" with a taskId.',
  'Never invent a taskId; only use an id the person provided or one returned by an earlier tool call in this reply.',
  'Card fields are bounded: title up to 200 characters, notes up to 1000, priority high/medium/low, dueDate YYYY-MM-DD.',
].join(' ');

/** Short guidance for the final *uncached* system block; only added when the flag is on. */
const SYSTEM_GUIDANCE = [
  'Visual task cards are available. Call the `vault_task` tool ONLY when the person is creating,',
  'modifying, or asking about one specific actionable task (e.g. "add a task to send the quote",',
  '"mark task 12 done", "show me task 12"). Use action create, update or lookup. Do not call it for',
  'general prose, advice, summaries, or to list tasks, and never guess a task id. After the tool',
  'returns, finish normally in plain prose — do not print JSON or a fenced card block.',
].join(' ');

function anthropicToolDefinition() {
  return {
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...ACTIONS], description: 'create | update | lookup. One task only.' },
        taskId: { type: 'integer', minimum: 1, description: 'Required for update and lookup; must be omitted for create.' },
        title: { type: 'string', minLength: 1, maxLength: MAX_TITLE, description: 'Required for create; optional for update.' },
        notes: { type: 'string', maxLength: MAX_NOTES, description: 'Optional task notes.' },
        priority: { type: 'string', enum: [...PRIORITIES], description: 'Optional; defaults to medium on create.' },
        dueDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Optional YYYY-MM-DD date.' },
        completed: { type: 'boolean', description: 'Update only: true marks the task done, false reopens it.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  };
}

function geminiToolDeclaration() {
  return {
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', enum: [...ACTIONS], description: 'create | update | lookup. One task only.' },
        taskId: { type: 'INTEGER', description: 'Required for update and lookup; must be omitted for create.' },
        title: { type: 'STRING', description: `Required for create; optional for update. Max ${MAX_TITLE} characters.` },
        notes: { type: 'STRING', description: `Optional task notes. Max ${MAX_NOTES} characters.` },
        priority: { type: 'STRING', enum: [...PRIORITIES], description: 'Optional; defaults to medium on create.' },
        dueDate: { type: 'STRING', description: 'Optional YYYY-MM-DD date.' },
        completed: { type: 'BOOLEAN', description: 'Update only: true marks the task done, false reopens it.' },
      },
      required: ['action'],
    },
  };
}

const isPlainObject = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};
const shortText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const positiveId = (value) => Number.isSafeInteger(value) && value > 0;

/** Fail-closed normalisation of model arguments. Returns null rather than throwing. */
function normalizeToolInput(raw) {
  if (!isPlainObject(raw) || !ACTIONS.includes(raw.action)) return null;
  const allowed = ALLOWED_BY_ACTION[raw.action];
  if (!Object.keys(raw).every((key) => allowed.includes(key))) return null;

  const { action } = raw;
  if (action === 'create') {
    if (!shortText(raw.title, MAX_TITLE)) return null;
  } else if (!positiveId(raw.taskId)) {
    return null; // update / lookup: no id, no access
  }
  if (action === 'update' && !(Object.keys(raw).length > 1)) return null;
  if (action === 'lookup' && Object.keys(raw).length !== 2) return null;
  if (raw.notes !== undefined && !(typeof raw.notes === 'string' && raw.notes.length <= MAX_NOTES)) return null;
  if (raw.priority !== undefined && !PRIORITIES.includes(raw.priority)) return null;
  if (raw.dueDate !== undefined && !(typeof raw.dueDate === 'string' && DATE_RE.test(raw.dueDate))) return null;
  if (raw.completed !== undefined && typeof raw.completed !== 'boolean') return null;
  return {
    action,
    taskId: positiveId(raw.taskId) ? raw.taskId : null,
    title: raw.title ?? null,
    notes: raw.notes ?? null,
    priority: raw.priority ?? null,
    dueDate: raw.dueDate ?? null,
    completed: raw.completed ?? null,
  };
}

function rowToCard(row) {
  return {
    taskId: row.id,
    title: row.title,
    completed: row.status === 'done',
    priority: PRIORITIES.includes(row.priority) ? row.priority : 'medium',
    dueDate: row.dueDate || null,
    notes: row.notes || null,
  };
}

function taskForModel(row, action) {
  return {
    ok: true,
    action,
    task: {
      id: row.id,
      title: row.title,
      status: STATUSES.includes(row.status) ? row.status : 'todo',
      priority: row.priority,
      dueDate: row.dueDate || null,
      notes: row.notes || null,
    },
  };
}

const REFUSED = { ok: false, error: 'Task not found.' };
const INVALID = { ok: false, error: 'Invalid task arguments.' };
const UNAVAILABLE = { ok: false, error: 'Task action unavailable.' };

/**
 * Execute one normalised tool call. Every statement is scoped to `userId`; a task owned by
 * anyone else is indistinguishable from a missing task. Returns a validated card only on
 * success, and a compact result for the model on both success and refusal.
 */
async function executeVaultTask({ userId, input, db = pool, logger = getLogger() }) {
  // Only allowlisted action names may reach the log: a malformed model call must never put
  // model-supplied text (which can quote the person's task) into a log line.
  const action = isPlainObject(input) && ACTIONS.includes(input.action) ? input.action : 'invalid';
  const args = normalizeToolInput(input);
  if (!args || !Number.isSafeInteger(userId) || userId <= 0) {
    logger.info({ action, status: 'invalid_input' }, '[chat/tool] vault_task');
    return { ok: false, status: 'invalid_input', card: null, result: INVALID };
  }
  try {
    if (args.action === 'create') {
      const { rows } = await db.query(
        `INSERT INTO tasks (title, notes, priority, "dueDate", status, "userId")
         VALUES ($1,$2,$3,$4,'todo',$5)
         RETURNING id, title, status, priority, "dueDate", notes`,
        [args.title, args.notes, args.priority || 'medium', args.dueDate, userId]
      );
      const row = rows[0];
      if (!row) {
        logger.info({ action, status: 'error' }, '[chat/tool] vault_task');
        return { ok: false, status: 'error', card: null, result: UNAVAILABLE };
      }
      logger.info({ action, status: 'created' }, '[chat/tool] vault_task');
      return { ok: true, status: 'created', card: rowToCard(row), result: taskForModel(row, action) };
    }

    if (args.action === 'update') {
      const sets = [];
      const values = [];
      const add = (sql, value) => { values.push(value); sets.push(`${sql}=$${values.length}`); };
      if (args.title !== null) add('title', args.title);
      if (args.notes !== null) add('notes', args.notes);
      if (args.priority !== null) add('priority', args.priority);
      if (args.dueDate !== null) add('"dueDate"', args.dueDate);
      values.push(args.taskId, userId);
      // the fields first (an update that only ticks the task changes no field)...
      let { rows } = sets.length
        ? await db.query(
          `UPDATE tasks SET ${sets.join(', ')}, "updatedAt"=NOW()
           WHERE id=$${values.length - 1} AND "userId"=$${values.length}
           RETURNING id, title, status, priority, "dueDate", notes`,
          values)
        : await db.query('SELECT id, title, status, priority, "dueDate", notes FROM tasks WHERE id=$1 AND "userId"=$2', [args.taskId, userId]);
      // ...then the status the way Tasks does it: activity log, next repeat, contract obligations, fitness, ticket and plan step
      if (rows[0] && args.completed !== null) {
        await require('../routes/tasks').changeTaskStatus(userId, args.taskId, args.completed ? 'done' : 'todo', 'from a chat card');
        ({ rows } = await db.query('SELECT id, title, status, priority, "dueDate", notes FROM tasks WHERE id=$1 AND "userId"=$2', [args.taskId, userId]));
      }
      const row = rows[0];
      if (!row) {
        logger.info({ action, status: 'not_found' }, '[chat/tool] vault_task');
        return { ok: false, status: 'not_found', card: null, result: REFUSED };
      }
      logger.info({ action, status: 'updated' }, '[chat/tool] vault_task');
      return { ok: true, status: 'updated', card: rowToCard(row), result: taskForModel(row, action) };
    }

    const { rows } = await db.query(
      'SELECT id, title, status, priority, "dueDate", notes FROM tasks WHERE id=$1 AND "userId"=$2',
      [args.taskId, userId]
    );
    const row = rows[0];
    if (!row) {
      logger.info({ action, status: 'not_found' }, '[chat/tool] vault_task');
      return { ok: false, status: 'not_found', card: null, result: REFUSED };
    }
    logger.info({ action, status: 'found' }, '[chat/tool] vault_task');
    return { ok: true, status: 'found', card: rowToCard(row), result: taskForModel(row, action) };
  } catch (err) {
    // Only the coarse status is logged — DB errors can contain user content.
    logger.info({ action, status: 'error' }, '[chat/tool] vault_task');
    return { ok: false, status: 'error', card: null, result: UNAVAILABLE };
  }
}

/**
 * Run at most one task tool call per turn (one call = one task, as scoped by the tool). Other
 * calls get a bounded refusal instead of extra DB work. `calls` are `{ name, args }`.
 */
async function runToolCalls(calls, userId) {
  const list = (Array.isArray(calls) ? calls : []).filter((call) => call?.name === TOOL_NAME);
  const results = [];
  let card = null;
  for (let i = 0; i < list.length; i += 1) {
    if (i >= MAX_CALLS_PER_TURN) {
      getLogger().info({ action: TOOL_NAME, status: 'skipped' }, '[chat/tool] vault_task');
      results.push({ ok: false, error: 'Only one task action per reply.' });
      continue;
    }
    const outcome = await executeVaultTask({ userId, input: list[i].args });
    results.push(outcome.result);
    if (!card && outcome.ok && outcome.card) card = outcome.card;
  }
  return { results, card, called: list.length > 0 };
}

module.exports = {
  TOOL_NAME,
  SYSTEM_GUIDANCE,
  anthropicToolDefinition,
  geminiToolDeclaration,
  normalizeToolInput,
  executeVaultTask,
  runToolCalls,
};

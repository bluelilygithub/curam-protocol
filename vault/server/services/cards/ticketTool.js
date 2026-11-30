'use strict';

// The `vault_ticket` chat tool (docs/cards.md, docs/chat-ui-tools.md): create, update or look up ONE ticket. Offered only to people who can
// use Tickets, only on the Claude and Gemini paths, only with Visual cards on. There is no listing action. Every write goes through
// Tickets' own create and update (services/tickets.js), so the history, the closed date and the client rules apply. Logs carry only the
// action and a coarse status, never titles or model text.

const { getLogger } = require('../../middleware/requestContext');
const { canUseTickets } = require('./kinds/ticket');

const TOOL_NAME = 'vault_ticket';
const ACTIONS = Object.freeze(['create', 'update', 'lookup']);
const TYPES = Object.freeze(['client', 'bug', 'admin', 'idea']);
const PRIORITIES = Object.freeze(['high', 'medium', 'low']);
const STATUSES = Object.freeze(['open', 'in_progress', 'waiting', 'done']);
const ALLOWED_BY_ACTION = Object.freeze({
  create: ['action', 'title', 'description', 'type', 'priority', 'dueDate'],
  update: ['action', 'ticketId', 'title', 'description', 'type', 'priority', 'dueDate', 'status'],
  lookup: ['action', 'ticketId'],
});
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 2000;

const TOOL_DESCRIPTION = [
  'Create, update, or look up exactly ONE ticket in Vault Tickets (internal work items: client work, bugs, admin, ideas; shared with the team).',
  'Never use this tool for general conversation, or to list or search tickets.',
  'Use action "create" with a title (and optionally description, type, priority, dueDate), "update" with a ticketId and the fields to change',
  '(status open | in_progress | waiting | done), or "lookup" with a ticketId. Never invent a ticketId: only use one the person gave or one',
  'returned earlier in this reply. Use a ticket for work to track with the team; use vault_task for the person\'s own to-dos.',
].join(' ');

const SYSTEM_GUIDANCE = [
  'Ticket cards are available. Call the `vault_ticket` tool ONLY when the person is logging, changing or asking about one specific ticket',
  '(e.g. "log a ticket: the contact form is broken", "mark ticket 12 done", "show me ticket 12"). A ticket is team work to track; a task',
  '(`vault_task`) is the person\'s own to-do: if they say "ticket" use vault_ticket, if they say "task" use vault_task. Do not call it for',
  'general prose or to list tickets, and never guess a ticket id. After the tool returns, finish normally in plain prose.',
].join(' ');

function anthropicToolDefinition() {
  return {
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...ACTIONS], description: 'create | update | lookup. One ticket only.' },
        ticketId: { type: 'integer', minimum: 1, description: 'Required for update and lookup; must be omitted for create.' },
        title: { type: 'string', minLength: 1, maxLength: MAX_TITLE, description: 'Required for create; optional for update.' },
        description: { type: 'string', maxLength: MAX_DESCRIPTION, description: 'Optional: what the ticket is about.' },
        type: { type: 'string', enum: [...TYPES], description: 'Optional: client (client work), bug, admin or idea. Defaults to client.' },
        priority: { type: 'string', enum: [...PRIORITIES], description: 'Optional; defaults to medium.' },
        dueDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Optional YYYY-MM-DD date.' },
        status: { type: 'string', enum: [...STATUSES], description: 'Update only.' },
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
        action: { type: 'STRING', enum: [...ACTIONS], description: 'create | update | lookup. One ticket only.' },
        ticketId: { type: 'INTEGER', description: 'Required for update and lookup; must be omitted for create.' },
        title: { type: 'STRING', description: `Required for create; optional for update. Max ${MAX_TITLE} characters.` },
        description: { type: 'STRING', description: `Optional. Max ${MAX_DESCRIPTION} characters.` },
        type: { type: 'STRING', enum: [...TYPES], description: 'Optional: client, bug, admin or idea.' },
        priority: { type: 'STRING', enum: [...PRIORITIES], description: 'Optional; defaults to medium.' },
        dueDate: { type: 'STRING', description: 'Optional YYYY-MM-DD date.' },
        status: { type: 'STRING', enum: [...STATUSES], description: 'Update only.' },
      },
      required: ['action'],
    },
  };
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const shortText = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const positiveId = (v) => Number.isSafeInteger(v) && v > 0;

/** Fail-closed check of the model's arguments. Returns null rather than throwing. */
function normalizeToolInput(raw) {
  if (!isPlainObject(raw) || !ACTIONS.includes(raw.action)) return null;
  if (!Object.keys(raw).every((k) => ALLOWED_BY_ACTION[raw.action].includes(k))) return null;
  if (raw.action === 'create' ? !shortText(raw.title, MAX_TITLE) : !positiveId(raw.ticketId)) return null;
  if (raw.action === 'update' && Object.keys(raw).length < 3) return null;
  if (raw.title !== undefined && !shortText(raw.title, MAX_TITLE)) return null;
  if (raw.description !== undefined && !(typeof raw.description === 'string' && raw.description.length <= MAX_DESCRIPTION)) return null;
  if (raw.type !== undefined && !TYPES.includes(raw.type)) return null;
  if (raw.priority !== undefined && !PRIORITIES.includes(raw.priority)) return null;
  if (raw.dueDate !== undefined && !(typeof raw.dueDate === 'string' && DATE_RE.test(raw.dueDate))) return null;
  if (raw.status !== undefined && !STATUSES.includes(raw.status)) return null;
  const out = { action: raw.action, ticketId: raw.ticketId || null, fields: {} };
  for (const k of ['title', 'description', 'type', 'priority', 'dueDate', 'status']) if (raw[k] !== undefined) out.fields[k] = raw[k];
  return out;
}

const toCard = (t) => ({ ticketId: t.id, title: t.title, status: t.status, priority: t.priority, type: t.type, dueDate: t.dueDate || null, clientName: t.clientName || null });
const forModel = (t, action) => ({ ok: true, action, ticket: { id: t.id, title: t.title, status: t.status, priority: t.priority, type: t.type, dueDate: t.dueDate || null, client: t.clientName || null } });
const REFUSED = { ok: false, error: 'Ticket not found.' };

/** Run one call for this person. Returns { ok, card, result } (result is what the model is told). */
async function execute({ userId, input, db = require('../../db').pool, logger = getLogger() }) {
  const action = isPlainObject(input) && ACTIONS.includes(input.action) ? input.action : 'invalid';
  const args = normalizeToolInput(input);
  if (!args || !positiveId(userId)) { logger.info({ action, status: 'invalid_input' }, '[chat/tool] vault_ticket'); return { ok: false, card: null, result: { ok: false, error: 'Invalid ticket arguments.' } }; }
  if (!(await canUseTickets(db, userId))) { logger.info({ action, status: 'no_access' }, '[chat/tool] vault_ticket'); return { ok: false, card: null, result: { ok: false, error: 'Tickets is not available to this person.' } }; }
  const tickets = require('../tickets');
  const c = typeof db.connect === 'function' ? await db.connect() : db;
  try {
    let t;
    if (args.action === 'lookup') {
      t = await tickets.get(c, args.ticketId);
    } else {
      await c.query('BEGIN');
      t = args.action === 'create' ? await tickets.create(c, userId, args.fields) : await tickets.update(c, userId, args.ticketId, args.fields);
      await c.query('COMMIT');
    }
    logger.info({ action, status: 'ok' }, '[chat/tool] vault_ticket');
    return { ok: true, card: toCard(t), result: forModel(t, args.action) };
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    const notFound = err && (err.status === 404 || /not found/i.test(err.message || ''));
    logger.info({ action, status: notFound ? 'not_found' : 'error' }, '[chat/tool] vault_ticket');
    return { ok: false, card: null, result: notFound ? REFUSED : { ok: false, error: 'Ticket action unavailable.' } };
  } finally { if (c !== db) c.release(); }
}

module.exports = { TOOL_NAME, SYSTEM_GUIDANCE, anthropicToolDefinition, geminiToolDeclaration, normalizeToolInput, execute };

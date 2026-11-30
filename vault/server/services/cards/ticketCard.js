'use strict';

// The ticket card's shape (docs/cards.md): the same envelope as the task card ({ version, surfaceId, catalogId, components, dataModel },
// services/chatUiCatalog.js) with its own strict allowlist. The browser has an identical copy (client/src/components/cards/ticketCard.mjs);
// server/services/cards/cards.test.js fails if the two drift. Every card prop is bound to its own data-model key, and the buttons depend
// on the ticket's status, so the server rebuilds the whole card after a button is pressed.

const { PROTOCOL_VERSION, CATALOG_ID, COMPONENT_TYPES } = require('../chatUiCatalog');

const CARD_TYPE = 'VaultTicketCard';
const BUTTON_TYPE = COMPONENT_TYPES.BUTTON;
const STATUSES = Object.freeze(['open', 'in_progress', 'waiting', 'done']);
const PRIORITIES = Object.freeze(['high', 'medium', 'low']);
const TYPES = Object.freeze(['client', 'bug', 'admin', 'idea']);
const ACTIONS = Object.freeze(['startTicket', 'closeTicket', 'reopenTicket', 'openTicket']);
const ICONS = Object.freeze(['play', 'check', 'rotate-ccw', 'external-link']);
// what each status button sets the ticket to
const ACTION_STATUS = Object.freeze({ startTicket: 'in_progress', closeTicket: 'done', reopenTicket: 'open' });
const PROPS = Object.freeze(['title', 'ticketId', 'status', 'priority', 'type', 'dueDate', 'clientName']);
const DATA_KEYS = Object.freeze(['/title', '/ticketId', '/messageId', '/status', '/priority', '/type', '/dueDate', '/clientName']);
const SURFACE_ID_RE = /^vault-([A-Za-z0-9_-]+)-([0-9]+)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const exactKeys = (obj, keys) => { const a = Object.keys(obj).sort(); const b = [...keys].sort(); return a.length === b.length && a.every((k, i) => k === b[i]); };
const positiveId = (v) => Number.isSafeInteger(v) && v > 0;
const shortText = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const fail = (error) => ({ ok: false, value: null, error });
// deep equality that ignores key order (Postgres JSONB stores object keys in its own order)
const sameShape = (a, b) => {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameShape(x, b[i]));
  if (isPlainObject(a)) return isPlainObject(b) && exactKeys(a, Object.keys(b)) && Object.keys(a).every((k) => sameShape(a[k], b[k]));
  return a === b;
};

/** The buttons for a ticket in this status: Start and Mark done while open or waiting, Mark done while in progress, Reopen once done; always Open ticket. */
function buttonsFor(status) {
  const b = (id, label, icon, call, description) => ({ id, type: BUTTON_TYPE, props: { label, icon, call: { '@call': call } }, '@accessibility': { label, description } });
  const out = [];
  if (status === 'open' || status === 'waiting') out.push(b('start', 'Start', 'play', 'startTicket', 'Mark this ticket in progress'));
  if (status !== 'done') out.push(b('close', 'Mark done', 'check', 'closeTicket', 'Mark this ticket done'));
  if (status === 'done') out.push(b('reopen', 'Reopen', 'rotate-ccw', 'reopenTicket', 'Reopen this ticket'));
  out.push(b('open-ticket', 'Open ticket', 'external-link', 'openTicket', 'Open this ticket in Tickets'));
  return out;
}

/** Build the card for one ticket ({ ticketId, title, status, priority, type, dueDate, clientName }); always validated by the caller. */
function buildTicketCardEnvelope({ sessionId, messageId, ticket }) {
  const buttons = buttonsFor(ticket.status);
  return {
    version: PROTOCOL_VERSION,
    surfaceId: `vault-${sessionId}-${messageId}`,
    catalogId: CATALOG_ID,
    components: [
      {
        id: 'ticket-card', type: CARD_TYPE,
        props: Object.fromEntries(PROPS.map((p) => [p, { '@path': `/${p}` }])),
        children: buttons.map((x) => x.id),
        '@accessibility': { label: 'Ticket', description: 'A ticket the assistant created or looked up.' },
      },
      ...buttons,
    ],
    dataModel: {
      '/title': ticket.title, '/ticketId': ticket.ticketId, '/messageId': messageId, '/status': ticket.status,
      '/priority': ticket.priority, '/type': ticket.type, '/dueDate': ticket.dueDate || null, '/clientName': ticket.clientName || null,
    },
  };
}

function validDataModel(d) {
  if (!isPlainObject(d) || !exactKeys(d, DATA_KEYS)) return false;
  return shortText(d['/title'], 200) && positiveId(d['/ticketId']) && positiveId(d['/messageId']) && STATUSES.includes(d['/status'])
    && PRIORITIES.includes(d['/priority']) && TYPES.includes(d['/type'])
    && (d['/dueDate'] === null || (typeof d['/dueDate'] === 'string' && DATE_RE.test(d['/dueDate'])))
    && (d['/clientName'] === null || shortText(d['/clientName'], 200));
}

/** Strict check; { ok, value, error }, never throws. The buttons must be exactly the ones the ticket's status gives. */
function validateTicketEnvelope(value) {
  if (!isPlainObject(value) || !exactKeys(value, ['version', 'surfaceId', 'catalogId', 'components', 'dataModel'])) return fail('Invalid ticket card');
  if (value.version !== PROTOCOL_VERSION || value.catalogId !== CATALOG_ID) return fail('Unknown UI catalog');
  const m = typeof value.surfaceId === 'string' && value.surfaceId.length <= 200 ? SURFACE_ID_RE.exec(value.surfaceId) : null;
  if (!m) return fail('Invalid surfaceId');
  if (!validDataModel(value.dataModel)) return fail('Invalid UI dataModel');
  if (Number(m[2]) !== value.dataModel['/messageId']) return fail('surfaceId and messageId disagree');
  // the only allowed components are exactly the card and buttons this ticket's status produces
  const expected = buildTicketCardEnvelope({ sessionId: m[1], messageId: value.dataModel['/messageId'], ticket: {
    ticketId: value.dataModel['/ticketId'], title: value.dataModel['/title'], status: value.dataModel['/status'], priority: value.dataModel['/priority'],
    type: value.dataModel['/type'], dueDate: value.dataModel['/dueDate'], clientName: value.dataModel['/clientName'] } });
  if (!sameShape(value.components, expected.components)) return fail('Invalid UI components');
  return { ok: true, value, error: null };
}

/** The card after a button: the same surface with the ticket's new status (and so its new buttons). */
function applyTicketState(envelope, state) {
  const m = SURFACE_ID_RE.exec(envelope.surfaceId);
  const d = envelope.dataModel;
  return buildTicketCardEnvelope({ sessionId: m[1], messageId: d['/messageId'], ticket: {
    ticketId: d['/ticketId'], title: state.title || d['/title'], status: state.status, priority: state.priority || d['/priority'],
    type: state.type || d['/type'], dueDate: state.dueDate !== undefined ? state.dueDate : d['/dueDate'], clientName: d['/clientName'] } });
}

module.exports = { isPlainObject, exactKeys, positiveId, shortText, sameShape, SURFACE_ID_RE, DATE_RE, CARD_TYPE, STATUSES, PRIORITIES, TYPES, ACTIONS, ICONS, ACTION_STATUS, buttonsFor, buildTicketCardEnvelope, validateTicketEnvelope, applyTicketState };

// Browser-side mirror of server/services/chatUiCatalog.js. Both sides use the same strict
// allowlist: the server validates before streaming/storing, the client validates again before
// rendering so a stale or hand-edited uiData can never mount an unknown component.

import { CARD_TYPE as TICKET_CARD_TYPE, validateTicketEnvelope } from './ticketCard.mjs';
import { CARD_TYPE as PLAN_STEP_CARD_TYPE, validatePlanStepEnvelope } from './planStepCard.mjs';
import { CARD_TYPE as PROPOSAL_CARD_TYPE, validateProposalEnvelope } from './ticketProposalCard.mjs';

export const PROTOCOL_VERSION = 'v1.0';
export const CATALOG_ID = 'vault-chat-cards';
export const COMPONENT_TYPES = Object.freeze({ TASK_CARD: 'VaultTaskCard', BUTTON: 'VaultButton' });
export const ALLOWED_ACTIONS = Object.freeze(['toggleTaskComplete', 'openTask']);
export const ALLOWED_ICONS = Object.freeze(['check', 'rotate-ccw', 'external-link', 'list-checks']);
const PRIORITIES = ['high', 'medium', 'low'];

const ENVELOPE_KEYS = ['version', 'surfaceId', 'catalogId', 'components', 'dataModel'];
const COMPONENT_KEYS = ['id', 'type', 'props', 'children', '@accessibility'];
const ACCESSIBILITY_KEYS = ['label', 'description'];
const CARD_PROP_KEYS = ['title', 'taskId', 'completed', 'priority', 'dueDate', 'notes'];
const BUTTON_PROP_KEYS = ['label', 'icon', 'call'];
const DATA_MODEL_KEYS = ['/title', '/taskId', '/messageId', '/completed', '/priority', '/dueDate', '/notes'];
// keys a card prop may bind to: the task card's, plus the ticket card's (ticketCard.mjs checks its own envelope)
const BINDABLE_KEYS = [...DATA_MODEL_KEYS, '/ticketId', '/status', '/type', '/clientName', '/stepId', '/planId', '/planTitle', '/durationDays', '/isMilestone', '/start', '/end', '/description'];
const REQUIRED_DATA_MODEL_KEYS = ['/title', '/taskId', '/messageId', '/completed'];
const SURFACE_ID_RE = /^vault-[A-Za-z0-9_-]+-[0-9]+$/;
const COMPONENT_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,40}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
function exactKeys(obj, keys) {
  const actual = Object.keys(obj).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((k, i) => k === expected[i]);
}
const fail = (error) => ({ ok: false, value: null, error });
const pass = (value) => ({ ok: true, value, error: null });
const positiveId = (v) => Number.isSafeInteger(v) && v > 0;
const shortText = (v, max = 200) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isoDateOrNull = (v) => v === null || (typeof v === 'string' && DATE_RE.test(v));

/** Resolve a literal or `{ '@path': '/x' }` binding against dataModel. Untrusted values fail closed. */
export function resolveBinding(raw, dataModel) {
  if (!isPlainObject(raw)) return raw;
  if (!exactKeys(raw, ['@path'])) return undefined;
  const key = raw['@path'];
  return typeof key === 'string' && BINDABLE_KEYS.includes(key) ? dataModel[key] : undefined;
}

function isValidProp(raw, dataModel, check) {
  if (isPlainObject(raw)) {
    if (!exactKeys(raw, ['@path'])) return false;
    const key = raw['@path'];
    if (typeof key !== 'string' || !DATA_MODEL_KEYS.includes(key)) return false;
    return check(dataModel[key]);
  }
  return check(raw);
}

function validateDataModel(dataModel) {
  if (!isPlainObject(dataModel)) return false;
  if (!Object.keys(dataModel).every((k) => DATA_MODEL_KEYS.includes(k))) return false;
  if (!REQUIRED_DATA_MODEL_KEYS.every((k) => has(dataModel, k))) return false;
  if (!positiveId(dataModel['/taskId']) || !positiveId(dataModel['/messageId'])) return false;
  if (typeof dataModel['/completed'] !== 'boolean') return false;
  if (!shortText(dataModel['/title'], 200)) return false;
  if (has(dataModel, '/priority') && !PRIORITIES.includes(dataModel['/priority'])) return false;
  if (has(dataModel, '/dueDate') && !isoDateOrNull(dataModel['/dueDate'])) return false;
  if (has(dataModel, '/notes') && !(dataModel['/notes'] === null || (typeof dataModel['/notes'] === 'string' && dataModel['/notes'].length <= 1000))) return false;
  return true;
}

function validateComponents(components, dataModel) {
  if (!Array.isArray(components) || components.length < 2 || components.length > 6) return false;
  const ids = new Set();
  for (let i = 0; i < components.length; i += 1) {
    const c = components[i];
    if (!isPlainObject(c) || !Object.keys(c).every((k) => COMPONENT_KEYS.includes(k))) return false;
    if (c.type !== (i === 0 ? COMPONENT_TYPES.TASK_CARD : COMPONENT_TYPES.BUTTON)) return false;
    if (typeof c.id !== 'string' || !COMPONENT_ID_RE.test(c.id) || ids.has(c.id)) return false;
    ids.add(c.id);
    if (!isPlainObject(c.props)) return false;
    if (c['@accessibility'] !== undefined) {
      const a = c['@accessibility'];
      if (!isPlainObject(a) || !Object.keys(a).every((k) => ACCESSIBILITY_KEYS.includes(k)) || !Object.values(a).every((v) => shortText(v, 200))) return false;
    }
    if (c.type === COMPONENT_TYPES.TASK_CARD) {
      if (!exactKeys(c.props, CARD_PROP_KEYS)) return false;
      const validNotes = (v) => v === null || (typeof v === 'string' && v.length <= 1000);
      if (!isValidProp(c.props.title, dataModel, (v) => shortText(v, 200))) return false;
      if (!isValidProp(c.props.taskId, dataModel, positiveId)) return false;
      if (!isValidProp(c.props.completed, dataModel, (v) => typeof v === 'boolean')) return false;
      if (!isValidProp(c.props.priority, dataModel, (v) => PRIORITIES.includes(v))) return false;
      if (!isValidProp(c.props.dueDate, dataModel, isoDateOrNull)) return false;
      if (!isValidProp(c.props.notes, dataModel, validNotes)) return false;
      if (!Array.isArray(c.children) || c.children.length < 1 || c.children.length > 4) return false;
      if (c.children.some((id) => typeof id !== 'string' || !COMPONENT_ID_RE.test(id))) return false;
    } else {
      if (has(c, 'children') || !exactKeys(c.props, BUTTON_PROP_KEYS)) return false;
      if (!shortText(c.props.label, 80) || !ALLOWED_ICONS.includes(c.props.icon)) return false;
      if (!isPlainObject(c.props.call) || !exactKeys(c.props.call, ['@call']) || !ALLOWED_ACTIONS.includes(c.props.call['@call'])) return false;
    }
  }
  const buttonIds = new Set(components.slice(1).map((c) => c.id));
  if (components[0].children.some((id) => !buttonIds.has(id))) return false;
  return true;
}

/** Strict client validator: identical rules to the server copy. */
export function validateEnvelope(value) {
  if (!isPlainObject(value)) return fail('UI envelope must be an object');
  if (!exactKeys(value, ENVELOPE_KEYS)) return fail('UI envelope has unexpected properties');
  if (value.version !== PROTOCOL_VERSION) return fail('Unsupported UI protocol version');
  if (value.catalogId !== CATALOG_ID) return fail('Unknown UI catalog');
  if (typeof value.surfaceId !== 'string' || !SURFACE_ID_RE.test(value.surfaceId) || value.surfaceId.length > 200) return fail('Invalid surfaceId');
  if (!validateDataModel(value.dataModel)) return fail('Invalid UI dataModel');
  if (!validateComponents(value.components, value.dataModel)) return fail('Invalid UI components');
  const match = /^vault-([A-Za-z0-9_-]+-[0-9]+)$/.exec(value.surfaceId);
  if (!match || Number(match[1].split('-').pop()) !== value.dataModel['/messageId']) return fail('surfaceId and messageId disagree');
  return pass(value);
}

/** Any known card: ticket, plan-step and ticket-proposal cards by their own rules, anything else as a task card. */
export function validateCard(value) {
  const type = isPlainObject(value) && Array.isArray(value.components) && value.components[0] ? value.components[0].type : null;
  if (type === TICKET_CARD_TYPE) return validateTicketEnvelope(value);
  if (type === PLAN_STEP_CARD_TYPE) return validatePlanStepEnvelope(value);
  if (type === PROPOSAL_CARD_TYPE) return validateProposalEnvelope(value);
  return validateEnvelope(value);
}

/** One SSE `data:` payload -> a validated envelope, or null. Everything else stays plain chat. */
export function parseA2uiEvent(parsed) {
  if (!isPlainObject(parsed) || !has(parsed, 'a2ui')) return null;
  const result = validateCard(parsed.a2ui);
  return result.ok ? result.value : null;
}

/** Apply the server's returned state to the local snapshot (the buttons are literal props). */
export function applyActionState(envelope, state) {
  if (!isPlainObject(envelope) || !isPlainObject(state)) return envelope;
  const next = JSON.parse(JSON.stringify(envelope));
  if (next.dataModel && typeof state.completed === 'boolean') next.dataModel['/completed'] = state.completed;
  const toggle = (next.components || []).find((c) => c.type === COMPONENT_TYPES.BUTTON && c.props?.call?.['@call'] === 'toggleTaskComplete');
  if (toggle && typeof state.completed === 'boolean') {
    toggle.props.label = state.completed ? 'Reopen task' : 'Mark complete';
    toggle.props.icon = state.completed ? 'rotate-ccw' : 'check';
    toggle['@accessibility'] = {
      label: toggle.props.label,
      description: state.completed ? 'Reopen this task' : 'Mark this task complete',
    };
  }
  return validateEnvelope(next).ok ? next : envelope;
}

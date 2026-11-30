'use strict';

// Vault-native, A2UI-v1.0-shaped envelopes for chat cards. No A2UI packages: this is a small
// allowlist of shapes Vault itself owns. Nothing here reads request data from the network; every
// envelope is validated before it is streamed, stored, or acted on.
//
// Shape: { version, surfaceId, catalogId, components, dataModel }
// Bindings use v1.0-style `@path`; button calls use `@call` and component notes use `@accessibility`.
// Unknown component types, extra properties and inline catalogs are rejected outright.

const PROTOCOL_VERSION = 'v1.0';
const CATALOG_ID = 'vault-chat-cards';

const COMPONENT_TYPES = Object.freeze({ TASK_CARD: 'VaultTaskCard', BUTTON: 'VaultButton' });
const ALLOWED_ACTIONS = Object.freeze(['toggleTaskComplete', 'openTask']);
const ALLOWED_ICONS = Object.freeze(['check', 'rotate-ccw', 'external-link', 'list-checks']);
const PRIORITIES = Object.freeze(['high', 'medium', 'low']);

const ENVELOPE_KEYS = Object.freeze(['version', 'surfaceId', 'catalogId', 'components', 'dataModel']);
const COMPONENT_KEYS = Object.freeze(['id', 'type', 'props', 'children', '@accessibility']);
const ACCESSIBILITY_KEYS = Object.freeze(['label', 'description']);
const CARD_PROP_KEYS = Object.freeze(['title', 'taskId', 'completed', 'priority', 'dueDate', 'notes']);
const BUTTON_PROP_KEYS = Object.freeze(['label', 'icon', 'call']);
const DATA_MODEL_KEYS = Object.freeze(['/title', '/taskId', '/messageId', '/completed', '/priority', '/dueDate', '/notes']);
const REQUIRED_DATA_MODEL_KEYS = Object.freeze(['/title', '/taskId', '/messageId', '/completed']);
const ACTION_KEYS = Object.freeze(['surfaceId', 'messageId', 'actionName', 'context']);
const ACTION_CONTEXT_KEYS = Object.freeze(['taskId']);
const CARD_INPUT_KEYS = Object.freeze(['taskId', 'title', 'completed', 'priority', 'dueDate', 'notes']);

// surfaceId is `vault-<sessionId>-<messageId>`; the trailing message id is the real messages.id.
const SURFACE_ID_RE = /^vault-([A-Za-z0-9_-]+)-([0-9]+)$/;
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

function positiveId(v) {
  return Number.isSafeInteger(v) && v > 0;
}
function shortText(v, max = 200) {
  return typeof v === 'string' && v.length > 0 && v.length <= max;
}
function isoDateOrNull(v) {
  return v === null || (typeof v === 'string' && DATE_RE.test(v));
}

function parseSurfaceId(surfaceId) {
  if (typeof surfaceId !== 'string') return null;
  const m = SURFACE_ID_RE.exec(surfaceId);
  if (!m) return null;
  return { sessionId: m[1], messageId: Number(m[2]) };
}

/** Check a literal or a v1.0 `@path` binding, including the value it resolves to. */
function isValidProp(raw, dataModel, check, allowBinding = true) {
  if (isPlainObject(raw)) {
    if (!allowBinding || !exactKeys(raw, ['@path'])) return false;
    const key = raw['@path'];
    if (typeof key !== 'string' || !DATA_MODEL_KEYS.includes(key)) return false;
    return check(dataModel[key]);
  }
  return check(raw);
}

function validateAccessibility(node) {
  if (node['@accessibility'] === undefined) return true;
  const a = node['@accessibility'];
  return isPlainObject(a)
    && Object.keys(a).every((k) => ACCESSIBILITY_KEYS.includes(k))
    && Object.values(a).every((v) => shortText(v, 200));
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
    const expectedType = i === 0 ? COMPONENT_TYPES.TASK_CARD : COMPONENT_TYPES.BUTTON;
    if (c.type !== expectedType) return false;
    if (typeof c.id !== 'string' || !COMPONENT_ID_RE.test(c.id) || ids.has(c.id)) return false;
    ids.add(c.id);
    if (!isPlainObject(c.props) || !validateAccessibility(c)) return false;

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
      if (has(c, 'children')) return false;
      if (!exactKeys(c.props, BUTTON_PROP_KEYS)) return false;
      if (!shortText(c.props.label, 80)) return false;
      if (!ALLOWED_ICONS.includes(c.props.icon)) return false;
      if (!isPlainObject(c.props.call) || !exactKeys(c.props.call, ['@call'])) return false;
      if (!ALLOWED_ACTIONS.includes(c.props.call['@call'])) return false;
    }
  }
  // Every child must actually be a button (ids seen so far include the card itself only at i=0).
  const card = components[0];
  const buttonIds = new Set(components.slice(1).map((c) => c.id));
  if (card.children.some((id) => !buttonIds.has(id))) return false;
  return true;
}

/** Strict validator. Returns { ok, value, error }; never throws on malformed input. */
function validateEnvelope(value) {
  if (!isPlainObject(value)) return fail('UI envelope must be an object');
  if (!exactKeys(value, ENVELOPE_KEYS)) return fail('UI envelope has unexpected properties');
  if (value.version !== PROTOCOL_VERSION) return fail('Unsupported UI protocol version');
  if (value.catalogId !== CATALOG_ID) return fail('Unknown UI catalog');
  if (typeof value.surfaceId !== 'string' || !SURFACE_ID_RE.test(value.surfaceId) || value.surfaceId.length > 200) return fail('Invalid surfaceId');
  if (!validateDataModel(value.dataModel)) return fail('Invalid UI dataModel');
  if (!validateComponents(value.components, value.dataModel)) return fail('Invalid UI components');
  const surface = parseSurfaceId(value.surfaceId);
  if (surface.messageId !== value.dataModel['/messageId']) return fail('surfaceId and messageId disagree');
  return pass(value);
}

function validateActionRequest(value) {
  if (!isPlainObject(value)) return fail('Action payload must be an object');
  if (!exactKeys(value, ACTION_KEYS)) return fail('Action payload has unexpected properties');
  if (typeof value.surfaceId !== 'string' || !SURFACE_ID_RE.test(value.surfaceId)) return fail('Invalid surfaceId');
  if (!positiveId(value.messageId)) return fail('Invalid messageId');
  if (!ALLOWED_ACTIONS.includes(value.actionName)) return fail('Action is not in the Vault catalog');
  if (!isPlainObject(value.context) || !exactKeys(value.context, ACTION_CONTEXT_KEYS) || !positiveId(value.context.taskId)) return fail('Invalid action context');
  const surface = parseSurfaceId(value.surfaceId);
  if (!surface || surface.messageId !== value.messageId) return fail('surfaceId and messageId disagree');
  return pass({ surfaceId: value.surfaceId, messageId: value.messageId, actionName: value.actionName, context: { taskId: value.context.taskId } });
}

/**
 * Pull a compact task-card block out of an assistant reply. The block is data, never markup:
 * a fenced ```vault-task-card JSON object with only allowlisted keys. A malformed block is
 * ignored (the text is left untouched), so model output can never inject a component.
 */
function extractTaskCard(content) {
  if (typeof content !== 'string') return null;
  const re = /```vault-task-card[ \t]*\r?\n([\s\S]*?)```/g;
  const matches = [...content.matchAll(re)];
  if (matches.length === 0) return null;
  let card = null;
  for (const match of matches) {
    if (card) continue;
    try {
      const raw = JSON.parse(match[1].trim());
      if (!isPlainObject(raw) || !Object.keys(raw).every((k) => CARD_INPUT_KEYS.includes(k))) continue;
      if (!positiveId(raw.taskId) || !shortText(raw.title, 200)) continue;
      if (has(raw, 'completed') && typeof raw.completed !== 'boolean') continue;
      if (has(raw, 'priority') && !PRIORITIES.includes(raw.priority)) continue;
      if (has(raw, 'dueDate') && !isoDateOrNull(raw.dueDate)) continue;
      if (has(raw, 'notes') && !(raw.notes === null || (typeof raw.notes === 'string' && raw.notes.length <= 1000))) continue;
      card = {
        taskId: raw.taskId,
        title: raw.title,
        completed: raw.completed === true,
        priority: raw.priority || 'medium',
        dueDate: has(raw, 'dueDate') ? raw.dueDate : null,
        notes: has(raw, 'notes') ? raw.notes : null,
      };
    } catch { /* not a card: leave the text alone */ }
  }
  if (!card) return null;
  return { card, text: content.replace(re, '').replace(/\n{3,}/g, '\n\n').trim() };
}

/** Build the only envelope this slice can produce; it is always re-validated by the caller. */
function buildTaskCardEnvelope({ sessionId, messageId, card }) {
  const bound = (key) => ({ '@path': key });
  return {
    version: PROTOCOL_VERSION,
    surfaceId: `vault-${sessionId}-${messageId}`,
    catalogId: CATALOG_ID,
    components: [
      {
        id: 'task-card',
        type: COMPONENT_TYPES.TASK_CARD,
        props: {
          title: bound('/title'),
          taskId: bound('/taskId'),
          completed: bound('/completed'),
          priority: bound('/priority'),
          dueDate: bound('/dueDate'),
          notes: bound('/notes'),
        },
        children: ['toggle-complete', 'open-task'],
        '@accessibility': { label: 'Suggested task', description: 'A task suggested by the assistant.' },
      },
      {
        id: 'toggle-complete',
        type: COMPONENT_TYPES.BUTTON,
        props: {
          label: card.completed ? 'Reopen task' : 'Mark complete',
          icon: card.completed ? 'rotate-ccw' : 'check',
          call: { '@call': 'toggleTaskComplete' },
        },
        '@accessibility': {
          label: card.completed ? 'Reopen task' : 'Mark complete',
          description: card.completed ? 'Reopen this task' : 'Mark this task complete',
        },
      },
      {
        id: 'open-task',
        type: COMPONENT_TYPES.BUTTON,
        props: { label: 'Open task', icon: 'external-link', call: { '@call': 'openTask' } },
        '@accessibility': { label: 'Open task', description: 'Open this task in Tasks' },
      },
    ],
    dataModel: {
      '/title': card.title,
      '/taskId': card.taskId,
      '/messageId': messageId,
      '/completed': card.completed,
      '/priority': card.priority,
      '/dueDate': card.dueDate,
      '/notes': card.notes,
    },
  };
}

/** Return a new envelope with the completed state applied (card props are @path bindings). */
function applyActionState(envelope, state) {
  const next = JSON.parse(JSON.stringify(envelope));
  const completed = state.completed === true;
  next.dataModel['/completed'] = completed;
  const toggle = next.components.find((c) => c.type === COMPONENT_TYPES.BUTTON && c.props?.call?.['@call'] === 'toggleTaskComplete');
  if (toggle) {
    toggle.props.label = completed ? 'Reopen task' : 'Mark complete';
    toggle.props.icon = completed ? 'rotate-ccw' : 'check';
    toggle['@accessibility'] = {
      label: toggle.props.label,
      description: completed ? 'Reopen this task' : 'Mark this task complete',
    };
  }
  return next;
}

module.exports = {
  PROTOCOL_VERSION,
  CATALOG_ID,
  COMPONENT_TYPES,
  ALLOWED_ACTIONS,
  ALLOWED_ICONS,
  SURFACE_ID_RE,
  DATA_MODEL_KEYS,
  parseSurfaceId,
  validateEnvelope,
  validateActionRequest,
  extractTaskCard,
  buildTaskCardEnvelope,
  applyActionState,
};

'use strict';

// The plan-step card's shape (docs/cards.md): one step of one of the person's own plans, with the plan's name and the step's scheduled
// dates. Same envelope and same rule as the ticket card: the components must be exactly what the step's status gives, and the server
// rebuilds the card after a button. Browser copy: client/src/components/cards/planStepCard.mjs (cards.test.js fails if they drift).

const { PROTOCOL_VERSION, CATALOG_ID, COMPONENT_TYPES } = require('../chatUiCatalog');
const { isPlainObject, exactKeys, positiveId, shortText, sameShape, SURFACE_ID_RE, DATE_RE } = require('./ticketCard');

const CARD_TYPE = 'VaultPlanStepCard';
const BUTTON_TYPE = COMPONENT_TYPES.BUTTON;
const STATUSES = Object.freeze(['todo', 'in-progress', 'done']);
const ACTIONS = Object.freeze(['startStep', 'finishStep', 'reopenStep', 'openPlan']);
const ICONS = Object.freeze(['play', 'check', 'rotate-ccw', 'external-link']);
const ACTION_STATUS = Object.freeze({ startStep: 'in-progress', finishStep: 'done', reopenStep: 'todo' });
const PROPS = Object.freeze(['title', 'stepId', 'planId', 'planTitle', 'status', 'durationDays', 'isMilestone', 'start', 'end']);
const DATA_KEYS = Object.freeze(['/title', '/stepId', '/planId', '/planTitle', '/messageId', '/status', '/durationDays', '/isMilestone', '/start', '/end']);
const fail = (error) => ({ ok: false, value: null, error });
const dateOrNull = (v) => v === null || (typeof v === 'string' && DATE_RE.test(v));

/** Start and Mark done while to do, Mark done while in progress, Reopen once done; always Open plan. */
function buttonsFor(status) {
  const b = (id, label, icon, call, description) => ({ id, type: BUTTON_TYPE, props: { label, icon, call: { '@call': call } }, '@accessibility': { label, description } });
  const out = [];
  if (status === 'todo') out.push(b('start', 'Start', 'play', 'startStep', 'Mark this step in progress'));
  if (status !== 'done') out.push(b('finish', 'Mark done', 'check', 'finishStep', 'Mark this step done'));
  if (status === 'done') out.push(b('reopen', 'Reopen', 'rotate-ccw', 'reopenStep', 'Reopen this step'));
  out.push(b('open-plan', 'Open plan', 'external-link', 'openPlan', 'Open this plan in Plans'));
  return out;
}

/** step: { stepId, planId, planTitle, title, status, durationDays, isMilestone, start, end } */
function buildPlanStepCardEnvelope({ sessionId, messageId, step }) {
  const buttons = buttonsFor(step.status);
  return {
    version: PROTOCOL_VERSION,
    surfaceId: `vault-${sessionId}-${messageId}`,
    catalogId: CATALOG_ID,
    components: [
      {
        id: 'plan-step-card', type: CARD_TYPE,
        props: Object.fromEntries(PROPS.map((p) => [p, { '@path': `/${p}` }])),
        children: buttons.map((x) => x.id),
        '@accessibility': { label: 'Plan step', description: 'A plan step the assistant added or looked up.' },
      },
      ...buttons,
    ],
    dataModel: {
      '/title': step.title, '/stepId': step.stepId, '/planId': step.planId, '/planTitle': step.planTitle, '/messageId': messageId,
      '/status': step.status, '/durationDays': step.durationDays, '/isMilestone': step.isMilestone === true, '/start': step.start || null, '/end': step.end || null,
    },
  };
}

function validDataModel(d) {
  if (!isPlainObject(d) || !exactKeys(d, DATA_KEYS)) return false;
  return shortText(d['/title'], 200) && shortText(d['/planTitle'], 200) && positiveId(d['/stepId']) && positiveId(d['/planId']) && positiveId(d['/messageId'])
    && STATUSES.includes(d['/status']) && Number.isSafeInteger(d['/durationDays']) && d['/durationDays'] >= 0 && d['/durationDays'] <= 10000
    && typeof d['/isMilestone'] === 'boolean' && dateOrNull(d['/start']) && dateOrNull(d['/end']);
}

const stepOf = (d) => ({ stepId: d['/stepId'], planId: d['/planId'], planTitle: d['/planTitle'], title: d['/title'], status: d['/status'],
  durationDays: d['/durationDays'], isMilestone: d['/isMilestone'], start: d['/start'], end: d['/end'] });

function validatePlanStepEnvelope(value) {
  if (!isPlainObject(value) || !exactKeys(value, ['version', 'surfaceId', 'catalogId', 'components', 'dataModel'])) return fail('Invalid plan step card');
  if (value.version !== PROTOCOL_VERSION || value.catalogId !== CATALOG_ID) return fail('Unknown UI catalog');
  const m = typeof value.surfaceId === 'string' && value.surfaceId.length <= 200 ? SURFACE_ID_RE.exec(value.surfaceId) : null;
  if (!m) return fail('Invalid surfaceId');
  if (!validDataModel(value.dataModel)) return fail('Invalid UI dataModel');
  if (Number(m[2]) !== value.dataModel['/messageId']) return fail('surfaceId and messageId disagree');
  const expected = buildPlanStepCardEnvelope({ sessionId: m[1], messageId: value.dataModel['/messageId'], step: stepOf(value.dataModel) });
  if (!sameShape(value.components, expected.components)) return fail('Invalid UI components');
  return { ok: true, value, error: null };
}

/** The card after a button: rebuilt from the step as it now is (status, and dates, which may move). */
function applyPlanStepState(envelope, state) {
  const m = SURFACE_ID_RE.exec(envelope.surfaceId);
  return buildPlanStepCardEnvelope({ sessionId: m[1], messageId: envelope.dataModel['/messageId'], step: { ...stepOf(envelope.dataModel), ...state } });
}

module.exports = { CARD_TYPE, STATUSES, ACTIONS, ICONS, ACTION_STATUS, buttonsFor, buildPlanStepCardEnvelope, validatePlanStepEnvelope, applyPlanStepState };

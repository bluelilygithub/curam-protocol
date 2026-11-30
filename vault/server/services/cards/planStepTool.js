'use strict';

// The `vault_plan_step` chat tool (docs/cards.md): add, change or look up ONE step in one of the person's own plans. Offered only to people
// who can use Plans, only on the Claude and Gemini paths, only with Visual cards on. The model names the plan (and step) in words; they are
// matched against the person's own plans only (templates never), and when more than one matches the tool asks which one rather than
// guessing. There is no listing action. Every write goes through Plans' own addStepWithDeps / updateStep, so the schedule is worked out the
// same way as on the Plans page; a status change on a step that is in Tasks goes through the task (kinds/planStep.js).

const { getLogger } = require('../../middleware/requestContext');
const { canUsePlans, stepCardData, setStepStatus } = require('./kinds/planStep');

const TOOL_NAME = 'vault_plan_step';
const ACTIONS = Object.freeze(['create', 'update', 'lookup']);
const STATUSES = Object.freeze(['todo', 'in-progress', 'done']);
const ALLOWED_BY_ACTION = Object.freeze({
  create: ['action', 'planName', 'planId', 'title', 'durationDays', 'isMilestone', 'waitsOn'],
  update: ['action', 'planName', 'planId', 'stepName', 'stepId', 'title', 'durationDays', 'status'],
  lookup: ['action', 'planName', 'planId', 'stepName', 'stepId'],
});
const MAX_NAME = 200;
const MAX_DAYS = 1000;
const MAX_WAITS = 5;
const SHOW_MATCHES = 5;

const TOOL_DESCRIPTION = [
  'Add, change, or look up exactly ONE step in one of the signed-in person\'s own plans in Vault Plans (a plan is a dated schedule of steps).',
  'Name the plan with planName (words from its title) and the step with stepName, or use planId/stepId returned earlier in this reply.',
  'Never use it to list or browse plans. "create" adds a step (title, durationDays in working days, isMilestone for a 0-day milestone,',
  'waitsOn: names of steps in the same plan it comes after). "update" changes a step (status todo | in-progress | done, title, durationDays).',
  'If the tool says more than one plan or step matches, ask the person which one; never guess.',
].join(' ');

const SYSTEM_GUIDANCE = [
  'Plan step cards are available. Call the `vault_plan_step` tool ONLY when the person is adding, changing or asking about one specific',
  'step of one of their plans (e.g. "add a step to the Smith extension: lodge with the certifier, 2 days, after drawings", "mark Site',
  'survey done in the Smith plan"). Use the words they use for the plan and step. If the tool reports several matches, ask which one.',
  'A plan step is not a task (`vault_task`) or a ticket (`vault_ticket`). After the tool returns, finish normally in plain prose.',
].join(' ');

function anthropicToolDefinition() {
  return {
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...ACTIONS], description: 'create | update | lookup. One step only.' },
        planName: { type: 'string', minLength: 1, maxLength: MAX_NAME, description: 'Words from the plan\'s title. Needed unless planId is given.' },
        planId: { type: 'integer', minimum: 1, description: 'Only an id returned earlier in this reply.' },
        stepName: { type: 'string', minLength: 1, maxLength: MAX_NAME, description: 'update/lookup: words from the step\'s title.' },
        stepId: { type: 'integer', minimum: 1, description: 'update/lookup: only an id returned earlier in this reply.' },
        title: { type: 'string', minLength: 1, maxLength: MAX_NAME, description: 'create: the new step\'s name (required). update: a new name.' },
        durationDays: { type: 'integer', minimum: 1, maximum: MAX_DAYS, description: 'Working days the step takes. Default 1.' },
        isMilestone: { type: 'boolean', description: 'create: true for a 0-day milestone.' },
        waitsOn: { type: 'array', maxItems: MAX_WAITS, items: { type: 'string', minLength: 1, maxLength: MAX_NAME }, description: 'create: names of steps in the same plan this one comes after.' },
        status: { type: 'string', enum: [...STATUSES], description: 'update only.' },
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
        action: { type: 'STRING', enum: [...ACTIONS], description: 'create | update | lookup. One step only.' },
        planName: { type: 'STRING', description: 'Words from the plan\'s title. Needed unless planId is given.' },
        planId: { type: 'INTEGER', description: 'Only an id returned earlier in this reply.' },
        stepName: { type: 'STRING', description: 'update/lookup: words from the step\'s title.' },
        stepId: { type: 'INTEGER', description: 'update/lookup: only an id returned earlier in this reply.' },
        title: { type: 'STRING', description: 'create: the new step\'s name (required). update: a new name.' },
        durationDays: { type: 'INTEGER', description: `Working days the step takes, 1 to ${MAX_DAYS}. Default 1.` },
        isMilestone: { type: 'BOOLEAN', description: 'create: true for a 0-day milestone.' },
        waitsOn: { type: 'ARRAY', items: { type: 'STRING' }, description: `create: up to ${MAX_WAITS} names of steps in the same plan this one comes after.` },
        status: { type: 'STRING', enum: [...STATUSES], description: 'update only.' },
      },
      required: ['action'],
    },
  };
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const shortText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const positiveId = (v) => Number.isSafeInteger(v) && v > 0;

/** Fail-closed check of the model's arguments; null rather than throwing. */
function normalizeToolInput(raw) {
  if (!isPlainObject(raw) || !ACTIONS.includes(raw.action)) return null;
  if (!Object.keys(raw).every((k) => ALLOWED_BY_ACTION[raw.action].includes(k))) return null;
  if (raw.planName !== undefined && !shortText(raw.planName, MAX_NAME)) return null;
  if (raw.planId !== undefined && !positiveId(raw.planId)) return null;
  if (raw.planName === undefined && raw.planId === undefined) return null;
  if (raw.stepName !== undefined && !shortText(raw.stepName, MAX_NAME)) return null;
  if (raw.stepId !== undefined && !positiveId(raw.stepId)) return null;
  if (raw.action !== 'create' && raw.stepName === undefined && raw.stepId === undefined) return null;
  if (raw.title !== undefined && !shortText(raw.title, MAX_NAME)) return null;
  if (raw.action === 'create' && raw.title === undefined) return null;
  if (raw.durationDays !== undefined && !(Number.isSafeInteger(raw.durationDays) && raw.durationDays >= 1 && raw.durationDays <= MAX_DAYS)) return null;
  if (raw.isMilestone !== undefined && typeof raw.isMilestone !== 'boolean') return null;
  if (raw.waitsOn !== undefined && !(Array.isArray(raw.waitsOn) && raw.waitsOn.length <= MAX_WAITS && raw.waitsOn.every((w) => shortText(w, MAX_NAME)))) return null;
  if (raw.status !== undefined && !STATUSES.includes(raw.status)) return null;
  if (raw.action === 'update' && !['title', 'durationDays', 'status'].some((k) => raw[k] !== undefined)) return null;
  return { ...raw };
}

const norm = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();
/** Items whose title is the name exactly; failing that, whose title contains every word of it. */
function matchByName(items, name) {
  const want = norm(name);
  const exact = items.filter((x) => norm(x.title) === want);
  if (exact.length) return exact;
  const words = want.split(' ').filter(Boolean);
  return items.filter((x) => { const t = norm(x.title); return words.every((w) => t.includes(w)); });
}
class Ask extends Error {} // a refusal the model can pass on to the person (which one? none found?)
function pickOne(items, name, what) {
  const found = matchByName(items, name);
  if (found.length === 1) return found[0];
  if (!found.length) throw new Ask(`No ${what} matches "${name}". Ask the person for its name.`);
  const names = found.slice(0, SHOW_MATCHES).map((x) => `"${x.title}"`).join(', ');
  throw new Ask(`More than one ${what} matches "${name}" (${names}${found.length > SHOW_MATCHES ? ', …' : ''}). Ask the person which one.`);
}

async function findPlan(db, userId, args) {
  const plans = require('../plans');
  if (args.planId) return args.planId; // ownership is checked when it is loaded
  return pickOne(await plans.list(db, userId), args.planName, 'plan').id; // list() never includes templates
}

const forModel = (d, action) => ({ ok: true, action, step: { id: d.stepId, planId: d.planId, plan: d.planTitle, title: d.title, status: d.status,
  workingDays: d.durationDays, milestone: d.isMilestone, start: d.start, end: d.end } });

/** Run one call for this person. Returns { ok, card, result } (result is what the model is told). */
async function execute({ userId, input, db = require('../../db').pool, logger = getLogger() }) {
  const action = isPlainObject(input) && ACTIONS.includes(input.action) ? input.action : 'invalid';
  const log = (status) => logger.info({ action, status }, '[chat/tool] vault_plan_step');
  const args = normalizeToolInput(input);
  if (!args || !positiveId(userId)) { log('invalid_input'); return { ok: false, card: null, result: { ok: false, error: 'Invalid plan step arguments.' } }; }
  if (!(await canUsePlans(db, userId))) { log('no_access'); return { ok: false, card: null, result: { ok: false, error: 'Plans is not available to this person.' } }; }
  const plans = require('../plans');
  try {
    const planId = await findPlan(db, userId, args);
    const loaded = await plans.get(db, userId, planId).catch(() => null);
    if (!loaded || loaded.plan.isTemplate) throw new Ask('That plan was not found.');
    let stepId;
    if (args.action === 'create') {
      const waitsOn = (args.waitsOn || []).map((w) => pickOne(loaded.steps, w, `step in "${loaded.plan.title}"`).id);
      const step = await plans.addStepWithDeps(db, userId, planId, { title: args.title, durationDays: args.durationDays, isMilestone: args.isMilestone === true, waitsOn });
      stepId = step.id;
    } else {
      const step = args.stepId ? loaded.steps.find((s) => s.id === args.stepId) : pickOne(loaded.steps, args.stepName, `step in "${loaded.plan.title}"`);
      if (!step) throw new Ask('That step was not found in that plan.');
      stepId = step.id;
      if (args.action === 'update') {
        const fields = {};
        if (args.title !== undefined) fields.title = args.title;
        if (args.durationDays !== undefined) fields.durationDays = args.durationDays;
        if (Object.keys(fields).length) await plans.inTransaction(db, (c) => plans.updateStep(c, userId, planId, stepId, fields));
        if (args.status !== undefined && args.status !== step.status) {
          const card = await stepCardData(db, userId, planId, stepId);
          await setStepStatus(db, userId, card, args.status);
        }
      }
    }
    const card = await stepCardData(db, userId, planId, stepId);
    if (!card) throw new Ask('That step was not found.');
    log('ok');
    return { ok: true, card: card.data, result: forModel(card.data, args.action) };
  } catch (err) {
    // our own questions, and Plans' own refusals (60-step limit, a loop of dependencies, …), are safe to pass on; anything else is not
    const say = err instanceof Ask || (err instanceof plans.PlanError && err.status < 500);
    log(err instanceof Ask ? 'asked' : say ? 'refused' : 'error');
    return { ok: false, card: null, result: { ok: false, error: say ? err.message : 'Plan step action unavailable.' } };
  }
}

module.exports = { TOOL_NAME, SYSTEM_GUIDANCE, anthropicToolDefinition, geminiToolDeclaration, normalizeToolInput, matchByName, execute };

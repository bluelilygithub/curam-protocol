'use strict';

// The plan-step card (docs/cards.md). Plans are private: the step must be in one of the person's own plans (never a template), and the
// person must be able to use Plans. A status button goes through Plans' own updateStep; a step that has been sent to Tasks takes its
// status from its task (docs/plans.md), so for those the button changes the task through Tasks' changeTaskStatus and the step follows.

const planStepCard = require('../planStepCard');

async function canUsePlans(db, userId) {
  const { rows } = await db.query('SELECT "isAdmin" FROM users WHERE id = $1', [userId]);
  if (!rows[0]) return false;
  if (rows[0].isAdmin) return true;
  const access = await require('../../../middleware/auth').loadFeatureAccess(userId);
  return access && access.plans === true;
}

/** The card's data for one of the person's own steps, with its scheduled dates; null when it is not theirs (or is in a template). */
async function stepCardData(db, userId, planId, stepId) {
  const plans = require('../../plans');
  let full;
  try { full = await plans.get(db, userId, planId); } catch (_) { return null; }
  if (full.plan.isTemplate) return null;
  const step = full.steps.find((s) => s.id === stepId);
  if (!step) return null;
  const placed = (full.schedule && full.schedule.steps && full.schedule.steps[step.id]) || {};
  return {
    data: { stepId: step.id, planId: full.plan.id, planTitle: full.plan.title, title: step.title, status: step.status,
      durationDays: step.durationDays, isMilestone: step.isMilestone === true, start: placed.start || null, end: placed.end || null },
    taskId: full.tasks[step.id] ? full.tasks[step.id].taskId : null,
    full,
  };
}

/** Give a step a status: through its task when it is in Tasks, else through Plans' updateStep. */
async function setStepStatus(db, userId, card, status) {
  if (card.taskId) {
    await require('../../../routes/tasks').changeTaskStatus(userId, card.taskId, status, 'from a plan card');
    return;
  }
  const plans = require('../../plans');
  const c = typeof db.connect === 'function' ? await db.connect() : db;
  try {
    await c.query('BEGIN');
    await plans.updateStep(c, userId, card.data.planId, card.data.stepId, { status });
    await c.query('COMMIT');
  } catch (err) { await c.query('ROLLBACK').catch(() => {}); throw err; } finally { if (c !== db) c.release(); }
}

module.exports = {
  name: 'planStep',
  componentType: planStepCard.CARD_TYPE,
  actions: [...planStepCard.ACTIONS],
  canUsePlans,
  stepCardData,
  setStepStatus,
  validate: (envelope) => planStepCard.validatePlanStepEnvelope(envelope),
  contextOk: (envelope, context) => !!context && Number.isSafeInteger(context.stepId) && Number.isSafeInteger(context.planId)
    && envelope.dataModel['/stepId'] === context.stepId && envelope.dataModel['/planId'] === context.planId,
  async run(db, userId, actionName, context) {
    if (!(await canUsePlans(db, userId))) return { notFound: true };
    let card = await stepCardData(db, userId, context.planId, context.stepId);
    if (!card) return { notFound: true };
    const target = planStepCard.ACTION_STATUS[actionName];
    if (target && target !== card.data.status) {
      await setStepStatus(db, userId, card, target);
      card = await stepCardData(db, userId, context.planId, context.stepId);
    }
    return card.data;
  },
  applyState: (envelope, state) => planStepCard.applyPlanStepState(envelope, state),
};

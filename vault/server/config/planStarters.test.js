'use strict';
// node server/config/planStarters.test.js — every starter template is sound: real links and groups, no loops, milestones with no days.
const assert = require('node:assert/strict');
const { STARTERS } = require('./planStarters');
const sched = require('../services/planSchedule');

assert.equal(STARTERS.length, 9);
assert.equal(new Set(STARTERS.map((t) => t.key)).size, STARTERS.length, 'unique keys');
for (const t of STARTERS) {
  assert.ok(t.title && t.description && t.steps.length >= 5, `${t.key} complete`);
  const refs = new Set(t.steps.map((x) => x.ref));
  assert.equal(refs.size, t.steps.length, `${t.key}: unique refs`);
  const groups = new Set(t.steps.filter((x) => x.group).map((x) => x.group));
  const deps = [];
  t.steps.forEach((x, i) => {
    if (x.group) assert.ok(refs.has(x.group), `${t.key}/${x.ref}: its group exists`);
    if (groups.has(x.ref)) { assert.equal(x.days, undefined, `${t.key}/${x.ref}: a group has no days`); assert.equal((x.waitsOn || []).length, 0, `${t.key}/${x.ref}: a group has no links`); }
    else if (x.milestone) assert.equal(x.days, undefined, `${t.key}/${x.ref}: a milestone has no days`);
    else assert.ok(Number.isInteger(x.days) && x.days >= 1 && x.days <= 250, `${t.key}/${x.ref}: 1 to 250 days`);
    for (const [r, lag] of x.waitsOn || []) {
      assert.ok(refs.has(r) && !groups.has(r), `${t.key}/${x.ref}: waits on a real step, not a group`);
      assert.ok(Number.isInteger(lag) && lag >= -120 && lag <= 120, `${t.key}/${x.ref}: lag in range`);
      const a = i + 1; const b = t.steps.findIndex((y) => y.ref === r) + 1;
      assert.ok(!sched.wouldCycle(deps, a, b), `${t.key}/${x.ref}: no loop`);
      deps.push({ stepId: a, blockedByStepId: b, lagDays: lag });
    }
  });
  // it can be dated
  const steps = t.steps.map((x, i) => ({ id: i + 1, parentStepId: x.group ? t.steps.findIndex((y) => y.ref === x.group) + 1 : null, startDate: null, durationDays: x.milestone || groups.has(x.ref) ? 0 : x.days, isMilestone: !!x.milestone }));
  const r = sched.schedule({ steps, deps, startDate: '2027-02-01' });
  assert.ok(r.projectEnd > '2027-02-01', `${t.key} schedules`);
}
console.log('planStarters: all passed');

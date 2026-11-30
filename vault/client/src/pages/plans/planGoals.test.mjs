// node client/src/pages/plans/planGoals.test.mjs — every job tile names real controls and does exactly one real thing.
import assert from 'node:assert/strict';
import { PLAN_GOALS } from './planGoals.mjs';
import { GUIDE_TOOLS } from './plansTools.mjs';
import { viewOf } from './planLogic.mjs';

const ids = new Set(GUIDE_TOOLS.map((t) => t.id));
assert.equal(new Set(PLAN_GOALS.map((g) => g.id)).size, PLAN_GOALS.length, 'job ids are unique');
for (const g of PLAN_GOALS) {
  assert.ok(g.title && g.blurb && g.icon && g.steps.length >= 1, `${g.id} is complete`);
  for (const s of g.steps) assert.ok(ids.has(s.tool) && s.note, `${g.id}: ${s.tool} is a real control with a note`);
  assert.equal([g.newPlan, g.view, g.draft].filter(Boolean).length, 1, `${g.id} does exactly one thing`);
  if (g.view) assert.ok(viewOf(g.view) || g.view === 'templates', `${g.id}: ${g.view} is a real list`);
}
console.log('planGoals.test.mjs: all passed');

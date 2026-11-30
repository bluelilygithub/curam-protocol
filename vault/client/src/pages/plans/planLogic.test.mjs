// node client/src/pages/plans/planLogic.test.mjs
import assert from 'node:assert/strict';
import { fmtDay, fitMessage, orderedRows, timelineTasks, timelineRange, filterPlans, progressText, waitOptions, workDaysInclusive, dragToStepChange, addWaitOptions, defaultWaitOn, lagText, chainText, christmasShutdown, PLAN_VIEWS, viewOf, clientViews, newPlanProblems, planChecks, splitDefault, joinLength, joinProblem, shutdownText, siblingsOf, moveIndex, groupChoices, setTicked, relinkUnticked, splitDraftStep, joinDraftSteps, draftGroups } from './planLogic.mjs';

assert.equal(fmtDay('2026-12-07'), 'Mon 7 Dec');
assert.equal(fmtDay('2026-01-01'), 'Thu 1 Jan');
assert.equal(fmtDay(null), '');
assert.equal(fmtDay('soon'), '');

const plan = { targetEndDate: '2026-12-11' };
assert.equal(fitMessage(plan, null).tone, 'warn');                                         // a circle
assert.match(fitMessage(plan, null).text, /circle/);
assert.match(fitMessage({}, { scheduled: false }).text, /Add a start date/);
{
  const m = fitMessage(plan, { scheduled: false, suggestedStart: '2026-12-04' });
  assert.equal(m.useStart, '2026-12-04');
  assert.match(m.text, /start on Fri 4 Dec/);
}
assert.equal(fitMessage(plan, { scheduled: true, projectStart: null, projectEnd: null, workDays: 0, fit: null }).text, 'Add a step to see when the plan finishes.'); // dated plan, no steps yet
assert.match(fitMessage({}, { scheduled: true, projectEnd: '2026-12-14', workDays: 6, fit: null }).text, /Finishes Mon 14 Dec, 6 working days/);
assert.match(fitMessage({}, { scheduled: true, projectEnd: '2026-12-08', workDays: 1, fit: null }).text, /1 working day from/);
assert.equal(fitMessage(plan, { scheduled: true, projectEnd: '2026-12-09', workDays: 3, fit: { fits: true, slackWorkDays: 2, overByWorkDays: 0 } }).tone, 'ok');
assert.match(fitMessage(plan, { scheduled: true, projectEnd: '2026-12-09', workDays: 3, fit: { fits: true, slackWorkDays: 2, overByWorkDays: 0 } }).text, /2 working days before Fri 11 Dec/);
assert.match(fitMessage(plan, { scheduled: true, projectEnd: '2026-12-11', workDays: 5, fit: { fits: true, slackWorkDays: 0, overByWorkDays: 0 } }).text, /Fits exactly/);
{
  const m = fitMessage(plan, { scheduled: true, projectEnd: '2026-12-14', workDays: 6, fit: { fits: false, slackWorkDays: 0, overByWorkDays: 1 } });
  assert.equal(m.tone, 'warn');
  assert.match(m.text, /Over by 1 working day\./);
}

const steps = [
  { id: 1, title: 'A', parentStepId: null, status: 'todo', isMilestone: false },
  { id: 2, title: 'B', parentStepId: 1, status: 'done', isMilestone: false },
  { id: 3, title: 'C', parentStepId: null, status: 'todo', isMilestone: true },
  { id: 4, title: 'D', parentStepId: 1, status: 'todo', isMilestone: false },
  { id: 5, title: 'orphan', parentStepId: 99, status: 'todo', isMilestone: false },   // parent is gone: shown at the top level, not lost
];
assert.deepEqual(orderedRows(steps).map((r) => [r.step.id, r.depth, r.isGroup]), [[1, 0, true], [2, 1, false], [4, 1, false], [3, 0, false], [5, 0, false]]);

const deps = [{ stepId: 3, blockedByStepId: 2 }, { stepId: 3, blockedByStepId: 4 }];
const schedule = { scheduled: true, projectStart: '2026-12-07', projectEnd: '2026-12-10', steps: { 2: { start: '2026-12-07', end: '2026-12-08' }, 3: { start: '2026-12-10', end: '2026-12-10' } } };
const tl = timelineTasks(steps, deps, schedule);
assert.deepEqual(tl.find((t) => t.id === 3).blockerIds, [2, 4]);
assert.equal(tl.find((t) => t.id === 3).isMilestone, true);
assert.equal(tl.find((t) => t.id === 2).startDate, '2026-12-07');
assert.equal(tl.find((t) => t.id === 4).dueDate, null);                                  // not placed yet: the Timeline lists it as unscheduled
assert.equal(tl.find((t) => t.id === 2).parentTaskId, 1);

assert.deepEqual(timelineRange({ targetEndDate: '2026-12-18' }, schedule), { startDate: '2026-12-07', targetEndDate: '2026-12-18' });   // the end date is later: show the gap
assert.deepEqual(timelineRange({ targetEndDate: '2026-12-08' }, schedule), { startDate: '2026-12-07', targetEndDate: '2026-12-10' });   // the work runs past it: show the work
assert.equal(timelineRange({}, { scheduled: false, projectStart: null }), null);

const items = [{ title: 'Kitchen reno', description: 'tiles and plumbing' }, { title: 'Website', description: '' }];
assert.equal(filterPlans(items, '').length, 2);
assert.deepEqual(filterPlans(items, 'kitchen plumb').map((p) => p.title), ['Kitchen reno']);
assert.equal(filterPlans(items, 'kitchen website').length, 0);

assert.equal(progressText({ stepCount: 0, doneCount: 0 }), 'No steps yet');
assert.equal(progressText({ stepCount: 8, doneCount: 3 }), '3 of 8 done');

assert.deepEqual(waitOptions(steps[2], steps, deps).map((s) => s.id), [5]);              // not itself, not group A (it has sub-steps), not B or D (already chosen)

// ---- dragging a bar (2026-12-07 is a Monday) ----
assert.equal(workDaysInclusive('2026-12-07', '2026-12-11'), 5);
assert.equal(workDaysInclusive('2026-12-07', '2026-12-14'), 6);                          // the weekend is not counted
assert.equal(workDaysInclusive('2026-12-07', '2026-12-14', 'all'), 8);
assert.equal(workDaysInclusive('2026-12-12', '2026-12-13'), 0);                          // a weekend alone is no working days
assert.equal(workDaysInclusive('2026-12-14', '2026-12-07'), 0);
assert.equal(workDaysInclusive('soon', '2026-12-07'), 0);
{
  const step = { id: 2, startDate: null, durationDays: 3 };
  assert.deepEqual(dragToStepChange(step, { startDate: '2026-12-09', endDate: '2026-12-11' }, 'move'), { startDate: '2026-12-09' });   // a move pins the start
  assert.equal(dragToStepChange({ ...step, startDate: '2026-12-09' }, { startDate: '2026-12-09', endDate: '2026-12-11' }, 'move'), null);   // dropped where it already was
  assert.deepEqual(dragToStepChange(step, { startDate: '2026-12-09', endDate: '2026-12-15' }, 'resize'), { durationDays: 5 });          // Wed to Tue: Wed Thu Fri Mon Tue
  assert.deepEqual(dragToStepChange(step, { startDate: '2026-12-09', endDate: '2026-12-08' }, 'resize'), { durationDays: 1 });          // never below one day
  assert.equal(dragToStepChange(step, { startDate: '2026-12-09', endDate: '2026-12-11' }, 'resize'), null);                            // same length: nothing to save
  assert.deepEqual(dragToStepChange(step, { startDate: '2026-12-11', endDate: '2026-12-14' }, 'resize', 'all'), { durationDays: 4 });
  assert.equal(dragToStepChange(null, {}, 'move'), null);
  assert.equal(timelineTasks(steps, deps, schedule).find((t) => t.id === 1).locked, true);                                          // step 1 holds sub-steps
  assert.equal(timelineTasks(steps, deps, schedule).find((t) => t.id === 3).locked, false);
}

// ---- the waits-on choice when adding a step ----
{
  // 1 Survey, 2 Design (a group: 3 Drawings, 4 Calcs), 5 Sign-off
  const st = [{ id: 1, parentStepId: null }, { id: 2, parentStepId: null }, { id: 3, parentStepId: 2 }, { id: 4, parentStepId: 2 }, { id: 5, parentStepId: null }];
  assert.equal(defaultWaitOn(st, null), 5);                       // the last top-level step
  assert.equal(defaultWaitOn(st, 2), 4);                          // the last step in the same group
  assert.equal(defaultWaitOn(st, 5), null);                       // first sub-step of a new group: nothing
  assert.equal(defaultWaitOn(st.slice(0, 4), null), null);        // the step before is a group: nothing
  assert.equal(defaultWaitOn([], null), null);
  assert.deepEqual(addWaitOptions(st, null).map((s) => s.id), [1, 3, 4, 5]);   // never a group
  assert.deepEqual(addWaitOptions(st, 5).map((s) => s.id), [1, 3, 4]);         // never the step it goes inside
}

// ---- holidays, lag and the critical path on the page ----
{
  assert.equal(workDaysInclusive('2026-12-21', '2026-12-31', 'weekdays', { '2026-12-25': 'Christmas Day', '2026-12-28': 'Boxing Day (additional)' }), 7);
  assert.deepEqual(dragToStepChange({ durationDays: 1 }, { startDate: '2026-12-24', endDate: '2026-12-29' }, 'resize', 'weekdays', { '2026-12-25': 'x', '2026-12-28': 'y' }), { durationDays: 2 });
  assert.equal(lagText(2), '+2'); assert.equal(lagText(-1), '-1'); assert.equal(lagText(0), '');
  assert.equal(chainText([1, 2], { 1: 'Frame', 2: 'Roof' }), 'Frame → Roof');
  assert.equal(chainText([1, 2, 3], { 1: 'A', 2: 'B', 3: 'C' }, 2), 'A → B and 1 more');
  assert.deepEqual(christmasShutdown('2026-12-01'), { from: '2026-12-24', to: '2027-01-08', label: 'Christmas shutdown' });   // back Mon 11 Jan 2027
  assert.deepEqual(christmasShutdown('2027-11-01'), { from: '2027-12-24', to: '2028-01-07', label: 'Christmas shutdown' });   // back Mon 10 Jan 2028
}

// ---- menu lists, new-plan checks, things to check, split and join ----
{
  const items = [{ id: 1, status: 'active', overBy: 0, clientId: 7, clientName: 'Smith' }, { id: 2, status: 'draft', overBy: 2 }, { id: 3, status: 'done', overBy: 4, clientId: 7, clientName: 'Smith' }];
  assert.deepEqual(items.filter(viewOf('over').match).map((p) => p.id), [2], 'a finished plan is not "over"');
  assert.deepEqual(items.filter(viewOf('client-7', items).match).map((p) => p.id), [1, 3]);
  assert.equal(viewOf('client-7', items).label, 'Smith');
  assert.equal(viewOf('nope'), null);
  assert.deepEqual(clientViews(items).map((v) => v.id), ['client-7']);
  assert.ok(PLAN_VIEWS.every((v) => v.tip && v.icon));
  assert.deepEqual(newPlanProblems({ title: 'X', startDate: '2026-12-01' }), []);
  assert.equal(newPlanProblems({ title: ' ', targetEndDate: '2026-12-01' }).length, 1);
  assert.match(newPlanProblems({ title: 'X' })[0], /start date or a finish date/);
  assert.match(newPlanProblems({ title: 'X', startDate: '2026-12-01', clientWork: true })[0], /client/);
  const st = [{ id: 1, title: 'A' }, { id: 2, title: 'B' }, { id: 3, title: 'C' }];
  assert.deepEqual(planChecks({ startDate: '2026-12-01', targetEndDate: '2026-12-31' }, st, [{ stepId: 2, blockedByStepId: 1 }]).map((c) => c.id), ['loose']);
  assert.deepEqual(planChecks({}, [], []).map((c) => c.id), ['no-steps', 'no-dates', 'no-finish']);
  assert.deepEqual(splitDefault(5), { first: 3, second: 2 });
  assert.deepEqual(splitDefault(1), { first: 1, second: 1 });
  const deps = [{ stepId: 2, blockedByStepId: 1 }, { stepId: 3, blockedByStepId: 2 }];
  assert.equal(joinLength([1, 2, 3], deps, { 1: 2, 2: 3, 3: 4 }), 9);
  assert.equal(joinLength([1, 3], [], { 1: 2, 3: 4 }), 4);
  assert.match(joinProblem([1, 3], st, deps), /"B" sits between them/);
  assert.equal(joinProblem([1, 2], st, deps), '');
  assert.match(joinProblem([1, 2], st, deps, { 1: {}, 2: {} }), /already tasks/);
  assert.match(joinProblem([1, 2], [{ id: 1 }, { id: 2, isMilestone: true }], []), /milestone/);
}

// ---- templates and reordering ----
{
  assert.equal(shutdownText({ from: '12-24', to: '01-05', label: 'Christmas', yearly: true }), 'Christmas, 24 Dec to 5 Jan every year');
  assert.equal(shutdownText({ from: '2026-12-24', to: '2027-01-08', label: 'Break' }), 'Break, Thu 24 Dec to Fri 8 Jan');
  const st = [{ id: 1, position: 1 }, { id: 2, position: 2 }, { id: 3, position: 3, parentStepId: 2 }, { id: 4, position: 4 }, { id: 5, position: 5, isMilestone: true }];
  assert.deepEqual(siblingsOf(st[0], st).map((x) => x.id), [1, 2, 4, 5]);
  assert.equal(moveIndex(st[0], st, -1), null);
  assert.equal(moveIndex(st[0], st, 1), 1);
  assert.equal(moveIndex(st[2], st, 1), null, 'alone in its group');
  // into: the group (2) and unlinked steps, never itself, a milestone, or a linked step
  assert.deepEqual(groupChoices(st[3], st, [{ stepId: 1, blockedByStepId: 4 }]).map((c) => c.id), [2, 3]);
  assert.deepEqual(groupChoices(st[1], st, []).map((c) => c.id), [1, 4], 'a group cannot go inside itself or its own sub-step');
}

// ---- Draft with AI: the review screen ----
{
  // survey -> lodge (+0) -> approval (milestone, +15 council) -> scaffold (+2) -> roof; paint alongside
  const steps = [{ ref: 'survey' }, { ref: 'lodge' }, { ref: 'approval', isMilestone: true }, { ref: 'scaffold' }, { ref: 'roof' }, { ref: 'g' }, { ref: 'g1', parentRef: 'g' }, { ref: 'g2', parentRef: 'g' }].map((x) => ({ ticked: true, ...x }));
  const deps = [{ stepRef: 'lodge', blockedByRef: 'survey', lagDays: 0 }, { stepRef: 'approval', blockedByRef: 'lodge', lagDays: 15 }, { stepRef: 'scaffold', blockedByRef: 'approval', lagDays: 2 }, { stepRef: 'roof', blockedByRef: 'scaffold', lagDays: 0 }, { stepRef: 'g2', blockedByRef: 'g1', lagDays: 0 }];
  const name = { survey: 'Survey', lodge: 'Lodge', approval: 'Approval', scaffold: 'Scaffold', roof: 'Roof' };
  // untick approval and scaffold: roof waits on lodge with 15 + 2 = 17
  let t = setTicked(setTicked(steps, 'approval', false), 'scaffold', false);
  let r = relinkUnticked(t, deps, {}, name);
  assert.deepEqual(r.deps.find((d) => d.stepRef === 'roof'), { stepRef: 'roof', blockedByRef: 'lodge', lagDays: 17 });
  assert.match(r.notes.find((n) => n.stepRef === 'roof').text, /Roof now waits on Lodge \+17 \(Scaffold, Approval left out; the waits are added up\)/);
  // the person changes the combined lag
  r = relinkUnticked(t, deps, { 'roof>lodge': 10 }, name);
  assert.equal(r.deps.find((d) => d.stepRef === 'roof').lagDays, 10);
  // tick approval again: the original links come back
  r = relinkUnticked(setTicked(t, 'approval', true), deps, {}, name);
  assert.deepEqual(r.deps.find((d) => d.stepRef === 'scaffold') || null, null);
  assert.deepEqual(r.deps.find((d) => d.stepRef === 'roof'), { stepRef: 'roof', blockedByRef: 'approval', lagDays: 2 });
  // untick the first step: lodge starts with the plan
  r = relinkUnticked(setTicked(steps, 'survey', false), deps, {}, name);
  assert.match(r.notes.find((n) => n.stepRef === 'lodge').text, /starts with the plan/);
  // a group takes its sub-steps; ticking a sub-step ticks its group
  t = setTicked(steps, 'g', false);
  assert.deepEqual(t.filter((x) => !x.ticked).map((x) => x.ref), ['g', 'g1', 'g2']);
  assert.ok(setTicked(t, 'g2', true).find((x) => x.ref === 'g').ticked);
  assert.deepEqual([...draftGroups(steps)], ['g']);
  // split and join on a draft
  const sp = splitDraftStep([{ ref: 'a', title: 'A', days: 6, low: 4, high: 10 }, { ref: 'b', title: 'B', days: 1 }], [{ stepRef: 'b', blockedByRef: 'a', lagDays: 3 }], 'a', 4, 2);
  assert.deepEqual(sp.steps.map((x) => [x.ref, x.days]), [['a', 4], ['a-2', 2], ['b', 1]]);
  assert.deepEqual(sp.deps, [{ stepRef: 'b', blockedByRef: 'a-2', lagDays: 3 }, { stepRef: 'a-2', blockedByRef: 'a', lagDays: 0 }]);
  const jn = joinDraftSteps([{ ref: 'a', title: 'A', days: 2 }, { ref: 'b', title: 'B', days: 3 }, { ref: 'c', title: 'C', days: 1 }], [{ stepRef: 'b', blockedByRef: 'a', lagDays: 0 }, { stepRef: 'c', blockedByRef: 'b', lagDays: 4 }], ['a', 'b']);
  assert.deepEqual(jn.steps.map((x) => [x.ref, x.days]), [['a', 5], ['c', 1]]);
  assert.deepEqual(jn.deps, [{ stepRef: 'c', blockedByRef: 'a', lagDays: 4 }]);
  assert.match(joinDraftSteps([{ ref: 'a', title: 'A', days: 2 }, { ref: 'b', title: 'B', days: 3 }, { ref: 'c', title: 'C', days: 1 }], [{ stepRef: 'b', blockedByRef: 'a' }, { stepRef: 'c', blockedByRef: 'b' }], ['a', 'c']).error, /"B" sits between/);
}

console.log('planLogic: all passed');

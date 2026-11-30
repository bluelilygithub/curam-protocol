'use strict';
// node server/services/planSchedule.test.js   (no database needed)
// 2026-12-07 is a Monday; 2026-12-12 and 12-13 are the weekend.
const assert = require('node:assert/strict');
const p = require('./planSchedule');

// ---- working-day arithmetic ----
assert.equal(p.nextWorkDay('2026-12-12'), '2026-12-14');           // Saturday -> Monday
assert.equal(p.nextWorkDay('2026-12-12', 'all'), '2026-12-12');    // seven-day week
assert.equal(p.prevWorkDay('2026-12-13'), '2026-12-11');           // Sunday -> Friday
assert.equal(p.addWorkDays('2026-12-07', 4), '2026-12-11');
assert.equal(p.addWorkDays('2026-12-07', 5), '2026-12-14');        // skips the weekend
assert.equal(p.subWorkDays('2026-12-14', 1), '2026-12-11');
assert.equal(p.workDaysInclusive('2026-12-07', '2026-12-14'), 6);
assert.equal(p.workDaysInclusive('2026-12-14', '2026-12-07'), 0);
assert.equal(p.endOf('2026-12-07', 3), '2026-12-09');
assert.equal(p.endOf('2026-12-11', 2), '2026-12-14');              // Friday + 2 days ends Monday
assert.equal(p.endOf('2026-12-07', 0), '2026-12-07');              // a milestone ends the day it starts
assert.equal(p.endOf('2026-12-07', 3, 'all'), '2026-12-09');
assert.equal(p.endOf('2026-12-11', 3, 'all'), '2026-12-13');
assert.ok(p.isISO('2026-02-28') && !p.isISO('2026-02-30') && !p.isISO('26-1-1') && !p.isISO(null));

const S = (id, durationDays, extra = {}) => ({ id, parentStepId: null, startDate: null, durationDays, isMilestone: false, ...extra });

// ---- a small plan: A (2d) then B (3d); C (1d) on its own ----
{
  const r = p.schedule({ steps: [S(1, 2), S(2, 3), S(3, 1)], deps: [{ stepId: 2, blockedByStepId: 1 }], startDate: '2026-12-07' });
  assert.deepEqual([r.steps.get(1).start, r.steps.get(1).end], ['2026-12-07', '2026-12-08']);
  assert.deepEqual([r.steps.get(2).start, r.steps.get(2).end], ['2026-12-09', '2026-12-11']);   // starts the day after A ends
  assert.deepEqual([r.steps.get(3).start, r.steps.get(3).end], ['2026-12-07', '2026-12-07']);   // not waiting on anything
  assert.equal(r.projectStart, '2026-12-07');
  assert.equal(r.projectEnd, '2026-12-11');
  assert.equal(r.workDays, 5);
  assert.equal(r.fit, null);                                                                      // no target end date given
}

// ---- fit: over, exactly on, and with room to spare ----
{
  const base = { steps: [S(1, 2), S(2, 3)], deps: [{ stepId: 2, blockedByStepId: 1 }], startDate: '2026-12-07' };
  assert.deepEqual(p.schedule({ ...base, targetEndDate: '2026-12-10' }).fit, { fits: false, overByWorkDays: 1, slackWorkDays: 0 });
  assert.deepEqual(p.schedule({ ...base, targetEndDate: '2026-12-11' }).fit, { fits: true, overByWorkDays: 0, slackWorkDays: 0 });
  assert.deepEqual(p.schedule({ ...base, targetEndDate: '2026-12-15' }).fit, { fits: true, overByWorkDays: 0, slackWorkDays: 2 });
}

// ---- a step crossing a weekend; a seven-day week does not skip it ----
{
  const steps = [S(1, 3), S(2, 3)];
  const deps = [{ stepId: 2, blockedByStepId: 1 }];
  const wk = p.schedule({ steps, deps, startDate: '2026-12-09' });
  assert.deepEqual([wk.steps.get(1).start, wk.steps.get(1).end], ['2026-12-09', '2026-12-11']);
  assert.deepEqual([wk.steps.get(2).start, wk.steps.get(2).end], ['2026-12-14', '2026-12-16']);
  const all = p.schedule({ steps, deps, startDate: '2026-12-09', workWeek: 'all' });
  assert.deepEqual([all.steps.get(2).start, all.steps.get(2).end], ['2026-12-12', '2026-12-14']);
}

// ---- a plan that starts on a weekend starts on Monday ----
assert.equal(p.schedule({ steps: [S(1, 1)], startDate: '2026-12-12' }).steps.get(1).start, '2026-12-14');

// ---- pinned start: honoured, and flagged when it is earlier than a blocker allows ----
{
  const r = p.schedule({
    steps: [S(1, 3), S(2, 1, { startDate: '2026-12-08' }), S(3, 1, { startDate: '2026-12-21' })],
    deps: [{ stepId: 2, blockedByStepId: 1 }, { stepId: 3, blockedByStepId: 1 }], startDate: '2026-12-07',
  });
  assert.equal(r.steps.get(2).start, '2026-12-08');
  assert.equal(r.steps.get(2).conflict, true);       // A runs until the 9th, so the 8th is too early
  assert.equal(r.steps.get(3).start, '2026-12-21');  // later than needed is fine
  assert.equal(r.steps.get(3).conflict, false);
}

// ---- milestones take no time: one lands on the day the step before it ends; the step after it starts the next working day ----
{
  const r = p.schedule({ steps: [S(1, 2), S(2, 5, { isMilestone: true }), S(3, 1)], deps: [{ stepId: 2, blockedByStepId: 1 }, { stepId: 3, blockedByStepId: 2 }], startDate: '2026-12-07' });
  assert.deepEqual([r.steps.get(2).start, r.steps.get(2).end], ['2026-12-08', '2026-12-08']);   // A ends the 8th; the 5 days are ignored for a milestone
  assert.equal(r.steps.get(3).start, '2026-12-09');
  // two milestones in a row share a day, and a milestone with nothing before it sits on the plan's first day
  const m = p.schedule({ steps: [S(1, 0, { isMilestone: true }), S(2, 0, { isMilestone: true }), S(3, 1)], deps: [{ stepId: 2, blockedByStepId: 1 }, { stepId: 3, blockedByStepId: 2 }], startDate: '2026-12-07' });
  assert.equal(m.steps.get(1).start, '2026-12-07');
  assert.equal(m.steps.get(2).start, '2026-12-07');
  assert.equal(m.steps.get(3).start, '2026-12-08');
}

// ---- a group spans its children and takes no dependencies of its own ----
{
  const r = p.schedule({
    steps: [S(1, 0, { }), S(2, 2, { parentStepId: 1 }), S(3, 4, { parentStepId: 1 })],
    deps: [{ stepId: 3, blockedByStepId: 2 }], startDate: '2026-12-07',
  });
  assert.equal(r.steps.get(1).isGroup, true);
  assert.deepEqual([r.steps.get(1).start, r.steps.get(1).end], ['2026-12-07', '2026-12-14']);
  assert.equal(r.workDays, 6);
}

// ---- no start at all: nothing to place, said plainly rather than guessed ----
{
  const r = p.schedule({ steps: [S(1, 2)], deps: [] });
  assert.equal(r.scheduled, false);
  assert.equal(r.steps.get(1).start, null);
  assert.equal(p.schedule({ steps: [S(1, 2, { startDate: '2026-12-09' })] }).steps.get(1).start, '2026-12-09'); // a pinned step supplies the start
}

// ---- circles are refused, and caught before they are saved ----
assert.throws(() => p.schedule({ steps: [S(1, 1), S(2, 1)], deps: [{ stepId: 1, blockedByStepId: 2 }, { stepId: 2, blockedByStepId: 1 }], startDate: '2026-12-07' }), (e) => e.code === 'CYCLE');
{
  const deps = [{ stepId: 2, blockedByStepId: 1 }, { stepId: 3, blockedByStepId: 2 }];
  assert.equal(p.wouldCycle(deps, 1, 3), true);    // 3 waits on 2 waits on 1, so 1 waiting on 3 is a circle
  assert.equal(p.wouldCycle(deps, 1, 1), true);
  assert.equal(p.wouldCycle(deps, 3, 1), false);   // already implied, not a circle
  assert.equal(p.wouldCycle(deps, 4, 3), false);
}

// ---- working backwards from an end date ----
{
  const steps = [S(1, 2), S(2, 3)];
  const deps = [{ stepId: 2, blockedByStepId: 1 }];
  assert.equal(p.startFromEnd({ steps, deps, targetEndDate: '2026-12-18' }), '2026-12-14');   // five working days ending Friday the 18th
  const start = p.startFromEnd({ steps, deps, targetEndDate: '2026-12-18' });
  assert.equal(p.schedule({ steps, deps, startDate: start, targetEndDate: '2026-12-18' }).fit.fits, true);   // forward from there agrees
  assert.equal(p.schedule({ steps, deps, startDate: start, targetEndDate: '2026-12-18' }).projectEnd, '2026-12-18');
  assert.equal(p.startFromEnd({ steps: [], deps: [], targetEndDate: '2026-12-18' }), null);
  assert.equal(p.startFromEnd({ steps, deps, targetEndDate: 'soon' }), null);
}

// ---- why a step starts when it does, and which pins make a plan late ----
{
  // A (3 days) then B (2 days); C waits on B but is pinned to Mon 7th, before B ends: a clash caused by B.
  const steps = [S(1, 3), S(2, 2), { ...S(3, 1), startDate: '2026-12-07' }];
  const deps = [{ stepId: 2, blockedByStepId: 1 }, { stepId: 3, blockedByStepId: 2 }];
  const r = p.schedule({ steps, deps, startDate: '2026-12-07' });
  assert.equal(r.steps.get(1).after, null);
  assert.equal(r.steps.get(2).after, 1);
  assert.equal(r.steps.get(2).auto, '2026-12-10');
  assert.equal(r.steps.get(3).conflict, true);
  assert.equal(r.steps.get(3).after, 2);
  assert.equal(r.steps.get(3).auto, '2026-12-14');     // B ends Fri 11th, so C could start Mon 14th
  // that pin pulls C earlier, so it is not a cause of running late
  assert.deepEqual(p.pinsCausingOverrun({ steps, deps, startDate: '2026-12-07', targetEndDate: '2026-12-08' }), []);
  // C pinned too late (Wed 16th instead of Mon 14th): unpinning it saves two working days
  const late = [S(1, 3), S(2, 2), { ...S(3, 1), startDate: '2026-12-16' }];
  assert.deepEqual(p.pinsCausingOverrun({ steps: late, deps, startDate: '2026-12-07', targetEndDate: '2026-12-11' }), [{ stepId: 3, savesWorkDays: 2 }]);
  // fits: nothing listed
  assert.deepEqual(p.pinsCausingOverrun({ steps: late, deps, startDate: '2026-12-07', targetEndDate: '2026-12-31' }), []);
}

// ---- holidays and shutdowns, lag and lead, slack and the critical path ----
{
  const { calendarFor } = require('./planCalendar');
  const qld = calendarFor({ holidays: 'qld' });
  const shut = calendarFor({ holidays: 'qld', shutdowns: [{ from: '2026-12-24', to: '2027-01-08', label: 'Christmas shutdown' }] });
  const steps = [S(1, 5), S(2, 6)];
  const deps = [{ stepId: 2, blockedByStepId: 1 }];
  // Mon 14 Dec: A 14-18, B from Mon 21 for six working days
  assert.equal(p.schedule({ steps, deps, startDate: '2026-12-14' }).steps.get(2).end, '2026-12-28');                      // no holidays: 21-24, 25, 28
  assert.equal(p.schedule({ steps, deps, startDate: '2026-12-14', workWeek: qld }).steps.get(2).end, '2026-12-30');       // skips Christmas, Boxing Day (Mon 28)
  assert.equal(p.schedule({ steps, deps, startDate: '2026-12-14', workWeek: shut }).steps.get(2).end, '2027-01-13');      // 21-23, then 11-13 Jan
  assert.equal(p.nextWorkDay('2026-12-25', qld), '2026-12-29', 'a pin on Christmas moves to the next working day');
  assert.equal(p.workDaysInclusive('2026-12-21', '2026-12-31', qld), 7);                  // 21-24 and 29-31
  // seven-day week: holidays still off, weekends worked
  assert.equal(p.nextWorkDay('2026-12-25', calendarFor({ holidays: 'qld', workWeek: 'all' })), '2026-12-27');

  // lag and lead: B waits on A (ends Fri 18 Dec) plus two working days, or minus two
  const lag = (n) => p.schedule({ steps: [S(1, 5), S(2, 1)], deps: [{ stepId: 2, blockedByStepId: 1, lagDays: n }], startDate: '2026-12-14' }).steps.get(2).start;
  assert.equal(lag(0), '2026-12-21');
  assert.equal(lag(2), '2026-12-23');
  assert.equal(lag(-2), '2026-12-17');
  assert.equal(lag(-20), '2026-12-14', 'a lead never starts a step before the plan');
  assert.equal(p.schedule({ steps: [S(1, 5), S(2, 1)], deps: [{ stepId: 2, blockedByStepId: 1, lagDays: 4 }], startDate: '2026-12-14', workWeek: qld }).steps.get(2).start, '2026-12-29', 'a lag counts working days, so it skips Christmas');

  // slack: A(5) then B(4); C(2) alongside. A and B drive the finish (Thu 24 Dec); C could slip seven working days
  let r = p.schedule({ steps: [S(1, 5), S(2, 4), S(3, 2)], deps: [{ stepId: 2, blockedByStepId: 1 }], startDate: '2026-12-14' });
  assert.deepEqual([r.steps.get(1).slack, r.steps.get(2).slack, r.steps.get(3).slack], [0, 0, 7]);
  assert.deepEqual([r.steps.get(1).critical, r.steps.get(3).critical], [true, false]);
  assert.deepEqual(r.criticalChain, [1, 2]);
  // a lag on the link: the slack of what comes before takes it into account
  r = p.schedule({ steps: [S(1, 2), S(2, 1), S(3, 5)], deps: [{ stepId: 2, blockedByStepId: 1, lagDays: 2 }], startDate: '2026-12-14' });
  assert.deepEqual([r.steps.get(1).slack, r.steps.get(2).slack], [0, 0]);                 // A 14-15, +2, B on 18th; C 14-18 alongside
  assert.equal(r.steps.get(3).slack, 0);

  // a pinned step on the critical path: A(2) -> P(2, pinned) -> Z(1)
  const pinned = (pin) => p.schedule({ steps: [S(1, 2), { ...S(2, 2), startDate: pin }, S(3, 1)],
    deps: [{ stepId: 2, blockedByStepId: 1 }, { stepId: 3, blockedByStepId: 2 }], startDate: '2026-12-14' });
  r = pinned('2026-12-16');                                                                 // pinned exactly where it would start
  assert.deepEqual(r.criticalChain, [1, 2, 3]);
  assert.deepEqual([1, 2, 3].map((id) => r.steps.get(id).slack), [0, 0, 0]);
  r = pinned('2026-12-18');                                                                 // pinned a day late: it drives the finish, A has two days to spare
  assert.deepEqual(r.criticalChain, [2, 3]);
  assert.deepEqual([1, 2, 3].map((id) => r.steps.get(id).slack), [2, 0, 0]);
  r = pinned('2026-12-15');                                                                 // pinned too early (a clash): A is a day short
  assert.equal(r.steps.get(2).conflict, true);
  assert.equal(r.steps.get(1).slack, -1);
  // a group's slack is the least of its sub-steps
  r = p.schedule({ steps: [S(1, 0), { ...S(2, 3), parentStepId: 1 }, { ...S(3, 1), parentStepId: 1 }], deps: [], startDate: '2026-12-14' });
  assert.equal(r.steps.get(1).slack, 0);
  assert.equal(r.steps.get(3).slack, 2);
}

// ---- join helpers ----
{
  const deps = [{ stepId: 2, blockedByStepId: 1 }, { stepId: 3, blockedByStepId: 2 }];
  assert.equal(p.longestChain([1, 2, 3], deps, { 1: 2, 2: 3, 3: 4 }), 9);      // a chain adds up
  assert.equal(p.longestChain([1, 3], [], { 1: 2, 3: 4 }), 4);                // side by side: the longest
  assert.equal(p.longestChain([1, 2, 3], [deps[0]], { 1: 2, 2: 3, 3: 4 }), 5); // mixed: the longest chain
  assert.equal(p.stepBetween([1, 3], deps), 2);
  assert.equal(p.stepBetween([1, 2], deps), null);
  assert.equal(p.stepBetween([2, 3], deps), null);
}

console.log('planSchedule: all passed');

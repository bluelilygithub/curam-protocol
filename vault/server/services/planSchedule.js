'use strict';

// Plans: the date rules, with no database. Dates are 'YYYY-MM-DD' strings and all arithmetic is done in UTC so a daylight-saving change can
// never move a step by a day. See docs/plans.md.
//
//   schedule({ steps, deps, startDate, targetEndDate, workWeek })  -> where every step lands, when the plan ends, and whether it fits
//   startFromEnd({ steps, deps, targetEndDate, workWeek })         -> the start date that makes the plan finish on the end date
//
// A step has { id, parentStepId, startDate (a pinned start, or null for "as soon as it can"), durationDays, isMilestone }.
// A step with children is a group: it has no length of its own, it spans its children. Dependencies are { stepId, blockedByStepId }
// and only join steps that are not groups.

const DAY = 86400000;

const toDate = (iso) => { const [y, m, d] = String(iso).split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const toISO = (d) => d.toISOString().slice(0, 10);
const isISO = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && toISO(toDate(s)) === s;
const plusDays = (iso, n) => toISO(new Date(toDate(iso).getTime() + n * DAY));
// `workWeek` everywhere below is either 'weekdays' / 'all', or a plan calendar from planCalendar.calendarFor() ({ workWeek, offName })
// that also knows its public holidays and shutdown periods.
const isWorkDay = (d, workWeek) => {
  const cal = typeof workWeek === 'object' && workWeek ? workWeek : null;
  const week = cal ? cal.workWeek : workWeek;
  if (week !== 'all' && (d.getUTCDay() === 0 || d.getUTCDay() === 6)) return false;
  return !(cal && cal.offName(toISO(d)));
};

/** The same day if it is a working day, otherwise the next one. */
function nextWorkDay(iso, workWeek = 'weekdays') {
  let d = toDate(iso);
  while (!isWorkDay(d, workWeek)) d = new Date(d.getTime() + DAY);
  return toISO(d);
}

/** The same day if it is a working day, otherwise the one before. */
function prevWorkDay(iso, workWeek = 'weekdays') {
  let d = toDate(iso);
  while (!isWorkDay(d, workWeek)) d = new Date(d.getTime() - DAY);
  return toISO(d);
}

/** Move forward n working days, starting from the first working day on or after `iso`. */
function addWorkDays(iso, n, workWeek = 'weekdays') {
  let d = toDate(nextWorkDay(iso, workWeek));
  for (let left = n; left > 0;) { d = new Date(d.getTime() + DAY); if (isWorkDay(d, workWeek)) left--; }
  return toISO(d);
}

/** Move back n working days, starting from the last working day on or before `iso`. */
function subWorkDays(iso, n, workWeek = 'weekdays') {
  let d = toDate(prevWorkDay(iso, workWeek));
  for (let left = n; left > 0;) { d = new Date(d.getTime() - DAY); if (isWorkDay(d, workWeek)) left--; }
  return toISO(d);
}

/** How many working days from a to b, both counted. 0 when b is before a. */
function workDaysInclusive(a, b, workWeek = 'weekdays') {
  if (toDate(b) < toDate(a)) return 0;
  let n = 0;
  for (let d = toDate(a); d <= toDate(b); d = new Date(d.getTime() + DAY)) if (isWorkDay(d, workWeek)) n++;
  return n;
}

/** The last day of a step that starts on `start` and takes `durationDays` working days. A milestone (0 days) ends the day it starts. */
function endOf(start, durationDays, workWeek = 'weekdays') {
  const n = Math.max(0, Math.round(Number(durationDays) || 0));
  return n <= 1 ? start : addWorkDays(start, n - 1, workWeek);
}

const maxISO = (a, b) => (a >= b ? a : b);
const minISO = (a, b) => (a <= b ? a : b);

class CycleError extends Error {
  constructor() { super('These steps wait on each other in a circle, so they can never start.'); this.code = 'CYCLE'; }
}

/** The first day a step can start after a step that ends on `end`: the next working day (a milestone: that same day), plus `lag` working days (negative: a lead). */
function startAfter(end, isMilestone, lag = 0, workWeek = 'weekdays') {
  const day = isMilestone ? nextWorkDay(end, workWeek) : nextWorkDay(plusDays(end, 1), workWeek);
  if (lag > 0) return addWorkDays(day, lag, workWeek);
  if (lag < 0) return subWorkDays(day, -lag, workWeek);
  return day;
}
/** The reverse: the latest a step can end so that the step waiting on it can still start on `start`. */
function latestEndBefore(start, isMilestone, lag = 0, workWeek = 'weekdays') {
  let day = nextWorkDay(start, workWeek);
  if (lag > 0) day = subWorkDays(day, lag, workWeek);
  if (lag < 0) day = addWorkDays(day, -lag, workWeek);
  return isMilestone ? prevWorkDay(day, workWeek) : prevWorkDay(plusDays(day, -1), workWeek);
}

function schedule({ steps = [], deps = [], startDate = null, targetEndDate = null, workWeek = 'weekdays' } = {}) {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const children = new Map();
  for (const s of steps) if (s.parentStepId != null && byId.has(s.parentStepId)) {
    if (!children.has(s.parentStepId)) children.set(s.parentStepId, []);
    children.get(s.parentStepId).push(s);
  }
  const isGroup = (s) => children.has(s.id);
  const leaves = steps.filter((s) => !isGroup(s));

  const blockers = new Map(leaves.map((s) => [s.id, []]));
  const lagOf = new Map(); // "stepId>blockedById" -> working days of lag (negative: lead)
  for (const d of deps) {
    if (blockers.has(d.stepId) && blockers.has(d.blockedByStepId)) {
      blockers.get(d.stepId).push(d.blockedByStepId);
      lagOf.set(`${d.stepId}>${d.blockedByStepId}`, Math.round(Number(d.lagDays) || 0));
    }
  }

  // Without a starting point there is nothing to place: the plan start, or failing that the earliest pinned step.
  const pinned = leaves.map((s) => s.startDate).filter(isISO).sort();
  const base = isISO(startDate) ? startDate : (pinned[0] || null);
  const out = new Map();
  if (!base) {
    for (const s of steps) out.set(s.id, { start: null, end: null, conflict: false, isGroup: isGroup(s) });
    return { steps: out, projectStart: null, projectEnd: null, workDays: 0, scheduled: false, fit: null };
  }

  // Place leaves in an order where every blocker comes first (Kahn); anything left over is a circle.
  const indegree = new Map(leaves.map((s) => [s.id, blockers.get(s.id).length]));
  const dependents = new Map(leaves.map((s) => [s.id, []]));
  for (const [id, list] of blockers) for (const b of list) dependents.get(b).push(id);
  const queue = leaves.filter((s) => indegree.get(s.id) === 0).map((s) => s.id);
  const order = []; // blockers before the steps that wait on them; used again for the critical path
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    const s = byId.get(id);
    let earliest = nextWorkDay(base, workWeek);
    let after = null; // the step that sets the earliest day, so the page can say "after X" and why a pin clashes
    // A step starts the working day after the steps it waits on end. A milestone is a point in time, not work, so it lands ON the day
    // the last of them ends (a decision or sign-off adds no day to the plan); the step after it then starts the day after.
    // A lag adds working days after that (a lead, negative, takes them away; never before the plan's first day).
    for (const b of blockers.get(id)) {
      const day = startAfter(out.get(b).end, s.isMilestone, lagOf.get(`${id}>${b}`), workWeek);
      if (day > earliest || (day === earliest && after == null)) { earliest = day; after = b; }
    }
    const pin = isISO(s.startDate) ? nextWorkDay(s.startDate, workWeek) : null;
    const start = pin || earliest;
    out.set(id, { start, end: endOf(start, s.isMilestone ? 0 : s.durationDays, workWeek), conflict: !!pin && pin < earliest, isGroup: false, auto: earliest, after });
    for (const next of dependents.get(id)) {
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  if (order.length < leaves.length) throw new CycleError();

  let projectEnd = null;
  for (const s of leaves) projectEnd = projectEnd ? maxISO(projectEnd, out.get(s.id).end) : out.get(s.id).end;

  // Critical path. Going backwards from the plan's finish, the latest each step could start without moving it; slack is the working days
  // between that and when it starts now. A pinned step stays put, so the steps it waits on must end before its pinned day: when they
  // cannot, their slack is negative (the clash). The chain that drives the finish follows each step's `after` back from the last one.
  const latestStart = new Map();
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i]; const s = byId.get(id); const r = out.get(id);
    let lf = projectEnd;
    for (const j of dependents.get(id)) {
      const sj = byId.get(j); const rj = out.get(j);
      const by = isISO(sj.startDate) ? minISO(rj.start, latestStart.get(j)) : latestStart.get(j);
      lf = minISO(lf, latestEndBefore(by, sj.isMilestone, lagOf.get(`${j}>${id}`), workWeek));
    }
    const ls = s.isMilestone || s.durationDays <= 1 ? lf : subWorkDays(lf, s.durationDays - 1, workWeek);
    latestStart.set(id, ls);
    r.slack = ls >= r.start ? workDaysInclusive(r.start, ls, workWeek) - 1 : -(workDaysInclusive(ls, r.start, workWeek) - 1);
    r.critical = r.slack <= 0;
  }
  const criticalChain = [];
  let cur = leaves.map((s) => s.id).filter((id) => out.get(id).end === projectEnd).sort((a, b) => out.get(a).slack - out.get(b).slack)[0];
  for (let hops = 0; cur != null && hops < 1000; hops++) {
    criticalChain.unshift(cur);
    const r = out.get(cur);
    cur = r.start === r.auto ? r.after : null; // a step held on a pinned day later than it could start is not driven by what is before it
  }

  // Groups span their children (children may be groups too).
  const span = (s) => {
    if (out.has(s.id)) return out.get(s.id);
    let start = null; let end = null;
    for (const c of children.get(s.id)) {
      const r = span(c);
      start = start ? minISO(start, r.start) : r.start;
      end = end ? maxISO(end, r.end) : r.end;
    }
    const kids = children.get(s.id).map((c) => out.get(c.id)).filter((k) => k && k.slack != null);
    const slack = kids.length ? Math.min(...kids.map((k) => k.slack)) : null;
    const r = { start, end, conflict: false, isGroup: true, slack, critical: slack != null && slack <= 0 };
    out.set(s.id, r);
    return r;
  };
  for (const s of steps) span(s);

  let projectStart = null;
  for (const s of leaves) projectStart = projectStart ? minISO(projectStart, out.get(s.id).start) : out.get(s.id).start;
  const workDays = projectStart ? workDaysInclusive(projectStart, projectEnd, workWeek) : 0;

  let fit = null;
  if (isISO(targetEndDate) && projectEnd) {
    if (projectEnd > targetEndDate) fit = { fits: false, overByWorkDays: workDaysInclusive(targetEndDate, projectEnd, workWeek) - 1, slackWorkDays: 0 };
    else fit = { fits: true, overByWorkDays: 0, slackWorkDays: workDaysInclusive(projectEnd, targetEndDate, workWeek) - 1 };
  }
  return { steps: out, projectStart, projectEnd, workDays, scheduled: true, fit, criticalChain };
}

/** Work backwards: the start date that makes the unpinned steps finish on `targetEndDate`. null when there is nothing to place. */
function startFromEnd({ steps = [], deps = [], targetEndDate, workWeek = 'weekdays' } = {}) {
  if (!isISO(targetEndDate)) return null;
  const probe = schedule({ steps: steps.map((s) => ({ ...s, startDate: null })), deps, startDate: '2001-01-01', workWeek }); // a Monday
  if (!probe.scheduled || !probe.projectStart) return null;
  return subWorkDays(targetEndDate, probe.workDays - 1, workWeek);
}

/** Would adding "stepId waits on blockedByStepId" make a circle? True when stepId can already be reached from blockedByStepId's side. */
function wouldCycle(deps, stepId, blockedByStepId) {
  if (stepId === blockedByStepId) return true;
  const waitsOn = new Map();
  for (const d of deps) { if (!waitsOn.has(d.stepId)) waitsOn.set(d.stepId, []); waitsOn.get(d.stepId).push(d.blockedByStepId); }
  // a circle appears if blockedByStepId already (directly or not) waits on stepId
  const seen = new Set(); const stack = [blockedByStepId];
  while (stack.length) {
    const id = stack.pop();
    if (id === stepId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const n of waitsOn.get(id) || []) stack.push(n);
  }
  return false;
}

/**
 * When a plan runs past its end date: the pinned steps whose pin makes it finish later. Each is tried without its pin; a step is listed
 * when the plan would then end earlier, with the working days that saves. Most first. [] when the plan fits or nothing is pinned.
 */
function pinsCausingOverrun(input, result = schedule(input)) {
  if (!result.fit || result.fit.fits || !result.projectEnd) return [];
  const out = [];
  for (const s of input.steps) {
    if (!isISO(s.startDate) || result.steps.get(s.id)?.isGroup) continue;
    const without = schedule({ ...input, steps: input.steps.map((x) => (x.id === s.id ? { ...x, startDate: null } : x)) });
    if (without.projectEnd && without.projectEnd < result.projectEnd) {
      out.push({ stepId: s.id, savesWorkDays: workDaysInclusive(without.projectEnd, result.projectEnd, input.workWeek) - 1 });
    }
  }
  return out.sort((a, b) => b.savesWorkDays - a.savesWorkDays);
}

/**
 * Joining steps: the working days of the longest chain through `ids` (steps that wait on each other add up, steps side by side take the
 * longest), using only links between the chosen steps. `days` maps id -> length.
 */
function longestChain(ids, deps, days) {
  const set = new Set(ids);
  const inside = deps.filter((d) => set.has(d.stepId) && set.has(d.blockedByStepId));
  const memo = new Map();
  const upTo = (id, seen = new Set()) => {
    if (memo.has(id)) return memo.get(id);
    if (seen.has(id)) return 0; // a circle cannot happen in a plan; guard anyway
    seen.add(id);
    let best = 0;
    for (const d of inside) if (d.stepId === id) best = Math.max(best, upTo(d.blockedByStepId, seen));
    const v = best + (Number(days[id]) || 0);
    memo.set(id, v);
    return v;
  };
  return Math.max(0, ...ids.map((id) => upTo(id)));
}

/** Joining steps: a step NOT among `ids` that sits between two of them (it waits on one, directly or not, and another waits on it). null when none. */
function stepBetween(ids, deps) {
  const set = new Set(ids);
  const waitsOn = new Map(); const waitedBy = new Map();
  for (const d of deps) {
    if (!waitsOn.has(d.stepId)) waitsOn.set(d.stepId, []); waitsOn.get(d.stepId).push(d.blockedByStepId);
    if (!waitedBy.has(d.blockedByStepId)) waitedBy.set(d.blockedByStepId, []); waitedBy.get(d.blockedByStepId).push(d.stepId);
  }
  const reach = (start, next) => { const seen = new Set(); const stack = [...(next.get(start) || [])]; while (stack.length) { const x = stack.pop(); if (seen.has(x)) continue; seen.add(x); for (const y of next.get(x) || []) stack.push(y); } return seen; };
  const after = new Set(); const before = new Set();
  for (const id of ids) { for (const x of reach(id, waitedBy)) after.add(x); for (const x of reach(id, waitsOn)) before.add(x); }
  for (const x of after) if (!set.has(x) && before.has(x)) return x;
  return null;
}

module.exports = { longestChain, stepBetween, pinsCausingOverrun, startAfter, latestEndBefore, isISO, plusDays, nextWorkDay, prevWorkDay, addWorkDays, subWorkDays, workDaysInclusive, endOf, schedule, startFromEnd, wouldCycle, CycleError };

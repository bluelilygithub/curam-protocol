// Plans: the page's small rules, kept out of the components so they can be tested (node client/src/pages/plans/planLogic.test.mjs).
// Dates are 'YYYY-MM-DD' strings throughout; they are formatted by hand so the time zone can never move one by a day.

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2026-12-07' -> 'Mon 7 Dec'. Anything else -> ''. */
export function fmtDay(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAYS[dow]} ${d} ${MONTHS[m - 1]}`;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The one line under the plan's dates: does it fit, by how much, or what is still needed to say. */
export function fitMessage(plan, schedule) {
  if (!schedule) return { tone: 'warn', text: 'Some steps wait on each other in a circle, so nothing can be dated. Remove one of the links.' };
  if (!schedule.scheduled) {
    if (schedule.suggestedStart) return { tone: 'info', text: `Add a start date to see dates. To finish by ${fmtDay(plan.targetEndDate)}, start on ${fmtDay(schedule.suggestedStart)}.`, useStart: schedule.suggestedStart };
    return { tone: 'info', text: 'Add a start date to see when each step lands.' };
  }
  if (!schedule.projectEnd) return { tone: 'info', text: 'Add a step to see when the plan finishes.' }; // a start date but no steps yet
  const ends = fmtDay(schedule.projectEnd);
  const length = plural(schedule.workDays, 'working day', 'working days');
  if (!schedule.fit) return { tone: 'info', text: `Finishes ${ends}, ${length} from the first step.` };
  if (schedule.fit.fits) {
    const slack = schedule.fit.slackWorkDays;
    return { tone: 'ok', text: slack ? `Fits. Finishes ${ends}, ${plural(slack, 'working day', 'working days')} before ${fmtDay(plan.targetEndDate)}.` : `Fits exactly. Finishes ${ends}, the day it is due.` };
  }
  return { tone: 'warn', text: `Over by ${plural(schedule.fit.overByWorkDays, 'working day', 'working days')}. The steps finish ${ends}; the end date is ${fmtDay(plan.targetEndDate)}. Shorten a step, run two at once, or move the end date.` };
}

/** Steps in the order a table shows them: each group directly followed by its sub-steps. */
export function orderedRows(steps) {
  const byParent = new Map();
  const ids = new Set(steps.map((s) => s.id));
  for (const s of steps) {
    const key = s.parentStepId != null && ids.has(s.parentStepId) ? s.parentStepId : null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(s);
  }
  const rows = [];
  const walk = (pid, depth) => { for (const s of byParent.get(pid) || []) { rows.push({ step: s, depth, isGroup: byParent.has(s.id) }); walk(s.id, depth + 1); } };
  walk(null, 0);
  return rows;
}

/**
 * How many working days from a to b, both counted ('every day' counts them all). 0 when b is before a. Used when a bar's edge is dragged.
 * `daysOff` is the plan's named days off from the server ({ 'YYYY-MM-DD': 'Christmas Day' }): public holidays and shutdowns are not counted.
 */
export function workDaysInclusive(a, b, workWeek = 'weekdays', daysOff = {}) {
  const parse = (iso) => { const [y, m, d] = String(iso).split('-').map(Number); return Date.UTC(y, m - 1, d); };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(b))) return 0;
  let n = 0;
  for (let t = parse(a); t <= parse(b); t += 86400000) {
    const dow = new Date(t).getUTCDay();
    if ((workWeek === 'all' || (dow !== 0 && dow !== 6)) && !daysOff[new Date(t).toISOString().slice(0, 10)]) n++;
  }
  return n;
}

/**
 * What a bar dropped on the Timeline means for a step: a move pins the step's start to the day it was dropped on; dragging the right edge sets
 * its length to the working days from its start to where the edge was left (never less than one). null when nothing changed.
 */
export function dragToStepChange(step, change, mode, workWeek = 'weekdays', daysOff = {}) {
  if (!step || !change) return null;
  if (mode === 'move') return change.startDate && change.startDate !== step.startDate ? { startDate: change.startDate } : null;
  const days = Math.max(1, workDaysInclusive(change.startDate, change.endDate, workWeek, daysOff));
  return days !== step.durationDays ? { durationDays: days } : null;
}

/** What the Timeline (shared with Tasks) expects, one row per step. A group's dates come from its sub-steps, so it is locked (cannot be dragged). */
export function timelineTasks(steps, deps, schedule) {
  const placed = schedule?.steps || {};
  const parents = new Set(steps.filter((s) => s.parentStepId != null).map((s) => s.parentStepId));
  return steps.map((s) => ({
    locked: parents.has(s.id),
    id: s.id, title: s.estimate && !parents.has(s.id) && !s.isMilestone ? `${s.title} (est.)` : s.title, status: s.status,
    startDate: placed[s.id]?.start || null,
    dueDate: placed[s.id]?.end || null,
    isMilestone: !!s.isMilestone,
    parentTaskId: s.parentStepId ?? null,
    estimatedMinutes: null,
    blockerIds: deps.filter((d) => d.stepId === s.id).map((d) => d.blockedByStepId),
    critical: !!placed[s.id]?.critical,
  }));
}

/** The date range the Timeline draws: the work itself, widened to take in the end date if that is later (so "over" is visible). */
export function timelineRange(plan, schedule) {
  if (!schedule?.projectStart) return null;
  let end = schedule.projectEnd;
  if (plan.targetEndDate && plan.targetEndDate > end) end = plan.targetEndDate;
  return { startDate: schedule.projectStart, targetEndDate: end };
}

export function filterPlans(items, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  return items.filter((p) => { const hay = `${p.title} ${p.description || ''}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
}

export function progressText(p) {
  if (!p.stepCount) return 'No steps yet';
  return `${p.doneCount} of ${p.stepCount} done`;
}

/** The steps another step could wait on: not itself, not a group, not already chosen. */
export function waitOptions(step, steps, deps) {
  const groups = new Set(steps.filter((s) => s.parentStepId != null).map((s) => s.parentStepId));
  const chosen = new Set(deps.filter((d) => d.stepId === step.id).map((d) => d.blockedByStepId));
  return steps.filter((s) => s.id !== step.id && !groups.has(s.id) && !chosen.has(s.id));
}

/** What a new step (inside `parentStepId`, or at the top level) can wait on: any step that is not a group, and not the step it goes inside or any step above that. */
export function addWaitOptions(steps, parentStepId = null) {
  const groups = new Set(steps.filter((s) => s.parentStepId != null).map((s) => s.parentStepId));
  const parentOf = new Map(steps.map((s) => [s.id, s.parentStepId]));
  const above = new Set();
  for (let cur = parentStepId, hops = 0; cur != null && hops < 1000; cur = parentOf.get(cur), hops++) above.add(cur);
  return steps.filter((s) => !groups.has(s.id) && !above.has(s.id));
}

/** The step a new step waits on by default: the last one added at the same level (top level, or the same group). Nothing when there is none, or when that one is a group. */
export function defaultWaitOn(steps, parentStepId = null) {
  const same = steps.filter((s) => (s.parentStepId ?? null) === (parentStepId ?? null));
  const last = same[same.length - 1];
  if (!last || steps.some((s) => s.parentStepId === last.id)) return null;
  return last.id;
}

/** "+2" / "-1" / "" for a lag in working days, as shown beside a waits-on name. */
export function lagText(lag) {
  const n = Math.round(Number(lag) || 0);
  return n > 0 ? `+${n}` : n < 0 ? `${n}` : '';
}

/** The over-by line's list of the steps that drive the finish: up to `max` names joined by arrows, then "and N more". */
export function chainText(ids, nameOf, max = 5) {
  const names = (ids || []).map((id) => nameOf[id]).filter(Boolean);
  if (!names.length) return '';
  return names.length > max ? `${names.slice(0, max).join(' → ')} and ${names.length - max} more` : names.join(' → ');
}

/** A Christmas shutdown for the plan's dates: from 24 December, back at work on the first Monday on or after 7 January (the year the plan is in). */
export function christmasShutdown(anchorIso) {
  const y = Number(String(anchorIso || new Date().toISOString()).slice(0, 4));
  const jan = (d) => new Date(Date.UTC(y + 1, 0, d));
  let d = 7; while (jan(d).getUTCDay() !== 1) d++; // the Monday work starts again
  return { from: `${y}-12-24`, to: jan(d - 3).toISOString().slice(0, 10), label: 'Christmas shutdown' };
}

// ---- the Plans menu (ToolSidebar): lists of plans ----

/** The lists in the menu. `match` says which plans a list shows. A client's list is `client-<id>` (made from the plans themselves). */
export const PLAN_VIEWS = [
  { id: 'active', label: 'Active', icon: 'play', tip: 'Plans marked Active: the work under way.', match: (p) => p.status === 'active' },
  { id: 'over', label: 'Over its finish date', icon: 'alert-triangle', tip: 'Draft or active plans whose steps end after their Finish by date.', match: (p) => p.overBy > 0 && (p.status === 'active' || p.status === 'draft') },
  { id: 'draft', label: 'Draft', icon: 'edit', tip: 'Plans still being worked out.', match: (p) => p.status === 'draft' },
  { id: 'done', label: 'Done', icon: 'check-circle', tip: 'Plans marked Done.', match: (p) => p.status === 'done' },
  { id: 'archived', label: 'Archived', icon: 'archive', tip: 'Plans put away. They stay here until you delete them.', match: (p) => p.status === 'archived' },
  { id: 'all', label: 'All plans', icon: 'gantt-chart', tip: 'Every plan you have.', match: () => true },
];
export const LAST_VIEW_KEY = 'vault_plans_last_view';

/** The list for a menu id: one of PLAN_VIEWS, or a client's own list (`client-12`). null when the id is not a list. */
export function viewOf(id, items = []) {
  const v = PLAN_VIEWS.find((x) => x.id === id);
  if (v) return v;
  const m = /^client-(\d+)$/.exec(String(id || ''));
  if (!m) return null;
  const cid = Number(m[1]);
  const name = (items.find((p) => p.clientId === cid) || {}).clientName || 'One client';
  return { id, label: name, icon: 'briefcase', tip: `The plans filed under ${name}.`, match: (p) => p.clientId === cid };
}

/** One menu entry per client that has plans, by name. */
export function clientViews(items = []) {
  const seen = new Map();
  for (const p of items) if (p.clientId && !seen.has(p.clientId)) seen.set(p.clientId, p.clientName || 'Client');
  return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([cid, name]) => ({ id: `client-${cid}`, label: name, icon: 'briefcase', tip: `The plans filed under ${name}.` }));
}

// ---- a new plan: what it needs ----

/** What stops a new plan being made, as plain sentences ([] when it can be made). */
export function newPlanProblems({ title, startDate, targetEndDate, clientWork, clientId }) {
  const out = [];
  if (!String(title || '').trim()) out.push('Give the plan a name.');
  if (!startDate && !targetEndDate) out.push('Add a start date or a finish date (Use today sets either to today).');
  if (clientWork && !clientId) out.push('Choose the client, or switch off This is client work.');
  return out;
}

/** Things worth a look on an opened plan (never blockers): [{ id, text }]. */
export function planChecks(plan, steps = [], deps = []) {
  const out = [];
  const groups = new Set(steps.filter((s) => s.parentStepId != null).map((s) => s.parentStepId));
  const leaves = steps.filter((s) => !groups.has(s.id));
  if (!steps.length) out.push({ id: 'no-steps', text: 'No steps yet. Use Add step.' });
  if (!plan.startDate && !plan.targetEndDate && !steps.some((s) => s.startDate)) out.push({ id: 'no-dates', text: 'No start or finish date, so nothing can be dated. Set one in Plan settings.' });
  if (!plan.targetEndDate) out.push({ id: 'no-finish', text: 'No Finish by date, so there is no check on whether it finishes in time.' });
  if (leaves.length >= 3) {
    const linked = new Set(deps.flatMap((d) => [d.stepId, d.blockedByStepId]));
    const loose = leaves.filter((s) => !linked.has(s.id));
    if (loose.length) out.push({ id: 'loose', text: `${loose.length === 1 ? 'One step waits' : `${loose.length} steps wait`} on nothing and nothing waits on ${loose.length === 1 ? 'it' : 'them'}: ${loose.slice(0, 4).map((s) => s.title).join(', ')}${loose.length > 4 ? ' and more' : ''}. Check whether ${loose.length === 1 ? 'it' : 'they'} should be linked.`, stepIds: loose.map((s) => s.id) });
  }
  return out;
}

// ---- split and join on the page (the server applies the same rules; these give the dialog its numbers) ----

/** How a split divides a length by default: the first part takes the larger half; a one-day step becomes one and one. */
export function splitDefault(days) {
  const d = Math.max(1, Math.round(Number(days) || 1));
  const first = Math.max(1, Math.ceil(d / 2));
  return { first, second: Math.max(1, d - first) };
}

/** The length a join gives: the longest chain through the chosen steps (a chain adds up, side by side takes the longest). */
export function joinLength(ids, deps, days) {
  const set = new Set(ids);
  const inside = deps.filter((d) => set.has(d.stepId) && set.has(d.blockedByStepId));
  const memo = new Map();
  const upTo = (id, depth = 0) => {
    if (memo.has(id)) return memo.get(id);
    if (depth > 500) return 0;
    let best = 0;
    for (const d of inside) if (d.stepId === id) best = Math.max(best, upTo(d.blockedByStepId, depth + 1));
    const v = best + (Number(days[id]) || 0);
    memo.set(id, v);
    return v;
  };
  return Math.max(0, ...ids.map((id) => upTo(id)));
}

/** Why the chosen steps cannot be joined, or '' when they can. `tasks` maps step id -> its task (only live ones). */
export function joinProblem(ids, steps, deps, tasks = {}) {
  if (ids.length < 2) return 'Choose two or more steps to join.';
  const chosen = steps.filter((s) => ids.includes(s.id));
  const groups = new Set(steps.filter((s) => s.parentStepId != null).map((s) => s.parentStepId));
  if (chosen.some((s) => groups.has(s.id))) return 'A group cannot be joined: join the steps inside it instead.';
  if (new Set(chosen.map((s) => s.parentStepId ?? null)).size > 1) return 'Only steps in the same group (or all at the top level) can be joined.';
  const ms = chosen.filter((s) => s.isMilestone).length;
  if (ms && ms !== chosen.length) return 'A milestone is a point in time, so it cannot be joined with a step that takes days.';
  if (chosen.filter((s) => tasks[s.id]).length > 1) return 'Two of these are already tasks in Tasks, so joining them would leave a task without a step.';
  // a step outside the choice that waits on one of them and is waited on by another
  const set = new Set(ids);
  const next = (map, a, b) => { (map.get(a) || map.set(a, []).get(a)).push(b); };
  const up = new Map(); const down = new Map();
  for (const d of deps) { next(up, d.stepId, d.blockedByStepId); next(down, d.blockedByStepId, d.stepId); }
  const reach = (start, map) => { const seen = new Set(); const stack = [...(map.get(start) || [])]; while (stack.length) { const x = stack.pop(); if (!seen.has(x)) { seen.add(x); stack.push(...(map.get(x) || [])); } } return seen; };
  const after = new Set(); const before = new Set();
  for (const id of ids) { reach(id, down).forEach((x) => after.add(x)); reach(id, up).forEach((x) => before.add(x)); }
  const between = [...after].find((x) => !set.has(x) && before.has(x));
  if (between != null) return `"${(steps.find((s) => s.id === between) || {}).title || 'Another step'}" sits between them. Join it too, or remove that link.`;
  return '';
}

// ---- templates and reordering ----

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A shutdown in words: "Christmas shutdown, Thu 24 Dec to Fri 8 Jan", or for a yearly one (templates) "Christmas shutdown, 24 Dec to 5 Jan every year". */
export function shutdownText(x) {
  if (!x) return '';
  if (x.yearly) {
    const md = (v) => `${Number(v.slice(3))} ${MON[Number(v.slice(0, 2)) - 1]}`;
    return `${x.label || 'Shutdown'}, ${md(x.from)} to ${md(x.to)} every year`;
  }
  return `${x.label || 'Shutdown'}, ${fmtDay(x.from)} to ${fmtDay(x.to)}`;
}

/** The steps at the same level as `step` (the top level, or the same group), in the order the table shows them. */
export function siblingsOf(step, steps) {
  const pid = step.parentStepId ?? null;
  return steps.filter((x) => (x.parentStepId ?? null) === pid).sort((a, b) => a.position - b.position || a.id - b.id);
}

/** Where Move up (-1) or Move down (+1) sends a step among its level: the new index, or null at the end it cannot pass. */
export function moveIndex(step, steps, dir) {
  const sib = siblingsOf(step, steps);
  const at = sib.findIndex((x) => x.id === step.id);
  const to = at + dir;
  return to < 0 || to >= sib.length ? null : to;
}

/** The groups a step can be moved into: existing groups and steps with no links (they become a group), never the step itself or what is inside it. */
export function groupChoices(step, steps, deps) {
  const below = new Set([step.id]);
  for (let grew = true; grew;) { grew = false; for (const x of steps) if (x.parentStepId != null && below.has(x.parentStepId) && !below.has(x.id)) { below.add(x.id); grew = true; } }
  const isGroup = new Set(steps.filter((x) => x.parentStepId != null).map((x) => x.parentStepId));
  const linked = new Set(deps.flatMap((d) => [d.stepId, d.blockedByStepId]));
  return steps.filter((x) => !below.has(x.id) && !x.isMilestone && (isGroup.has(x.id) || !linked.has(x.id))).map((x) => ({ id: x.id, title: x.title, isGroup: isGroup.has(x.id) }));
}

// ---- Draft with AI: the review screen (the server checks the result again on Create plan) ----

/** Steps of a draft that are groups (other steps name them as their group). */
export const draftGroups = (steps) => new Set(steps.filter((x) => x.parentRef != null).map((x) => x.parentRef));

/** Untick (or tick) a step: a group takes its sub-steps with it; ticking a sub-step ticks the groups above it. Returns new steps. */
export function setTicked(steps, ref, ticked) {
  const out = steps.map((x) => ({ ...x }));
  const by = new Map(out.map((x) => [x.ref, x]));
  const down = (r) => { const x = by.get(r); if (!x) return; x.ticked = ticked; out.filter((k) => k.parentRef === r).forEach((k) => down(k.ref)); };
  down(ref);
  if (ticked) for (let p = by.get(ref)?.parentRef; p != null; p = by.get(p)?.parentRef) if (by.get(p)) by.get(p).ticked = true;
  return out;
}

/**
 * The links the kept steps end up with. A step that waited on an unticked step now waits on what that step waited on (and so on back
 * to a ticked step), with the lags added up, since waits such as council approval or curing still happen. `lagEdits` ({ "a>b": n }) are
 * the person's changes to a combined lag. Returns { deps, notes: [{ stepRef, text, key, lag }] }.
 */
export function relinkUnticked(steps, deps, lagEdits = {}, nameOf = {}) {
  const ticked = new Set(steps.filter((x) => x.ticked !== false).map((x) => x.ref));
  const waits = new Map();
  for (const d of deps) { if (!waits.has(d.stepRef)) waits.set(d.stepRef, []); waits.get(d.stepRef).push(d); }
  const best = new Map(); const notes = [];
  const add = (a, b, lag, via) => {
    const key = `${a}>${b}`;
    const l = Math.max(-120, Math.min(120, lag));
    const cur = best.get(key);
    if (!cur || l > cur.lag) best.set(key, { stepRef: a, blockedByRef: b, lag: l, via: [...(cur ? cur.via : []), ...via] });
  };
  for (const a of ticked) {
    for (const d of waits.get(a) || []) {
      if (ticked.has(d.blockedByRef)) { add(a, d.blockedByRef, Number(d.lagDays) || 0, []); continue; }
      // walk back through unticked steps, adding their lags
      const stack = [{ ref: d.blockedByRef, lag: Number(d.lagDays) || 0, via: [d.blockedByRef], seen: new Set([a]) }];
      let reached = false;
      while (stack.length) {
        const cur = stack.pop();
        if (cur.seen.has(cur.ref)) continue;
        const seen = new Set(cur.seen); seen.add(cur.ref);
        for (const e of waits.get(cur.ref) || []) {
          const lag = cur.lag + (Number(e.lagDays) || 0);
          if (ticked.has(e.blockedByRef)) { add(a, e.blockedByRef, lag, cur.via); reached = true; } else stack.push({ ref: e.blockedByRef, lag, via: [...cur.via, e.blockedByRef], seen });
        }
      }
      if (!reached) notes.push({ stepRef: a, text: `${nameOf[a] || a} now starts with the plan (${(nameOf[d.blockedByRef] || d.blockedByRef)} was left out).`, key: null, lag: null });
    }
  }
  const out = [];
  for (const [key, v] of best) {
    const lag = key in lagEdits ? Math.max(-120, Math.min(120, Math.round(Number(lagEdits[key]) || 0))) : v.lag;
    out.push({ stepRef: v.stepRef, blockedByRef: v.blockedByRef, lagDays: lag });
    if (v.via.length) notes.push({ stepRef: v.stepRef, key, lag, text: `${nameOf[v.stepRef] || v.stepRef} now waits on ${nameOf[v.blockedByRef] || v.blockedByRef}${lag ? ` ${lag > 0 ? '+' : ''}${lag}` : ''} (${[...new Set(v.via)].map((r) => nameOf[r] || r).join(', ')} left out${v.lag ? '; the waits are added up' : ''}).` });
  }
  return { deps: out, notes };
}

/** Split a drafted step in two (part 2 straight after, taking the links out and waiting on part 1). Returns { steps, deps }. */
export function splitDraftStep(steps, deps, ref, firstDays, secondDays) {
  const i = steps.findIndex((x) => x.ref === ref);
  if (i < 0) return { steps, deps };
  const s = steps[i];
  let r2 = `${ref}-2`; while (steps.some((x) => x.ref === r2)) r2 += 'b';
  const total = Math.max(1, (Number(firstDays) || 1) + (Number(secondDays) || 1));
  const part = (v, d) => (v == null ? null : Math.max(1, Math.round(v * (d / total))));
  const one = { ...s, days: Number(firstDays) || 1, low: part(s.low, firstDays), high: part(s.high, firstDays) };
  const two = { ...s, ref: r2, title: `${s.title} (part 2)`, involves: '', days: Number(secondDays) || 1, low: part(s.low, secondDays), high: part(s.high, secondDays) };
  const nextSteps = [...steps.slice(0, i), one, two, ...steps.slice(i + 1)];
  const nextDeps = deps.map((d) => (d.blockedByRef === ref ? { ...d, blockedByRef: r2 } : d));
  nextDeps.push({ stepRef: r2, blockedByRef: ref, lagDays: 0 });
  return { steps: nextSteps, deps: nextDeps };
}

/** Join drafted steps (same group, no step between): the first keeps its place; days follow joinLength; outside links kept. Returns { steps, deps } or { error }. */
export function joinDraftSteps(steps, deps, refs) {
  const ids = new Map(steps.map((x, i) => [x.ref, i + 1]));
  const asSteps = steps.map((x) => ({ id: ids.get(x.ref), title: x.title, parentStepId: x.parentRef != null ? ids.get(x.parentRef) : null, isMilestone: !!x.isMilestone }));
  const asDeps = deps.map((d) => ({ stepId: ids.get(d.stepRef), blockedByStepId: ids.get(d.blockedByRef) }));
  const chosen = refs.map((r) => ids.get(r));
  const problem = joinProblem(chosen, asSteps, asDeps);
  if (problem) return { error: problem };
  const set = new Set(refs);
  const keep = steps.find((x) => set.has(x.ref));
  const members = steps.filter((x) => set.has(x.ref));
  const days = keep.isMilestone ? 0 : Math.max(1, joinLength(chosen, asDeps, Object.fromEntries(members.map((x) => [ids.get(x.ref), x.days || 0]))));
  const sum = (k) => (members.every((x) => x[k] != null) ? Math.max(1, Math.round(members.reduce((a, x) => a + x[k], 0) * (days / Math.max(1, members.reduce((a, x) => a + (x.days || 0), 0))))) : null);
  const merged = { ...keep, days, low: keep.isMilestone ? null : sum('low'), high: keep.isMilestone ? null : sum('high'), involves: members.map((x) => (x.involves ? `${x.title}: ${x.involves}` : x.title)).join('\n'), confidence: members.some((x) => x.confidence === 'low') ? 'low' : keep.confidence };
  const nextSteps = steps.filter((x) => !set.has(x.ref) || x.ref === keep.ref).map((x) => (x.ref === keep.ref ? merged : x));
  const best = new Map();
  for (const d of deps) {
    const a = set.has(d.stepRef) ? keep.ref : d.stepRef; const b = set.has(d.blockedByRef) ? keep.ref : d.blockedByRef;
    if (a === b) continue;
    const key = `${a}>${b}`; const lag = Number(d.lagDays) || 0;
    if (!best.has(key) || lag > best.get(key).lagDays) best.set(key, { ...d, stepRef: a, blockedByRef: b, lagDays: lag });
  }
  return { steps: nextSteps, deps: [...best.values()] };
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../utils/apiClient';
import { useIcon } from '../../providers/IconProvider';
import useToastStore from '../../store/toastStore';
import Tooltip from '../../components/Tooltip';
import Skeleton from '../../components/Skeleton';
import { VoiceInput } from '../../components/voiceInput/VoiceInput';
import Dialog from '../../components/Dialog';
import TaskTimeline from '../../components/tasks/TaskTimeline';
import PlanClientPicker from './PlanClientPicker';
import { fmtDay, fitMessage, orderedRows, timelineTasks, timelineRange, waitOptions, dragToStepChange, workDaysInclusive, addWaitOptions, defaultWaitOn, lagText, chainText, christmasShutdown, planChecks, splitDefault, joinLength, joinProblem, shutdownText, siblingsOf, moveIndex, groupChoices } from './planLogic.mjs';

const BTN = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs border transition-opacity duration-200 hover:opacity-60 disabled:opacity-40';
const BTN_STYLE = { borderColor: 'var(--color-border)', color: 'var(--color-text)', background: 'var(--color-surface)' };
const FIELD = 'px-2 py-1.5 rounded-lg border text-sm';
const FIELD_STYLE = { borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' };
const LABEL_STYLE = { color: 'var(--color-muted)' };
const TONE = { ok: '#22c55e', warn: '#f59e0b', info: 'var(--color-muted)' };
const STATUS_LABEL = { todo: 'To do', 'in-progress': 'In progress', done: 'Done' };
const GRID = 'grid items-center gap-4 grid-cols-[minmax(220px,3fr)_130px_160px_150px_150px]';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const STATUS_PILL = { draft: { bg: 'var(--color-border)', color: 'var(--color-muted)', label: 'Draft' }, active: { bg: '#d1fae5', color: '#065f46', label: 'Active' }, done: { bg: '#dbeafe', color: '#1e40af', label: 'Done' }, archived: { bg: 'var(--color-border)', color: 'var(--color-muted)', label: 'Archived' } };
// bar colours by status, drawn from the theme so the timeline matches the page: outline, half, solid
const BAR_STYLE = {
  todo: { bg: 'color-mix(in srgb, var(--color-primary) 14%, transparent)', border: 'color-mix(in srgb, var(--color-primary) 60%, transparent)' },
  'in-progress': { bg: 'color-mix(in srgb, var(--color-primary) 50%, transparent)', border: 'color-mix(in srgb, var(--color-primary) 85%, transparent)' },
  done: { bg: 'var(--color-primary)', border: 'var(--color-primary)' },
};
const HOLIDAY_LABEL = { none: 'No public holidays', qld: 'Queensland holidays', 'qld-ekka': 'Queensland holidays and Ekka' };
const CRIT = 'var(--chart-loss, #ef4444)';
/** "3 days slack" / "Critical" / "2 days late" for a step's slack in working days. */
const slackText = (n) => (n == null ? '' : n < 0 ? `Critical, ${-n} ${n === -1 ? 'day' : 'days'} late` : n === 0 ? 'Critical' : `${n} ${n === 1 ? 'day' : 'days'} slack`);
const ZOOM_PPD = { week: 80, month: 28, quarter: 10 };
/** '2026-11-02' -> '02/11/2026'. */
const fmtNumeric = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? iso.split('-').reverse().join('/') : '');
/** '2026-11-01','2026-11-30' -> '1 Nov – 30 Nov 2026'. */
const rangeText = (a, b) => { if (!a || !b) return ''; const [ya, ma, da] = a.split('-').map(Number); const [yb, mb, db] = b.split('-').map(Number); return `${da} ${MONTHS[ma - 1]}${ya !== yb ? ` ${ya}` : ''} – ${db} ${MONTHS[mb - 1]} ${yb}`; };

/** A name that saves when you leave the box, not on every key. */
function NameBox({ value, onSave, label, disabled }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  return (
    <VoiceInput value={text} onChange={setText} label={label} disabled={disabled}
      onBlur={() => { const t = text.trim(); if (t && t !== value) onSave(t); else setText(value); }} />
  );
}

/** Add a step (or a sub-step when parentStepId is given), with what it involves and the step it waits on. */
function AddStep({ onAdd, busy, steps, parentStepId = null, onCancel, closeAfter = true, cancelLabel = 'Cancel' }) {
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [days, setDays] = useState('1');
  const [milestone, setMilestone] = useState(false);
  const options = useMemo(() => addWaitOptions(steps, parentStepId), [steps, parentStepId]);
  const fallback = useMemo(() => defaultWaitOn(steps, parentStepId), [steps, parentStepId]);
  const [waitOn, setWaitOn] = useState(fallback == null ? '' : String(fallback));
  const [lag, setLag] = useState('0');
  // after each add the default moves on to the step just added (the box stays open to add several)
  useEffect(() => { setWaitOn(fallback == null ? '' : String(fallback)); }, [fallback]);
  const submit = async () => {
    if (!title.trim() || busy) return;
    const ok = await onAdd({ title: title.trim(), notes: notes.trim(), durationDays: milestone ? 0 : Number(days) || 1, isMilestone: milestone, parentStepId, ...(waitOn ? { waitsOn: [{ stepId: Number(waitOn), lagDays: Number(lag) || 0 }] } : {}) });
    if (ok) { setTitle(''); setNotes(''); setDays('1'); setMilestone(false); setLag('0'); if (closeAfter) onCancel?.(); }
  };
  return (
    <div className="space-y-3">
      <Tooltip text={parentStepId ? 'The name of the sub-step. It is added inside this step, which then spans its sub-steps. The microphone lets you say it.' : 'The name of the next step. The microphone lets you say it.'}>
        <div className="w-full">
          <VoiceInput value={title} onChange={setTitle} placeholder={parentStepId ? 'Sub-step name' : 'Step name'} label="New step name" disabled={busy}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }} />
        </div>
      </Tooltip>
      <Tooltip text="What the step involves, in your own words: the work, who does it, what it needs. Optional. It is copied into the task if you send the step to Tasks. The microphone lets you dictate it.">
        <div className="w-full">
          <VoiceInput type="textarea" rows={2} append value={notes} onChange={setNotes} placeholder="What it involves (optional)" label="What the new step involves" disabled={busy} />
        </div>
      </Tooltip>
      <div className="flex flex-wrap items-center gap-2">
        <Tooltip text="How many working days it takes. A milestone takes none.">
          <input type="number" min="1" max="3650" value={milestone ? '' : days} onChange={(e) => setDays(e.target.value)} disabled={milestone || busy}
            aria-label="Days for the new step" className={`${FIELD} w-20`} style={FIELD_STYLE} placeholder={milestone ? '—' : 'days'} />
        </Tooltip>
        <Tooltip text="A milestone is a point in time with no length, such as a sign-off. It shows as a diamond.">
          <label className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--color-text)' }}>
            <input type="checkbox" checked={milestone} onChange={(e) => setMilestone(e.target.checked)} disabled={busy} /> Milestone
          </label>
        </Tooltip>
        {options.length > 0 && (
          <>
            <Tooltip text="The step that must finish before this one starts. It starts as the step added just before at the same level; choose another, or Nothing. More can be added later in Edit step.">
              <label className="inline-flex items-center gap-1.5 text-xs min-w-0" style={{ color: 'var(--color-text)' }}>
                Waits on
                <select value={waitOn} onChange={(e) => setWaitOn(e.target.value)} disabled={busy} aria-label="Step the new step waits on" className={`${FIELD} max-w-[220px]`} style={FIELD_STYLE}>
                  <option value="">Nothing</option>
                  {options.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                </select>
              </label>
            </Tooltip>
            {waitOn && (
              <Tooltip text="Extra working days to wait after that step ends, such as drying or approval time. A negative number starts it that many working days before the step ends (a lead).">
                <label className="inline-flex items-center gap-1 text-xs" style={{ color: 'var(--color-text)' }}>
                  plus
                  <input type="number" min="-120" max="120" value={lag} onChange={(e) => setLag(e.target.value)} disabled={busy} aria-label="Lag in working days" className={`${FIELD} w-16`} style={FIELD_STYLE} />
                  days
                </label>
              </Tooltip>
            )}
            <Tooltip text="Wait on nothing: the step starts at the start of the plan.">
              <button type="button" onClick={() => setWaitOn('')} disabled={busy || !waitOn} className={BTN} style={BTN_STYLE}>Nothing</button>
            </Tooltip>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Tooltip text="Add it to the plan.">
          <button type="button" onClick={submit} disabled={busy || !title.trim()} className={BTN} style={BTN_STYLE}>Add</button>
        </Tooltip>
        {onCancel && <Tooltip text="Close this without adding another."><button type="button" onClick={onCancel} className={BTN} style={BTN_STYLE}>{cancelLabel}</button></Tooltip>}
      </div>
    </div>
  );
}

/** The plan's brief, editable (it saves when you click away). Later AI actions read it again. */
function BriefBox({ plan, busy, onSave }) {
  const [text, setText] = useState(plan.brief || '');
  useEffect(() => { setText(plan.brief || ''); }, [plan.brief]);
  return (
    <Tooltip text="The outline this plan was drafted from. Keep it up to date: later AI actions, such as adding steps, read it again. It saves when you click away.">
      <div className="w-full"><VoiceInput type="textarea" rows={4} append value={text} onChange={setText} label="Project brief" disabled={busy}
        onBlur={() => { if (text.trim() !== (plan.brief || '')) onSave(text.trim()); }} /></div>
    </Tooltip>
  );
}

/** Save as template: a name, and whether to keep what each step involves (off for a client plan, whose descriptions often name the client). */
function SaveTemplateDialog({ plan, busy, onClose, onSave }) {
  const getIcon = useIcon();
  const [title, setTitle] = useState(`${plan.title} template`);
  const [keepNotes, setKeepNotes] = useState(!plan.clientId);
  return (
    <Dialog title="Save as template" size="xl" onClose={onClose}
      footer={<div className="flex items-center gap-2">
        <Tooltip text="Close without saving."><button type="button" onClick={onClose} className={BTN} style={BTN_STYLE}>Cancel</button></Tooltip>
        <Tooltip text="Save the template. This plan is not changed."><button type="button" onClick={() => onSave({ title: title.trim(), keepNotes })} disabled={busy || !title.trim()}
          className={BTN} style={{ ...BTN_STYLE, background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', borderColor: 'var(--color-primary)' }}>{getIcon('copy', { size: 13 })} Save template</button></Tooltip>
      </div>}>
      <div className="space-y-4">
        <p className="text-sm" style={LABEL_STYLE}>Kept: the steps and their order, groups, milestones, lengths, links with their lags, the working week, public holidays and shutdowns (as the same days every year). Pinned steps keep their working day from the start. Left out: the client, the dates, each step's status, and anything sent to Tasks.</p>
        <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>Template name</span>
          <Tooltip text="What the template is for. The microphone lets you say it."><div className="w-full"><VoiceInput value={title} onChange={setTitle} label="Template name" /></div></Tooltip></label>
        <Tooltip text={plan.clientId ? 'Off for a client plan, because what a step involves often names the client or their details. Tick it if the descriptions are general.' : 'Keep each step\'s description in the template.'}>
          <label className="inline-flex items-center gap-2 text-sm" style={{ color: 'var(--color-text)' }}>
            <input type="checkbox" checked={keepNotes} onChange={(e) => setKeepNotes(e.target.checked)} /> Keep what each step involves
          </label>
        </Tooltip>
      </div>
    </Dialog>
  );
}

/** Split a step in two: the names, how the days are shared, what part 2 involves, and what happens to a pin or a task. */
function SplitDialog({ step, inTasks, busy, onClose, onSplit }) {
  const getIcon = useIcon();
  const d = splitDefault(step.durationDays);
  const [firstTitle, setFirstTitle] = useState(step.title);
  const [secondTitle, setSecondTitle] = useState(`${step.title} (part 2)`);
  const [secondNotes, setSecondNotes] = useState('');
  const [first, setFirst] = useState(String(d.first));
  const [second, setSecond] = useState(String(d.second));
  const [pin, setPin] = useState('keep');
  const total = (Number(first) || 0) + (Number(second) || 0);
  const ok = Number(first) >= 1 && Number(second) >= 1 && firstTitle.trim() && secondTitle.trim();
  return (
    <Dialog title={`Split "${step.title}"`} size="xl" onClose={onClose}
      footer={<div className="flex items-center gap-2">
        <Tooltip text="Close without changing anything."><button type="button" onClick={onClose} className={BTN} style={BTN_STYLE}>Cancel</button></Tooltip>
        <Tooltip text="Split it. A message offers Undo for 10 seconds."><button type="button" onClick={() => onSplit({ firstTitle: firstTitle.trim(), secondTitle: secondTitle.trim(), secondNotes: secondNotes.trim(), firstDays: Number(first), secondDays: Number(second), ...(step.startDate ? { pin } : {}) })}
          disabled={busy || !ok} className={BTN} style={{ ...BTN_STYLE, background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', borderColor: 'var(--color-primary)' }}>{getIcon('scissors', { size: 13 })} Split</button></Tooltip>
      </div>}>
      <div className="space-y-4">
        <p className="text-sm" style={LABEL_STYLE}>Part 1 keeps the step and what it waits on. Part 2 comes straight after, takes over what waits on this step, and waits on part 1.</p>
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_110px] gap-3 items-end">
          <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>Part 1 name</span>
            <Tooltip text="The first part keeps this step. The microphone lets you say the name."><div className="w-full"><VoiceInput value={firstTitle} onChange={setFirstTitle} label="Part 1 name" /></div></Tooltip></label>
          <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>Days</span>
            <Tooltip text="Working days for part 1."><input type="number" min="1" max="3650" value={first} onChange={(e) => setFirst(e.target.value)} aria-label="Days for part 1" className={`${FIELD} w-full`} style={FIELD_STYLE} /></Tooltip></label>
          <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>Part 2 name</span>
            <Tooltip text="The new second part. The microphone lets you say the name."><div className="w-full"><VoiceInput value={secondTitle} onChange={setSecondTitle} label="Part 2 name" /></div></Tooltip></label>
          <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>Days</span>
            <Tooltip text="Working days for part 2."><input type="number" min="1" max="3650" value={second} onChange={(e) => setSecond(e.target.value)} aria-label="Days for part 2" className={`${FIELD} w-full`} style={FIELD_STYLE} /></Tooltip></label>
        </div>
        <p className="text-xs" style={{ color: total > step.durationDays ? '#b45309' : 'var(--color-muted)' }}>
          {total} working {total === 1 ? 'day' : 'days'} in all{total !== step.durationDays ? ` (it was ${step.durationDays}; the plan's dates move to match)` : ', the same as now'}.
        </p>
        <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>What part 2 involves (optional)</span>
          <Tooltip text="Part 1 keeps the step's description; say here what the second part involves. The microphone lets you dictate it."><div className="w-full"><VoiceInput type="textarea" rows={2} append value={secondNotes} onChange={setSecondNotes} label="What part 2 involves" /></div></Tooltip></label>
        {step.startDate && (
          <fieldset className="space-y-1.5 text-sm" style={{ color: 'var(--color-text)' }}>
            <legend className="text-xs mb-1" style={LABEL_STYLE}>This step is pinned to {fmtDay(step.startDate)}</legend>
            <Tooltip text="Part 1 stays on the pinned day; part 2 follows it."><label className="flex items-center gap-2"><input type="radio" checked={pin === 'keep'} onChange={() => setPin('keep')} /> Keep the pin on part 1</label></Tooltip>
            <Tooltip text="Part 1 starts as soon as what it waits on is done."><label className="flex items-center gap-2"><input type="radio" checked={pin === 'unpin'} onChange={() => setPin('unpin')} /> Unpin it</label></Tooltip>
          </fieldset>
        )}
        {inTasks && <p className="text-xs rounded-lg px-3 py-2" style={{ background: 'var(--color-surface)', color: 'var(--color-text)' }}>This step is a task in Tasks. The task stays linked to part 1 and keeps its due date; you can send part 2 to Tasks on its own.</p>}
      </div>
    </Dialog>
  );
}

/** Join the chosen steps: the name, the length (worked out, changeable), the combined description, and what happens to a pin or a task. */
function JoinDialog({ steps, deps, tasks, busy, onClose, onJoin }) {
  const getIcon = useIcon();
  const ids = steps.map((x) => x.id);
  const milestones = steps.every((x) => x.isMilestone);
  const auto = milestones ? 0 : Math.max(1, joinLength(ids, deps, Object.fromEntries(steps.map((x) => [x.id, x.durationDays]))));
  const kept = steps.find((x) => tasks[x.id]) || steps[0];
  const [title, setTitle] = useState(kept.title);
  const [days, setDays] = useState(String(auto));
  const [pin, setPin] = useState('keep');
  const pinned = steps.filter((x) => x.startDate);
  const set = new Set(ids);
  const inside = deps.filter((d) => set.has(d.stepId) && set.has(d.blockedByStepId)).length;
  const outside = deps.filter((d) => set.has(d.stepId) !== set.has(d.blockedByStepId)).length;
  const how = inside === 0 ? 'They run side by side, so the longest is kept.' : inside >= steps.length - 1 ? 'They run one after another, so their days add up.' : 'The longest chain through them is kept.';
  return (
    <Dialog title={`Join ${steps.length} steps`} size="xl" onClose={onClose}
      footer={<div className="flex items-center gap-2">
        <Tooltip text="Close without changing anything."><button type="button" onClick={onClose} className={BTN} style={BTN_STYLE}>Cancel</button></Tooltip>
        <Tooltip text="Join them. A message offers Undo for 10 seconds."><button type="button" onClick={() => onJoin({ title: title.trim(), ...(milestones ? {} : { durationDays: Number(days) }), ...(pinned.length ? { pin } : {}) })}
          disabled={busy || !title.trim() || (!milestones && !(Number(days) >= 1))} className={BTN} style={{ ...BTN_STYLE, background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', borderColor: 'var(--color-primary)' }}>{getIcon('combine', { size: 13 })} Join</button></Tooltip>
      </div>}>
      <div className="space-y-4">
        <p className="text-sm" style={{ color: 'var(--color-text)' }}>{steps.map((x) => x.title).join(', ')}</p>
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_110px] gap-3 items-end">
          <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>Name</span>
            <Tooltip text="The joined step's name. The microphone lets you say it."><div className="w-full"><VoiceInput value={title} onChange={setTitle} label="Joined step name" /></div></Tooltip></label>
          {!milestones && (
            <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>Days</span>
              <Tooltip text={`${how} Change it if the joined work takes a different time.`}><input type="number" min="1" max="3650" value={days} onChange={(e) => setDays(e.target.value)} aria-label="Days for the joined step" className={`${FIELD} w-full`} style={FIELD_STYLE} /></Tooltip></label>
          )}
        </div>
        {!milestones && <p className="text-xs" style={LABEL_STYLE}>{how} {inside ? `${inside} link${inside === 1 ? '' : 's'} between them will go; ` : ''}{outside} link{outside === 1 ? '' : 's'} to other steps {outside === 1 ? 'is' : 'are'} kept.</p>}
        <div className="space-y-1"><span className="text-xs block" style={LABEL_STYLE}>What it involves (combined)</span>
          <p className="text-sm whitespace-pre-wrap rounded-lg px-3 py-2" style={{ background: 'var(--color-surface)', color: 'var(--color-text)' }}>{steps.map((x) => (x.notes ? `${x.title}: ${x.notes}` : x.title)).join('\n\n')}</p></div>
        {pinned.length > 0 && (
          <fieldset className="space-y-1.5 text-sm" style={{ color: 'var(--color-text)' }}>
            <legend className="text-xs mb-1" style={LABEL_STYLE}>{pinned.length === 1 ? `"${pinned[0].title}" is pinned to ${fmtDay(pinned[0].startDate)}` : `${pinned.length} of them are pinned`}</legend>
            <Tooltip text="The joined step is held on the earliest pinned day."><label className="flex items-center gap-2"><input type="radio" checked={pin === 'keep'} onChange={() => setPin('keep')} /> Keep the earliest pin ({fmtDay(pinned.map((x) => x.startDate).sort()[0])})</label></Tooltip>
            <Tooltip text="The joined step starts as soon as what it waits on is done."><label className="flex items-center gap-2"><input type="radio" checked={pin === 'unpin'} onChange={() => setPin('unpin')} /> Unpin it</label></Tooltip>
          </fieldset>
        )}
        {tasks[kept.id] && <p className="text-xs rounded-lg px-3 py-2" style={{ background: 'var(--color-surface)', color: 'var(--color-text)' }}>"{kept.title}" is a task in Tasks, so it is the step kept, and its task stays linked to the joined step.</p>}
      </div>
    </Dialog>
  );
}

/** A plan's shutdown periods in Plan settings: each with a remove button, a row to add one, and a one-click Christmas shutdown. */
function ShutdownList({ shutdowns, anchor, busy, onSave }) {
  const getIcon = useIcon();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [label, setLabel] = useState('');
  const xmas = christmasShutdown(anchor);
  const hasXmas = shutdowns.some((s) => (s.yearly ? s.from === xmas.from.slice(5) && s.to === xmas.to.slice(5) : s.from === xmas.from && s.to === xmas.to));
  const add = (item) => onSave([...shutdowns, item]);
  return (
    <div className="space-y-2">
      <span className="text-xs block" style={LABEL_STYLE}>Shutdown periods</span>
      {shutdowns.length === 0 && <p className="text-sm" style={LABEL_STYLE}>None. Days in a shutdown are not worked, like a holiday.</p>}
      {shutdowns.map((s, i) => (
        <div key={`${s.from}-${s.to}-${i}`} className="flex flex-wrap items-center gap-2 text-sm" style={{ color: 'var(--color-text)' }}>
          <span className="font-medium">{s.label}</span><span style={LABEL_STYLE}>{shutdownText(s).slice(s.label.length + 2)}</span>
          <Tooltip text="Remove this shutdown: its days are worked again.">
            <button type="button" onClick={() => onSave(shutdowns.filter((_, j) => j !== i))} disabled={busy} className={BTN} style={BTN_STYLE} aria-label={`Remove ${s.label}`}>{getIcon('x', { size: 11 })} Remove</button>
          </Tooltip>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Tooltip text="The first day not worked."><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Shutdown from" className={FIELD} style={FIELD_STYLE} disabled={busy} /></Tooltip>
        <span className="text-xs" style={LABEL_STYLE}>to</span>
        <Tooltip text="The last day not worked."><input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Shutdown to" className={FIELD} style={FIELD_STYLE} disabled={busy} /></Tooltip>
        <Tooltip text="A name for it, such as Christmas shutdown or Site closed. The microphone lets you say it.">
          <div className="w-48"><VoiceInput value={label} onChange={setLabel} placeholder="Name (optional)" label="Shutdown name" disabled={busy} /></div>
        </Tooltip>
        <Tooltip text="Add this shutdown. A message says how far the finish moves.">
          <button type="button" onClick={() => { add({ from, to, label: label.trim() || 'Shutdown' }); setFrom(''); setTo(''); setLabel(''); }} disabled={busy || !from || !to || to < from} className={BTN} style={BTN_STYLE}>Add</button>
        </Tooltip>
      </div>
      {!hasXmas && (
        <Tooltip text={`Add a Christmas shutdown from ${fmtDay(xmas.from)} to ${fmtDay(xmas.to)} (back at work the Monday after). You can remove it again.`}>
          <button type="button" onClick={() => add(xmas)} disabled={busy} className={BTN} style={BTN_STYLE}>{getIcon('plus', { size: 12 })} Add Christmas shutdown</button>
        </Tooltip>
      )}
    </div>
  );
}

/** One plan: its settings, the steps as a table, and the timeline. */
export default function PlanEditor({ id, backTo, onChanged }) {
  const getIcon = useIcon();
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);

  const [data, setData] = useState(null); // { plan, steps, deps, links, schedule, error }
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState(null);
  const [addingUnder, setAddingUnder] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [zoom, setZoom] = useState('month');
  const scrollRef = useRef(null);
  const [confirmSendAll, setConfirmSendAll] = useState(false);
  const [selecting, setSelecting] = useState(false); // Select mode: tick boxes on the rows, then Join selected
  const [selected, setSelected] = useState([]);
  const [splitting, setSplitting] = useState(null); // the step being split
  const [joining, setJoining] = useState(false);
  const [checksOpen, setChecksOpen] = useState(false);
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  const [dragId, setDragId] = useState(null); // a row being dragged by its handle (desktop)
  const [dropId, setDropId] = useState(null);
  const [regroup, setRegroup] = useState(null); // { stepId, parentStepId, empties } waiting for Yes when a move empties a group
  const [description, setDescription] = useState('');
  const [stepNotes, setStepNotes] = useState(''); // "What it involves" of the step open in Edit step, saved when you click away
  const [pinning, setPinning] = useState(false); // Edit step: the day being chosen after "Pin to a date" (false when not pinning); saved only by its Pin button

  const load = useCallback(async () => {
    try {
      const res = await api.get(`/api/plans/${id}`);
      const body = await res.json().catch(() => ({}));
      if (res.status === 404) { setLoadError('That plan was not found. It may have been deleted.'); return; }
      if (!res.ok) throw new Error(body.error || 'Could not load this plan.');
      setData(body);
      setDescription(body.plan.description || '');
      setLoadError('');
      onChanged?.(); // the menu's plan names and lists
    } catch (err) { setLoadError(err.message || 'Could not load this plan.'); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  // Every change goes to the server, which answers with the truth; the page then reloads so dates always come from the one set of rules.
  const send = async (method, path, body) => {
    setBusy(true);
    try {
      const res = await api[method](`/api/plans/${id}${path}`, body);
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'That did not work. Try again.');
      await load();
      return true;
    } catch (err) { addToast(err.message, 'error'); await load(); return false; } finally { setBusy(false); }
  };
  const savePlan = (fields) => send('put', '', fields);
  // Holidays, shutdowns and the working week move dates: say how the finish moved, so a change is never silent
  const savePlanCalendar = async (fields) => {
    const before = data?.schedule?.projectEnd;
    setBusy(true);
    try {
      const res = await api.put(`/api/plans/${id}`, fields);
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'That did not work. Try again.');
      const after = out.schedule?.projectEnd;
      if (before && after && before !== after) addToast(`Finish moved from ${fmtDay(before)} to ${fmtDay(after)}.`, 'success');
      else if (before && after) addToast('No step moved.', 'success');
    } catch (err) { addToast(err.message, 'error'); } finally { await load(); setBusy(false); }
  };
  const saveStep = (stepId, fields) => send('put', `/steps/${stepId}`, fields);
  const addStep = (fields) => send('post', '/steps', fields);
  // Delete, then offer Undo for 10 seconds: the server keeps a copy that long and puts the step back with its links and description.
  const removeStep = async (stepId) => {
    setConfirmId(null);
    const name = data?.steps.find((st) => st.id === stepId)?.title || 'Step';
    setBusy(true);
    try {
      const res = await api.delete(`/api/plans/${id}/steps/${stepId}`);
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'That did not work. Try again.');
      addToast(`"${name}" deleted.`, 'success', 10000, out.undoToken ? { label: 'Undo', onClick: () => restoreStep(out.undoToken) } : undefined);
    } catch (err) { addToast(err.message, 'error'); } finally { await load(); setBusy(false); }
  };
  // Split and join: one request each; the server says what it did and gives an Undo for 10 seconds
  const editWithUndo = async (path, body, done) => {
    setBusy(true);
    try {
      const res = await api.post(`/api/plans/${id}${path}`, body);
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'That did not work. Try again.');
      addToast(done, 'success', 10000, out.undoToken ? { label: 'Undo', onClick: () => undoEdit(out.undoToken) } : undefined);
      return true;
    } catch (err) { addToast(err.message, 'error'); return false; } finally { await load(); setBusy(false); }
  };
  // Reordering: Move up / down quietly (press again to go back); a drag or a change of group offers Undo
  const moveStep = async (stepId, body, undoable) => {
    if (undoable) return editWithUndo(`/steps/${stepId}/move`, body, 'Moved.');
    return send('post', `/steps/${stepId}/move`, body);
  };
  const undoEdit = async (undoToken) => { if (await send('post', '/steps/restore', { undoToken })) addToast('Undone.', 'success'); };
  const restoreStep = async (undoToken) => {
    if (await send('post', '/steps/restore', { undoToken })) addToast('Put back, with its links and description.', 'success');
  };
  const addDep = (stepId, blockedByStepId) => send('post', `/steps/${stepId}/deps`, { blockedByStepId });
  const setLag = (stepId, blockedByStepId, lagDays) => send('put', `/steps/${stepId}/deps/${blockedByStepId}`, { lagDays });
  const removeDep = (stepId, blockedByStepId) => send('delete', `/steps/${stepId}/deps/${blockedByStepId}`);

  // Send steps to Tasks: a one-way copy. The server makes the tasks and links them back; the page then shows which steps are in Tasks.
  const sendToTasks = async (body) => {
    setConfirmSendAll(false);
    setBusy(true);
    try {
      const res = await api.post(`/api/plans/${id}/send-to-tasks`, body);
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'That could not be sent to Tasks. Try again.');
      const n = out.created.length;
      addToast(n ? `Sent ${n} ${n === 1 ? 'step' : 'steps'} to Tasks.${out.undated ? ` ${out.undated === 1 ? 'One has' : `${out.undated} have`} no date yet.` : ''}` : 'That is already in Tasks.', 'success', undefined, n ? { label: 'Open Tasks', href: '/tasks' } : undefined);
      await load();
    } catch (err) { addToast(err.message, 'error'); } finally { setBusy(false); }
  };

  // A bar dropped on the timeline: a move pins the step's start, dragging its right edge sets its length (the server works out every date).
  const onBarChange = (stepId, change, mode) => {
    const step = data?.steps.find((st) => st.id === stepId);
    const fields = dragToStepChange(step, change, mode, data?.plan.workWeek, data?.schedule?.daysOff || {});
    if (fields) saveStep(stepId, fields);
  };

  const rows = useMemo(() => (data ? orderedRows(data.steps) : []), [data]);
  const fit = useMemo(() => (data ? fitMessage(data.plan, data.schedule) : null), [data]);
  const tlTasks = useMemo(() => (data ? timelineTasks(data.steps, data.deps, data.schedule) : []), [data]);
  const tlRange = useMemo(() => (data ? timelineRange(data.plan, data.schedule) : null), [data]);
  const nameOf = useMemo(() => Object.fromEntries((data?.steps || []).map((s) => [s.id, s.title])), [data]);

  if (loadError && !data) {
    return (
      <div className="p-6 space-y-3 max-w-[1700px]">
        <p className="text-sm" style={{ color: 'var(--color-text)' }} role="alert">{loadError}</p>
        <Tooltip text="Go back to your list of plans.">
          <button type="button" onClick={() => navigate('/plans')} className={BTN} style={BTN_STYLE}>{getIcon('arrow-left', { size: 13 })} Back to plans</button>
        </Tooltip>
      </div>
    );
  }
  if (!data) return <div className="p-6 space-y-4 max-w-[1700px]"><Skeleton className="h-28" label="Loading the plan" /><Skeleton className="h-64" label="Loading the steps" /></div>;

  const { plan, steps, deps, schedule, tasks = {}, links = [], templatesEnabled = false } = data; // templatesEnabled: the admin's Plan templates switch
  const madeFrom = templatesEnabled && plan.sourceKind === 'template' ? links.find((l) => l.kind === 'template' && !l.stepId) : null;
  const unsent = steps.filter((st) => !tasks[st.id]).length;
  // a step and everything inside it: sending a group sends its sub-steps with it
  const subtree = (stepId) => { const out = [stepId]; for (const k of steps) if (k.parentStepId === stepId) out.push(...subtree(k.id)); return out; };
  const placed = schedule?.steps || {};
  const groupIds = new Set(steps.filter((st) => st.parentStepId != null).map((st) => st.parentStepId));
  const leaves = steps.filter((st) => !groupIds.has(st.id));
  const doneLeaves = leaves.filter((st) => st.status === 'done').length;
  const pill = STATUS_PILL[plan.status] || STATUS_PILL.draft;
  const startShown = plan.startDate || schedule?.projectStart || '';
  const editing = editingId != null ? steps.find((st) => st.id === editingId) : null;

  // Why a pinned step clashes, in one sentence: the server says which step it waits on ends too late, and when it could start instead.
  const clashText = (sid) => {
    const at = placed[sid];
    if (!at?.conflict) return '';
    const by = at.after != null ? placed[at.after] : null;
    return `Pinned to ${fmtDay(at.start)}, but ${by ? `${nameOf[at.after] || 'the step it waits on'} ends ${fmtDay(by.end)}` : 'the steps it waits on end later'}. Unpinned, it would start ${fmtDay(at.auto)}.`;
  };
  const openEdit = (sid) => { setEditingId(sid); setStepNotes(steps.find((st) => st.id === sid)?.notes || ''); setPinning(false); setAddingUnder(null); };
  // "What it involves" saves when you click away; closing the box or sending to Tasks saves it first, so nothing typed is lost or sent stale
  const saveNotes = async (st) => { const t = stepNotes.trim(); return t === (st.notes || '') ? true : saveStep(st.id, { notes: t }); };
  const closeEdit = async () => { const st = editing; setEditingId(null); setAddingUnder(null); setPinning(false); if (st) await saveNotes(st); };
  const pinCauses = (schedule?.pinCauses || []).filter((c) => nameOf[c.stepId]).slice(0, 3);
  const checks = planChecks(plan, steps, deps).filter((c) => !plan.isTemplate || !['no-finish', 'no-dates'].includes(c.id)); // a template has no real dates
  const toggleSelect = (sid) => setSelected((cur) => (cur.includes(sid) ? cur.filter((x) => x !== sid) : [...cur, sid]));
  const joinBlock = joinProblem(selected, steps, deps, tasks);

  // timeline toolbar: move by most of a screen, or pick the zoom that shows the whole plan
  const nudge = (dir) => { const el = scrollRef.current; if (el) el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: 'smooth' }); };
  const fitView = () => {
    const el = scrollRef.current;
    if (!el || !tlRange) return;
    const days = Math.max(1, Math.round((Date.parse(tlRange.targetEndDate) - Date.parse(tlRange.startDate)) / 86400000) + 1);
    const room = el.clientWidth - 200;
    setZoom(['week', 'month', 'quarter'].find((z) => days * ZOOM_PPD[z] <= room) || 'quarter');
    el.scrollTo({ left: 0, behavior: 'smooth' });
  };

  const stat = (label, value, icon) => (
    <div className="min-w-0">
      <div className="text-xs mb-1" style={LABEL_STYLE}>{label}</div>
      <div className="flex items-center gap-1.5 text-sm font-semibold" style={{ color: 'var(--color-text)' }}>{icon && <span style={LABEL_STYLE}>{getIcon(icon, { size: 14 })}</span>}{value}</div>
    </div>
  );
  const fitTint = fit ? (fit.tone === 'ok' ? '#22c55e' : fit.tone === 'warn' ? '#f59e0b' : null) : null;
  const iconBtn = 'inline-flex items-center justify-center w-8 h-8 rounded-lg transition-opacity duration-200 hover:opacity-60 disabled:opacity-40';

  return (
    <div className="p-6 space-y-6 max-w-[1700px]">
      <Tooltip text={`Go back to ${backTo?.label || 'your plans'}. The menu on the left has every list.`}>
        <Link to={`/plans?view=${backTo?.id || 'all'}`} className="inline-flex items-center gap-1.5 text-sm font-medium transition-opacity duration-200 hover:opacity-60" style={{ color: 'var(--color-primary)' }}>
          {getIcon('arrow-left', { size: 14 })} {backTo?.label || 'All plans'}
        </Link>
      </Tooltip>
      {/* The plan: kind and status, name, whose it is, and the settings */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-2">
          <div className="flex items-center gap-2 text-xs" style={LABEL_STYLE}>
            {getIcon('layers', { size: 14 })}
            <span className="uppercase tracking-wide">{plan.isTemplate ? 'Template' : plan.clientId ? 'Client plan' : 'Plan'}</span>
            {!plan.isTemplate && <span className="px-2.5 py-0.5 rounded-full text-xs font-medium" style={{ background: pill.bg, color: pill.color }}>{pill.label}</span>}
          </div>
          <h1 className="text-3xl font-bold leading-tight" style={{ color: 'var(--color-text)' }}>{plan.title}</h1>
          {plan.isTemplate ? null : (
          <p className="text-sm" style={LABEL_STYLE}>
            {plan.clientId
              ? <Link to={`/clients/${plan.clientId}`} className="transition-opacity duration-200 hover:opacity-60" style={{ color: 'var(--color-primary)' }}>{plan.clientName || 'Client'}</Link>
              : <span>No client</span>}
            {' / '}
            {plan.clientProjectId
              ? <Link to={`/client-projects/${plan.clientProjectId}`} className="transition-opacity duration-200 hover:opacity-60" style={{ color: 'var(--color-primary)' }}>{plan.clientProjectName || 'Project'}</Link>
              : <span>No project</span>}
            {madeFrom && <> · <Tooltip text="This plan was made from that template. It is a copy: changes to the template do not touch it."><Link to={`/plans/${madeFrom.refId}`} className="transition-opacity duration-200 hover:opacity-60" style={{ color: 'var(--color-primary)' }}>Made from template: {madeFrom.label}</Link></Tooltip></>}
          </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {plan.isTemplate ? (
            <Tooltip text="Start a new plan from this template: give it a name and a start date, and check the preview.">
              <button type="button" onClick={() => navigate(`/plans?view=new&template=${plan.id}`)} className={`${BTN} text-sm`} style={{ ...BTN_STYLE, color: 'var(--color-primary)' }}>{getIcon('plus', { size: 14 })} Use this template</button>
            </Tooltip>
          ) : templatesEnabled && (
            <Tooltip text="Keep this plan's shape to reuse: its steps, lengths, links and calendar rules (holidays, working week, shutdowns as the same days every year). Pinned steps keep their working day from the start. No client, no dates, nothing sent to Tasks.">
              <button type="button" onClick={() => setSaveTplOpen(true)} disabled={busy || !steps.length} className={`${BTN} text-sm`} style={BTN_STYLE}>{getIcon('copy', { size: 14 })} Save as template</button>
            </Tooltip>
          )}
          <Tooltip text={plan.isTemplate ? 'Change the template\'s name, its start (only used to draw its timeline), working week and calendar rules.' : 'Change the plan\'s name, start and finish dates, working week, status, client and project.'}>
            <button type="button" onClick={() => setSettingsOpen(true)} className={`${BTN} text-sm`} style={BTN_STYLE}>{getIcon('sliders', { size: 14 })} {plan.isTemplate ? 'Template settings' : 'Plan settings'}</button>
          </Tooltip>
        </div>
      </header>
      {plan.isTemplate && (
        <p className="rounded-xl px-4 py-3 text-sm" role="note" style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', color: 'var(--color-text)' }}>
          This is a template: a plan shape to reuse. Its dates are only for drawing the timeline. A plan made from it takes its steps, lengths, links and calendar rules and works out real dates for its own years; pinned steps keep their working day from the start. It never appears in your lists, the calendar or Tasks.
        </p>
      )}

      {/* The dates at a glance, and whether the steps fit */}
      <div className="border-y py-4 grid grid-cols-2 lg:grid-cols-4 gap-4" style={{ borderColor: 'var(--color-border)' }}>
        {stat(plan.isTemplate ? 'Timeline start' : 'Starts', startShown ? fmtDay(startShown) : 'Not set', 'calendar')}
        {stat('Finish by', plan.targetEndDate ? fmtDay(plan.targetEndDate) : 'Not set')}
        {stat('Working week', <Tooltip text={`${HOLIDAY_LABEL[plan.holidays] || HOLIDAY_LABEL.none} are not worked${(plan.shutdowns || []).length ? `, nor ${(plan.shutdowns || []).map(shutdownText).join('; ')}` : ''}. Change it in Plan settings.`}>
          <span className="flex flex-col">
            <span>{plan.workWeek === 'all' ? 'Every day' : 'Monday to Friday'}</span>
            <span className="text-xs font-normal" style={LABEL_STYLE}>{HOLIDAY_LABEL[plan.holidays] || HOLIDAY_LABEL.none}{(plan.shutdowns || []).length ? `, ${(plan.shutdowns || []).length === 1 ? 'one shutdown' : `${plan.shutdowns.length} shutdowns`}` : ''}</span>
          </span>
        </Tooltip>)}
        {plan.isTemplate ? stat('Steps', `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`) : stat('Progress', leaves.length ? `${doneLeaves} of ${leaves.length} ${leaves.length === 1 ? 'step' : 'steps'} done` : 'No steps yet')}
      </div>

      {fit && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 text-sm" role="status"
          style={{ background: fitTint ? `color-mix(in srgb, ${fitTint} 22%, transparent)` : 'var(--color-surface)', border: fitTint ? 'none' : '1px solid var(--color-border)', color: 'var(--color-text)' }}>
          <span style={{ color: TONE[fit.tone] }}>{getIcon(fit.tone === 'ok' ? 'check-circle' : 'info', { size: 16 })}</span>
          <span>{fit.text.replace(/^(Fits exactly\.|Fits\.|Over by[^.]*\.)/, '')
            ? <><strong>{(fit.text.match(/^(Fits exactly\.|Fits\.|Over by[^.]*\.)/) || [''])[0]}</strong>{fit.text.replace(/^(Fits exactly\.|Fits\.|Over by[^.]*\.)/, '')}</>
            : fit.text}</span>
          {fit.useStart && (
            <Tooltip text="Set the start date to the suggested day so the steps finish on time.">
              <button type="button" onClick={() => savePlan({ startDate: fit.useStart })} disabled={busy} className={BTN} style={BTN_STYLE}>Use {fmtDay(fit.useStart)}</button>
            </Tooltip>
          )}
          {schedule?.fit && !schedule.fit.fits && chainText(schedule.criticalChain, nameOf) && (
            <Tooltip text="The critical path: each of these starts as soon as the one before it ends, so a day saved on any of them is a day off the finish. The other steps have slack.">
              <span className="basis-full text-sm" style={{ color: 'var(--color-text)' }}>The finish is driven by <strong>{chainText(schedule.criticalChain, nameOf)}</strong>. Shorten one of these, or let one start earlier.</span>
            </Tooltip>
          )}
          {schedule?.fit && !schedule.fit.fits && schedule.projectEnd && (
            <span className="flex flex-wrap items-center gap-2">
              <Tooltip text={`Change the plan's Finish by date to ${fmtDay(schedule.projectEnd)}, the day the steps end now.`}>
                <button type="button" onClick={() => savePlan({ targetEndDate: schedule.projectEnd })} disabled={busy} className={BTN} style={BTN_STYLE}>Move finish to {fmtDay(schedule.projectEnd)}</button>
              </Tooltip>
              {pinCauses.map((c) => (
                <Tooltip key={c.stepId} text={`"${nameOf[c.stepId]}" is pinned later than it needs to be. Unpinning lets it start as soon as the steps it waits on are done, which brings the finish ${c.savesWorkDays === 1 ? 'one working day' : `${c.savesWorkDays} working days`} earlier.`}>
                  <button type="button" onClick={() => saveStep(c.stepId, { startDate: null })} disabled={busy} className={BTN} style={BTN_STYLE}>{getIcon('pin', { size: 12 })} Unpin {nameOf[c.stepId]}</button>
                </Tooltip>
              ))}
            </span>
          )}
        </div>
      )}

      {/* Things to check: warnings only, never blockers */}
      {checks.length > 0 && (
        <div className="text-sm" data-tour="plans-checks">
          <Tooltip text="Points worth a look. None of them stops you working on the plan.">
            <button type="button" onClick={() => setChecksOpen((o) => !o)} aria-expanded={checksOpen} className="inline-flex items-center gap-1.5 transition-opacity duration-200 hover:opacity-60" style={{ color: 'var(--color-muted)' }}>
              {getIcon(checksOpen ? 'chevron-down' : 'chevron-right', { size: 14 })} {checks.length === 1 ? '1 thing to check' : `${checks.length} things to check`}
            </button>
          </Tooltip>
          {checksOpen && (
            <ul className="mt-2 ml-5 space-y-1 list-disc" style={{ color: 'var(--color-text)' }}>
              {checks.map((c) => <li key={c.id}>{c.text}</li>)}
            </ul>
          )}
        </div>
      )}

      {/* The timeline: the same one Tasks uses, with Plans' own controls and colours */}
      <section className="space-y-3" data-tour="plans-timeline">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold" style={{ color: 'var(--color-text)' }}>Timeline</h2>
            {tlRange && <p className="text-sm" style={LABEL_STYLE}>{rangeText(tlRange.startDate, tlRange.targetEndDate)}</p>}
          </div>
          <div className="flex items-center gap-3">
            <div role="group" aria-label="Timeline zoom" className="flex items-center gap-0.5 p-1 rounded-xl border" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
              {[['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter']].map(([k, label]) => (
                <Tooltip key={k} text={`Show the timeline by the ${k}.`}>
                  <button type="button" onClick={() => setZoom(k)} aria-pressed={zoom === k} className="px-3 py-1.5 rounded-lg text-xs font-medium transition-opacity duration-200 hover:opacity-70"
                    style={zoom === k ? { background: 'var(--color-border)', color: 'var(--color-text)' } : { color: 'var(--color-muted)' }}>{label}</button>
                </Tooltip>
              ))}
            </div>
            <Tooltip text="Move the timeline back."><button type="button" onClick={() => nudge(-1)} className={iconBtn} style={{ color: 'var(--color-text)' }} aria-label="Move the timeline back">{getIcon('arrow-left', { size: 16 })}</button></Tooltip>
            <Tooltip text="Fit the whole plan on screen."><button type="button" onClick={fitView} className={iconBtn} style={{ color: 'var(--color-text)' }} aria-label="Fit the whole plan on screen">{getIcon('focus', { size: 16 })}</button></Tooltip>
            <Tooltip text="Move the timeline forward."><button type="button" onClick={() => nudge(1)} className={iconBtn} style={{ color: 'var(--color-text)' }} aria-label="Move the timeline forward">{getIcon('arrow-right', { size: 16 })}</button></Tooltip>
          </div>
        </div>
        <div className="rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
          <div style={{ height: Math.min(560, 70 + Math.max(tlTasks.length, 2) * 40) }}>
            <TaskTimeline tasks={tlTasks} project={tlRange} onEdit={(sid) => openEdit(sid)} onBarChange={onBarChange} showBlocked={false} bare zoom={zoom} scrollRef={scrollRef} statusStyle={BAR_STYLE} labelHeader="Step" daysOff={schedule?.daysOff || {}} workWeek={plan.workWeek} showCritical />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs" style={LABEL_STYLE}>
          {[['todo', 'To do'], ['in-progress', 'In progress'], ['done', 'Done']].map(([k, label]) => (
            <span key={k} className="inline-flex items-center gap-1.5"><span className="inline-block w-5 h-2.5 rounded-full" style={{ background: BAR_STYLE[k].bg, border: `1.5px solid ${BAR_STYLE[k].border}` }} />{label}</span>
          ))}
          <span className="inline-flex items-center gap-1.5"><span style={{ color: 'var(--color-text)' }}>◇</span> Milestone</span>
          <span className="inline-flex items-center gap-1.5">{getIcon('git-branch', { size: 12 })} Dependency</span>
          <span className="inline-flex items-center gap-1.5"><span className="inline-block w-px h-3" style={{ background: '#f59e0b' }} /> Today</span>
          <span className="inline-flex items-center gap-1.5"><span className="inline-block w-5 h-2.5 rounded-full" style={{ boxShadow: `0 0 0 2px ${CRIT}` }} /> Critical</span>
          <Tooltip text="Weekends, public holidays and shutdowns. Hover the mark in the date row to see a holiday's name.">
            <span className="inline-flex items-center gap-1.5"><span className="inline-block w-3 h-3 rounded-sm" style={{ background: 'var(--color-muted)', opacity: 0.3 }} /> Not worked</span>
          </Tooltip>
        </div>
      </section>

      {/* The steps */}
      <section className="space-y-3 pt-6 border-t" style={{ borderColor: 'var(--color-border)' }} data-tour="plans-steps">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold flex items-baseline gap-2" style={{ color: 'var(--color-text)' }}>Steps <span className="text-sm font-normal" style={LABEL_STYLE}>{steps.length}</span></h2>
          <div className="flex flex-wrap items-center gap-2">
            {steps.length > 1 && (selecting ? (
              <>
                <span className="text-xs" style={LABEL_STYLE}>{selected.length} chosen</span>
                {selected.length >= 2 && joinBlock && <span className="text-xs max-w-[420px]" role="status" style={{ color: '#b45309' }}>{joinBlock}</span>}
                <Tooltip text={joinBlock || 'Join the ticked steps into one. You see the name, length and links before anything changes.'}>
                  <button type="button" onClick={() => setJoining(true)} disabled={busy || !!joinBlock} className={BTN} style={BTN_STYLE}>{getIcon('combine', { size: 13 })} Join selected</button>
                </Tooltip>
                <Tooltip text="Stop choosing steps."><button type="button" onClick={() => { setSelecting(false); setSelected([]); }} className={BTN} style={BTN_STYLE}>Cancel</button></Tooltip>
              </>
            ) : (
              <Tooltip text="Put a tick box on each step, so you can choose two or more and join them into one.">
                <button type="button" onClick={() => setSelecting(true)} disabled={busy} className={BTN} style={BTN_STYLE}>{getIcon('check-square', { size: 13 })} Select</button>
              </Tooltip>
            ))}
            {steps.length > 0 && !plan.isTemplate && (confirmSendAll ? (
              <>
                <span className="text-xs" style={{ color: 'var(--color-text)' }}>Send {unsent} {unsent === 1 ? 'step' : 'steps'} to Tasks?</span>
                <Tooltip text="Yes, make a task for each step that is not in Tasks yet. They are copies: later changes to the plan are not copied to them, but ticking one in Tasks gives its step the same status."><button type="button" onClick={() => sendToTasks({})} disabled={busy} className={BTN} style={BTN_STYLE}>Yes</button></Tooltip>
                <Tooltip text="No, send nothing."><button type="button" onClick={() => setConfirmSendAll(false)} className={BTN} style={BTN_STYLE}>No</button></Tooltip>
              </>
            ) : (
              <Tooltip text={unsent === 0 ? 'Every step is already in Tasks.' : 'Make a task for every step that is not in Tasks yet. A step\'s last day becomes the due date and its days become the estimate; groups become tasks with their sub-steps inside; what a step waits on carries over. They are copies: later changes to the plan are not copied.'}>
                <button type="button" onClick={() => setConfirmSendAll(true)} disabled={busy || unsent === 0} className={BTN} style={BTN_STYLE}>{getIcon('list-checks', { size: 13 })} {unsent === 0 ? 'All in Tasks' : 'Send all to Tasks'}</button>
              </Tooltip>
            ))}
            <Tooltip text="Add a step: give it a name and a length in working days, or make it a milestone.">
              <button type="button" onClick={() => setAddOpen(true)} disabled={busy} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium transition-opacity duration-200 hover:opacity-80 disabled:opacity-40" style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)' }}>{getIcon('plus', { size: 14 })} Add step</button>
            </Tooltip>
          </div>
        </div>

        <div className="overflow-x-auto">
          <div className="min-w-[820px]">
            <div className={`${GRID} text-xs uppercase tracking-wide px-4 py-3 border-b`} style={{ ...LABEL_STYLE, borderColor: 'var(--color-border)' }}>
              <span>Step / dependency</span><span>Starts</span><span>Duration / ends</span><span>Status</span><span className="text-right">Actions</span>
            </div>
            {rows.length === 0 && <p className="text-sm px-4 py-4" style={LABEL_STYLE}>No steps yet. Use Add step, then say how long it takes.</p>}
            {rows.map(({ step, depth, isGroup }, i) => {
              const at = placed[step.id] || {};
              const myDeps = deps.filter((d) => d.stepId === step.id);
              const days = isGroup && at.start && at.end ? workDaysInclusive(at.start, at.end, plan.workWeek) : step.durationDays;
              return (
                <div key={step.id} id={`plan-step-${step.id}`} className={`${GRID} px-4 py-3 border-b`}
                  style={{ borderColor: 'var(--color-border)', ...(dropId === step.id && dragId !== step.id ? { boxShadow: 'inset 0 2px 0 var(--color-primary)' } : {}), opacity: dragId === step.id ? 0.5 : 1 }}
                  onDragOver={(e) => { const d = steps.find((x) => x.id === dragId); if (d && (d.parentStepId ?? null) === (step.parentStepId ?? null)) { e.preventDefault(); setDropId(step.id); } }}
                  onDragLeave={() => setDropId((cur) => (cur === step.id ? null : cur))}
                  onDrop={(e) => { e.preventDefault(); const d = steps.find((x) => x.id === dragId); setDragId(null); setDropId(null); if (!d || d.id === step.id) return; const sib = siblingsOf(step, steps).filter((x) => x.id !== d.id); moveStep(d.id, { index: sib.findIndex((x) => x.id === step.id) }, true); }}>
                  <div className="flex items-center gap-3 min-w-0" style={{ paddingLeft: depth * 20 }}>
                    <Tooltip text="Drag to move this step up or down among the steps at its level (a group takes its sub-steps with it). The order changes no date.">
                      <span draggable={!busy} onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; setDragId(step.id); }} onDragEnd={() => { setDragId(null); setDropId(null); }}
                        className="hidden sm:inline-flex flex-shrink-0 cursor-grab transition-opacity duration-200 hover:opacity-60" style={{ color: 'var(--color-muted)' }} aria-hidden="true">{getIcon('grip-vertical', { size: 14 })}</span>
                    </Tooltip>
                    {selecting && (
                      <Tooltip text={isGroup ? 'A group cannot be joined: tick the steps inside it.' : `Choose "${step.title}" to join.`}>
                        <input type="checkbox" checked={selected.includes(step.id)} onChange={() => toggleSelect(step.id)} disabled={isGroup} aria-label={`Choose ${step.title} to join`} className="flex-shrink-0" />
                      </Tooltip>
                    )}
                    <span className="flex-shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-xs font-medium" style={{ background: 'var(--color-border)', color: 'var(--color-text)' }}>{String(i + 1).padStart(2, '0')}</span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-medium truncate" style={{ color: 'var(--color-text)' }}>{step.title}</span>
                        {at.critical && <span className="sm:hidden flex-shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium" style={{ color: CRIT, border: `1px solid ${CRIT}` }}>Critical</span>}
                        {tasks[step.id] && (
                          <Tooltip text="This step has been sent to Tasks and the task is still there. Ticking or reopening it in Tasks gives this step the same status; other changes are not copied.">
                            <span className="flex-shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium" style={{ background: 'color-mix(in srgb, var(--color-primary) 14%, transparent)', color: 'var(--color-primary)' }}>{getIcon('list-checks', { size: 11 })} In Tasks</span>
                          </Tooltip>
                        )}
                      </div>
                      {step.notes && (
                        <Tooltip text={step.notes.length > 300 ? `${step.notes.slice(0, 300)}…` : step.notes}>
                          <div className="text-xs truncate" style={{ color: 'var(--color-text)', opacity: 0.75 }}>{step.notes.split('\n')[0]}</div>
                        </Tooltip>
                      )}
                      <div className="text-xs flex items-center gap-1.5 truncate" style={LABEL_STYLE}>
                        {isGroup ? <span>Group</span> : myDeps.length === 0 ? <span>No dependency</span> : (
                          <><span className="flex-shrink-0">{getIcon('git-branch', { size: 12 })}</span><span className="truncate">Waits on {myDeps.filter((d) => nameOf[d.blockedByStepId]).map((d) => `${nameOf[d.blockedByStepId]}${lagText(d.lagDays) ? ` ${lagText(d.lagDays)}` : ''}`).join(', ')}</span></>
                        )}
                      </div>
                    </div>
                  </div>
                  <div>
                    <div className="text-sm flex items-center gap-1" style={{ color: 'var(--color-text)' }}>{at.start ? fmtDay(at.start) : '—'}{step.startDate && !isGroup && <Tooltip text="This step is pinned to this day. Edit the step to unpin it."><span style={LABEL_STYLE}>{getIcon('pin', { size: 11 })}</span></Tooltip>}</div>
                    {at.start && <div className="text-xs" style={LABEL_STYLE}>{fmtNumeric(at.start)}</div>}
                  </div>
                  <div>
                    <div className="text-sm" style={{ color: 'var(--color-text)' }}>
                      {step.isMilestone ? <span className="inline-flex items-center gap-1.5"><span style={{ color: 'var(--color-primary)' }}>◇</span> Milestone</span> : days ? (step.estimate && !isGroup ? (
                        <Tooltip text={`${step.estimate.source === 'starter' ? 'A typical length from a template' : 'The AI\'s estimate'}${step.estimate.low && step.estimate.high ? `: ${step.estimate.low} to ${step.estimate.high} working days` : ''}.${step.estimate.reasoning ? ` ${step.estimate.reasoning}` : ''} Set the days in Edit step and it becomes your own figure.`}>
                          <span>≈ {days} working {days === 1 ? 'day' : 'days'} <span className="text-[10px] px-1.5 py-0.5 rounded-full align-middle" style={{ background: 'var(--color-border)', color: 'var(--color-muted)' }}>estimate</span></span>
                        </Tooltip>
                      ) : `${days} working ${days === 1 ? 'day' : 'days'}`) : '—'}
                    </div>
                    {at.conflict ? (
                      <Tooltip text={clashText(step.id)}>
                        <div className="text-xs" style={{ color: '#b45309' }}>{at.end ? `Ends ${fmtDay(at.end)}` : ''} · clashes</div>
                      </Tooltip>
                    ) : <div className="text-xs" style={LABEL_STYLE}>{at.end ? `Ends ${fmtDay(at.end)}` : ''}</div>}
                    {at.slack != null && (
                      <Tooltip text={at.slack <= 0 ? 'On the critical path: if this step slips, the plan finishes later.' : `It can slip ${at.slack} working ${at.slack === 1 ? 'day' : 'days'} without moving the plan's finish.`}>
                        <div className="text-xs font-medium" style={{ color: at.slack <= 0 ? CRIT : 'var(--color-muted)' }}>{slackText(at.slack)}</div>
                      </Tooltip>
                    )}
                  </div>
                  <Tooltip text="Where this step stands.">
                    <select value={step.status} onChange={(e) => saveStep(step.id, { status: e.target.value })} disabled={busy} aria-label={`Status of ${step.title}`} className={FIELD} style={FIELD_STYLE}>
                      {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </Tooltip>
                  <div className="flex items-center gap-1 justify-end">
                    {confirmId === step.id ? (
                      <>
                        <span className="text-xs" style={{ color: 'var(--color-text)' }}>{isGroup ? 'Delete with sub-steps?' : 'Delete?'}</span>
                        <Tooltip text="Yes, delete it. Sub-steps and links go with it and this cannot be undone."><button type="button" onClick={() => removeStep(step.id)} className={BTN} style={{ ...BTN_STYLE, color: '#ef4444' }}>Yes</button></Tooltip>
                        <Tooltip text="No, keep it."><button type="button" onClick={() => setConfirmId(null)} className={BTN} style={BTN_STYLE}>No</button></Tooltip>
                      </>
                    ) : (
                      <>
                        <Tooltip text="Move this step up among the steps at its level. The order changes no date.">
                          <button type="button" onClick={() => moveStep(step.id, { index: moveIndex(step, steps, -1) })} disabled={busy || moveIndex(step, steps, -1) == null} className={iconBtn} style={{ color: 'var(--color-muted)' }} aria-label={`Move ${step.title} up`}>{getIcon('chevron-up', { size: 15 })}</button>
                        </Tooltip>
                        <Tooltip text="Move this step down among the steps at its level. The order changes no date.">
                          <button type="button" onClick={() => moveStep(step.id, { index: moveIndex(step, steps, 1) })} disabled={busy || moveIndex(step, steps, 1) == null} className={iconBtn} style={{ color: 'var(--color-muted)' }} aria-label={`Move ${step.title} down`}>{getIcon('chevron-down', { size: 15 })}</button>
                        </Tooltip>
                        <Tooltip text="Edit this step: its name, what it involves, start day, length, what it waits on, sub-steps, and sending it to Tasks.">
                          <button type="button" onClick={() => openEdit(step.id)} disabled={busy} className={iconBtn} style={{ color: 'var(--color-muted)' }} aria-label={`Edit ${step.title}`}>{getIcon('edit', { size: 15 })}</button>
                        </Tooltip>
                        <Tooltip text="Delete this step. You are asked first.">
                          <button type="button" onClick={() => setConfirmId(step.id)} disabled={busy} className={iconBtn} style={{ color: '#ef4444' }} aria-label={`Delete ${step.title}`}>{getIcon('trash', { size: 15 })}</button>
                        </Tooltip>
                      </>
                    )}
                  </div>
                  {at.conflict && (
                    <div className="col-span-full sticky left-0 flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-xs" role="note"
                      style={{ maxWidth: 'calc(100vw - 3rem)', background: 'color-mix(in srgb, #f59e0b 14%, transparent)', color: 'var(--color-text)', paddingLeft: 12 + depth * 20 }}>
                      <span style={{ color: '#b45309' }}>{getIcon('alert-triangle', { size: 13 })}</span>
                      <span className="min-w-0">{clashText(step.id)}</span>
                      <Tooltip text="Unpin: let the step start as soon as the steps it waits on are done.">
                        <button type="button" onClick={() => saveStep(step.id, { startDate: null })} disabled={busy} className={BTN} style={BTN_STYLE}>{getIcon('pin', { size: 12 })} Unpin</button>
                      </Tooltip>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>


      {/* The brief a plan was drafted from (Draft with AI): kept for later AI actions to re-read */}
      {(plan.brief || plan.briefAnswers?.files?.length) && (
        <section className="space-y-2 pt-4 border-t" style={{ borderColor: 'var(--color-border)' }} data-tour="plans-brief">
          <h2 className="text-sm font-semibold flex items-center gap-2" style={{ color: 'var(--color-text)' }}>Project brief <span style={LABEL_STYLE}>{getIcon('sparkles', { size: 13 })}</span></h2>
          <BriefBox plan={plan} busy={busy} onSave={(text) => savePlan({ brief: text })} />
          {(plan.briefAnswers?.assumptions || []).length > 0 && (
            <div className="text-xs space-y-1"><p style={LABEL_STYLE}>What the AI assumed when it drafted this plan:</p>
              <ul className="list-disc ml-4" style={{ color: 'var(--color-text)' }}>{plan.briefAnswers.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></div>
          )}
          {(plan.briefAnswers?.files || []).length > 0 && (
            <div className="text-xs space-y-1"><p style={LABEL_STYLE}>Files with the brief:</p>
              <ul className="ml-4 space-y-0.5" style={{ color: 'var(--color-text)' }}>{plan.briefAnswers.files.map((f) => <li key={f.filename}><strong>{f.filename}</strong>{f.sendToAi === false ? ' (not sent to the AI)' : ''} — <span style={LABEL_STYLE}>{f.status}</span></li>)}</ul></div>
          )}
        </section>
      )}

      {/* Notes about the plan itself */}
      <section className="space-y-2 pt-4 border-t" style={{ borderColor: 'var(--color-border)' }}>
        <h2 className="text-sm font-semibold flex items-center gap-2" style={{ color: 'var(--color-text)' }}>Plan notes <span style={LABEL_STYLE}>{getIcon('pen-line', { size: 13 })}</span></h2>
        <Tooltip text="Anything about the plan itself. It saves when you click away. The microphone lets you dictate it.">
          <div className="w-full">
            <VoiceInput type="textarea" rows={3} append value={description} onChange={setDescription} label="Plan notes" disabled={busy}
              onBlur={() => { if (description.trim() !== (plan.description || '')) savePlan({ description: description.trim() }); }} />
          </div>
        </Tooltip>
      </section>

      <div className="pt-2">
        <Tooltip text={plan.clientId ? 'Back to this client\'s page, where their plans are listed.' : 'Back to your list of plans.'}>
          <Link to={plan.clientId ? `/clients/${plan.clientId}` : '/plans'} className="inline-flex items-center gap-2 text-sm font-medium transition-opacity duration-200 hover:opacity-60" style={{ color: 'var(--color-primary)' }}>
            {plan.clientId ? 'Back to client' : 'Back to plans'} {getIcon('arrow-right', { size: 14 })}
          </Link>
        </Tooltip>
      </div>

      {/* Plan settings */}
      {settingsOpen && (
        <Dialog title="Plan settings" size="xl" onClose={() => setSettingsOpen(false)}
          footer={<button type="button" onClick={() => setSettingsOpen(false)} className={BTN} style={BTN_STYLE}>Done</button>}>
          <div className="space-y-4">
            <label className="block space-y-1">
              <span className="text-xs block" style={LABEL_STYLE}>Name</span>
              <Tooltip text="The plan's name. It saves when you click away. The microphone lets you say it.">
                <div className="w-full"><NameBox value={plan.title} onSave={(t) => savePlan({ title: t })} label="Plan name" disabled={busy} /></div>
              </Tooltip>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="space-y-1 block">
                <span className="text-xs block" style={LABEL_STYLE}>Start</span>
                <Tooltip text="The first day of work. Clear it to work backwards from the finish date.">
                  <input type="date" value={plan.startDate || ''} onChange={(e) => savePlan({ startDate: e.target.value || null })} className={`${FIELD} w-full`} style={FIELD_STYLE} disabled={busy} />
                </Tooltip>
              </label>
              <label className="space-y-1 block">
                <span className="text-xs block" style={LABEL_STYLE}>Finish by</span>
                <Tooltip text="The date it must be done by. The line under the dates says whether the steps fit.">
                  <input type="date" value={plan.targetEndDate || ''} onChange={(e) => savePlan({ targetEndDate: e.target.value || null })} className={`${FIELD} w-full`} style={FIELD_STYLE} disabled={busy} />
                </Tooltip>
              </label>
              <label className="space-y-1 block">
                <span className="text-xs block" style={LABEL_STYLE}>Working week</span>
                <Tooltip text="Whether weekends count as working days. Step lengths are in working days.">
                  <select value={plan.workWeek} onChange={(e) => savePlanCalendar({ workWeek: e.target.value })} className={`${FIELD} w-full`} style={FIELD_STYLE} disabled={busy}>
                    <option value="weekdays">Monday to Friday</option>
                    <option value="all">Every day</option>
                  </select>
                </Tooltip>
              </label>
              {!plan.isTemplate && <label className="space-y-1 block">
                <span className="text-xs block" style={LABEL_STYLE}>Status</span>
                <Tooltip text="Where the plan stands. It is only a label for you.">
                  <select value={plan.status} onChange={(e) => savePlan({ status: e.target.value })} className={`${FIELD} w-full`} style={FIELD_STYLE} disabled={busy}>
                    <option value="draft">Draft</option><option value="active">Active</option><option value="done">Done</option><option value="archived">Archived</option>
                  </select>
                </Tooltip>
              </label>}
              {!plan.isTemplate && <PlanClientPicker clientId={plan.clientId} clientProjectId={plan.clientProjectId} clientName={plan.clientName} clientProjectName={plan.clientProjectName}
                onChange={(fields) => savePlan(fields)} disabled={busy} />}
              <label className="space-y-1 block">
                <span className="text-xs block" style={LABEL_STYLE}>Public holidays</span>
                <Tooltip text="Days that are not worked, worked out from Queensland's gazetted rules (Easter, the Monday holidays, extra days when Christmas or New Year fall on a weekend). Ekka adds the Brisbane show day. A message says how far the finish moves.">
                  <select value={plan.holidays || 'none'} onChange={(e) => savePlanCalendar({ holidays: e.target.value })} className={`${FIELD} w-full`} style={FIELD_STYLE} disabled={busy}>
                    <option value="qld">Queensland</option>
                    <option value="qld-ekka">Queensland and Brisbane Ekka</option>
                    <option value="none">None</option>
                  </select>
                </Tooltip>
              </label>
            </div>
            <ShutdownList shutdowns={plan.shutdowns || []} anchor={plan.startDate || schedule?.projectStart || plan.targetEndDate} busy={busy}
              onSave={(list) => savePlanCalendar({ shutdowns: list })} />
          </div>
        </Dialog>
      )}

      {/* Add a step */}
      {addOpen && (
        <Dialog title="Add step" size="xl" onClose={() => setAddOpen(false)}>
          <p className="text-sm mb-3" style={LABEL_STYLE}>Name the step, say what it involves and how long it takes, and what it waits on. It stays open so you can add several, each waiting on the one before; close it when you are done.</p>
          <AddStep busy={busy} steps={steps} onAdd={addStep} onCancel={() => setAddOpen(false)} closeAfter={false} cancelLabel="Close" />
        </Dialog>
      )}

      {/* Edit a step */}
      {editing && (() => {
        const st = editing;
        const isGroup = groupIds.has(st.id);
        const myDeps = deps.filter((d) => d.stepId === st.id);
        const options = isGroup ? [] : waitOptions(st, steps, deps);
        const at = placed[st.id] || {};
        return (
          <Dialog title="Edit step" size="xl" onClose={closeEdit}
            footer={<button type="button" onClick={closeEdit} className={BTN} style={BTN_STYLE}>Done</button>}>
            <div className="space-y-4">
              <label className="block space-y-1">
                <span className="text-xs block" style={LABEL_STYLE}>Name</span>
                <Tooltip text={isGroup ? 'A group: its dates come from the sub-steps inside it.' : 'The step name. It saves when you click away. The microphone lets you say it.'}>
                  <div className="w-full"><NameBox value={st.title} onSave={(t) => saveStep(st.id, { title: t })} label={`Name of step ${st.title}`} disabled={busy} /></div>
                </Tooltip>
              </label>
              <label className="block space-y-1">
                <span className="text-xs block" style={LABEL_STYLE}>What it involves</span>
                <Tooltip text="What the step involves, in your own words: the work, who does it, what it needs. It saves when you click away and is copied into the task if you send the step to Tasks. The microphone lets you dictate it.">
                  <div className="w-full">
                    <VoiceInput type="textarea" rows={3} append value={stepNotes} onChange={setStepNotes} label={`What ${st.title} involves`} disabled={busy}
                      placeholder="The work, who does it, what it needs" onBlur={() => saveNotes(st)} />
                  </div>
                </Tooltip>
              </label>
              {!isGroup && (
                <div className="space-y-1">
                  <span className="text-xs block" style={LABEL_STYLE}>Starts</span>
                  {st.startDate || pinning ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Tooltip text={st.startDate ? 'This step is pinned to this day: it stays here even if the steps it waits on move.' : 'Choose the day to pin the step to.'}>
                        <input type="date" value={st.startDate || pinning || ''} disabled={busy}
                          onChange={(e) => { if (!e.target.value) return; if (st.startDate) saveStep(st.id, { startDate: e.target.value }); else setPinning(e.target.value); }}
                          aria-label={`Pinned start of ${st.title}`} className={FIELD} style={{ ...FIELD_STYLE, ...(at.conflict ? { borderColor: '#f59e0b' } : {}) }} />
                      </Tooltip>
                      {!st.startDate && (
                        <Tooltip text="Pin the step to the day in the box.">
                          <button type="button" onClick={async () => { if (await saveStep(st.id, { startDate: pinning })) setPinning(false); }} disabled={busy || !pinning} className={BTN} style={BTN_STYLE}>{getIcon('pin', { size: 12 })} Pin</button>
                        </Tooltip>
                      )}
                      {st.startDate ? (
                        <>
                          <span className="inline-flex items-center gap-1 text-xs" style={LABEL_STYLE}>{getIcon('pin', { size: 12 })} Pinned</span>
                          <Tooltip text="Unpin: let the step start as soon as the steps it waits on are done.">
                            <button type="button" onClick={() => saveStep(st.id, { startDate: null })} disabled={busy} className={BTN} style={BTN_STYLE} aria-label={`Unpin ${st.title}`}>Unpin</button>
                          </Tooltip>
                        </>
                      ) : (
                        <Tooltip text="Keep it automatic: do not pin a date.">
                          <button type="button" onClick={() => setPinning(false)} className={BTN} style={BTN_STYLE}>Cancel</button>
                        </Tooltip>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm" style={{ color: 'var(--color-text)' }}>
                        {at.start ? <>Starts automatically: <strong>{fmtDay(at.start)}</strong>{at.after != null && nameOf[at.after] ? `, after ${nameOf[at.after]}` : ', at the start of the plan'}</> : 'Starts automatically once the plan has a start date.'}
                      </span>
                      <Tooltip text="Hold this step on a day you choose, whatever the steps it waits on do. You can unpin it again.">
                        <button type="button" onClick={() => setPinning(at.start || plan.startDate || new Date().toISOString().slice(0, 10))} disabled={busy} className={BTN} style={BTN_STYLE}>{getIcon('pin', { size: 12 })} Pin to a date</button>
                      </Tooltip>
                    </div>
                  )}
                  {at.conflict && (
                    <p className="flex items-start gap-2 rounded-lg px-3 py-2 text-xs" role="note" style={{ background: 'color-mix(in srgb, #f59e0b 14%, transparent)', color: 'var(--color-text)' }}>
                      <span style={{ color: '#b45309' }}>{getIcon('alert-triangle', { size: 13 })}</span><span>{clashText(st.id)}</span>
                    </p>
                  )}
                </div>
              )}
              {!isGroup && (
                <div className="flex flex-wrap items-end gap-4">
                  {!st.isMilestone && (
                    <label className="space-y-1 block">
                      <span className="text-xs block" style={LABEL_STYLE}>Working days{st.estimate ? ` (estimate${st.estimate.low && st.estimate.high ? `, ${st.estimate.low}–${st.estimate.high}` : ''}: change it to make it yours)` : ''}</span>
                      <Tooltip text="Working days this step takes.">
                        <input type="number" min="1" max="3650" defaultValue={st.durationDays} key={`${st.id}-${st.durationDays}`} disabled={busy}
                          onBlur={(e) => { const n = Number(e.target.value); if (n >= 1 && n !== st.durationDays) saveStep(st.id, { durationDays: n }); else e.target.value = st.durationDays; }}
                          aria-label={`Days for ${st.title}`} className={`${FIELD} w-24`} style={FIELD_STYLE} />
                      </Tooltip>
                    </label>
                  )}
                  <Tooltip text={st.isMilestone ? 'Make this a normal step again.' : 'Make this a milestone: a point in time with no length, shown as a diamond.'}>
                    <label className="inline-flex items-center gap-1.5 text-sm pb-1.5" style={{ color: 'var(--color-text)' }}>
                      <input type="checkbox" checked={!!st.isMilestone} disabled={busy} onChange={() => saveStep(st.id, { isMilestone: !st.isMilestone, ...(st.isMilestone ? { durationDays: 1 } : {}) })} /> Milestone
                    </label>
                  </Tooltip>
                </div>
              )}
              <div className="space-y-1">
                <span className="text-xs block" style={LABEL_STYLE}>Group</span>
                <div className="flex flex-wrap items-center gap-2">
                  <Tooltip text="Put this step inside a group (it goes at the end of the group), or take it out. A step with links cannot hold sub-steps, so it is not offered. The dates do not change.">
                    <select value={st.parentStepId ?? ''} disabled={busy} aria-label={`Group of ${st.title}`} className={FIELD} style={FIELD_STYLE}
                      onChange={(e) => {
                        const target = e.target.value === '' ? null : Number(e.target.value);
                        const old = st.parentStepId;
                        const empties = old != null && steps.filter((x) => x.parentStepId === old).length === 1 ? nameOf[old] : null;
                        if (empties) setRegroup({ stepId: st.id, parentStepId: target, empties });
                        else moveStep(st.id, { parentStepId: target, index: 999 }, true);
                      }}>
                      <option value="">Not in a group</option>
                      {groupChoices(st, steps, deps).map((g) => <option key={g.id} value={g.id}>{g.title}{g.isGroup ? '' : ' (becomes a group)'}</option>)}
                    </select>
                  </Tooltip>
                  {regroup && regroup.stepId === st.id && (
                    <span className="flex flex-wrap items-center gap-2 text-xs" role="alert" style={{ color: 'var(--color-text)' }}>
                      "{regroup.empties}" will have no sub-steps left and becomes a 1-day step. Move it?
                      <Tooltip text="Yes, move it."><button type="button" onClick={() => { const r = regroup; setRegroup(null); moveStep(r.stepId, { parentStepId: r.parentStepId, index: 999 }, true); }} className={BTN} style={BTN_STYLE}>Yes</button></Tooltip>
                      <Tooltip text="No, leave it where it is."><button type="button" onClick={() => setRegroup(null)} className={BTN} style={BTN_STYLE}>No</button></Tooltip>
                    </span>
                  )}
                </div>
              </div>
              {!isGroup && (
                <div className="space-y-1">
                  <span className="text-xs block" style={LABEL_STYLE}>Waits on</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {myDeps.length === 0 && <span className="text-sm" style={LABEL_STYLE}>Nothing: it starts on the plan's start.</span>}
                    {myDeps.map((d) => (
                      <span key={d.blockedByStepId} className="inline-flex items-center gap-1 pl-2.5 pr-1 py-0.5 rounded-full text-xs border" style={BTN_STYLE}>
                        <span className="truncate max-w-[180px]">{nameOf[d.blockedByStepId]}</span>
                        <Tooltip text="Extra working days to wait after that step ends (drying, approval, delivery). A negative number is a lead: this step starts that many working days before it ends. Saves when you click away.">
                          <span className="inline-flex items-center gap-0.5" style={LABEL_STYLE}>+
                            <input type="number" min="-120" max="120" defaultValue={d.lagDays || 0} key={`${d.blockedByStepId}-${d.lagDays || 0}`} disabled={busy}
                              onBlur={(e) => { const n = Number(e.target.value); if (Number.isInteger(n) && n !== (d.lagDays || 0)) setLag(st.id, d.blockedByStepId, n); else e.target.value = d.lagDays || 0; }}
                              aria-label={`Lag after ${nameOf[d.blockedByStepId]}, in working days`} className="w-12 px-1 py-0.5 rounded border text-xs" style={FIELD_STYLE} />d
                          </span>
                        </Tooltip>
                        <Tooltip text={`Stop waiting on "${nameOf[d.blockedByStepId]}".`}>
                          <button type="button" onClick={() => removeDep(st.id, d.blockedByStepId)} disabled={busy} className="inline-flex items-center justify-center w-5 h-5 rounded-full transition-opacity duration-200 hover:opacity-60"
                            aria-label={`Stop waiting on ${nameOf[d.blockedByStepId]}`}>{getIcon('x', { size: 10 })}</button>
                        </Tooltip>
                      </span>
                    ))}
                    {options.length > 0 && (
                      <Tooltip text="Choose a step that must finish before this one can start.">
                        <select value="" onChange={(e) => { if (e.target.value) addDep(st.id, Number(e.target.value)); }} disabled={busy} aria-label={`Add a step that ${st.title} waits on`} className={FIELD} style={FIELD_STYLE}>
                          <option value="">+ wait on</option>
                          {options.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                        </select>
                      </Tooltip>
                    )}
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 pt-3 border-t" style={{ borderColor: 'var(--color-border)' }}>
                <Tooltip text="Add a sub-step inside this step. The step then spans its sub-steps.">
                  <button type="button" onClick={() => setAddingUnder(addingUnder === st.id ? null : st.id)} disabled={busy || myDeps.length > 0 || deps.some((d) => d.blockedByStepId === st.id)} className={BTN} style={BTN_STYLE}>{getIcon('plus', { size: 13 })} Add a sub-step</button>
                </Tooltip>
                {!isGroup && !st.isMilestone && (
                  <Tooltip text="Split this step in two: the first part keeps what it waits on, the second takes what waits on it and waits on the first. You choose how the days are shared.">
                    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={async () => { if (await saveNotes(st)) { setSplitting(st); setEditingId(null); } }} disabled={busy} className={BTN} style={BTN_STYLE}>{getIcon('scissors', { size: 13 })} Split</button>
                  </Tooltip>
                )}
                {!plan.isTemplate && <Tooltip text={tasks[st.id] ? 'This step is a task in Tasks. Open Tasks to see it. Ticking or reopening the task there gives this step the same status; other changes to the step are not copied to the task.' : 'Make a task for this step (and its sub-steps) in Tasks. It is a copy: its last day becomes the due date and its days the estimate.'}>
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={async () => { if (tasks[st.id]) { navigate('/tasks'); return; } if (await saveNotes(st)) sendToTasks({ stepIds: subtree(st.id) }); }} disabled={busy} className={BTN} style={{ ...BTN_STYLE, ...(tasks[st.id] ? { color: 'var(--color-primary)' } : {}) }}>
                    {getIcon('list-checks', { size: 13 })} {tasks[st.id] ? 'In Tasks: open' : 'Send to Tasks'}
                  </button>
                </Tooltip>}
              </div>
              {addingUnder === st.id && (
                <AddStep parentStepId={st.id} steps={steps} busy={busy} onAdd={addStep} onCancel={() => setAddingUnder(null)} />
              )}
            </div>
          </Dialog>
        );
      })()}

      {saveTplOpen && (
        <SaveTemplateDialog plan={plan} busy={busy} onClose={() => setSaveTplOpen(false)}
          onSave={async (body) => {
            setBusy(true);
            try {
              const res = await api.post(`/api/plans/${id}/save-as-template`, body);
              const out = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(out.error || 'The template could not be saved. Try again.');
              setSaveTplOpen(false);
              addToast('Saved as a template.', 'success', 10000, { label: 'Open it', href: `/plans/${out.templateId}` });
              onChanged?.();
            } catch (err) { addToast(err.message, 'error'); } finally { setBusy(false); }
          }} />
      )}
      {splitting && (
        <SplitDialog step={splitting} inTasks={!!tasks[splitting.id]} busy={busy} onClose={() => setSplitting(null)}
          onSplit={async (body) => { if (await editWithUndo(`/steps/${splitting.id}/split`, body, `"${splitting.title}" split in two.`)) setSplitting(null); }} />
      )}
      {joining && (
        <JoinDialog steps={steps.filter((x) => selected.includes(x.id))} deps={deps} tasks={tasks} busy={busy} onClose={() => setJoining(false)}
          onJoin={async (body) => { if (await editWithUndo('/steps/join', { ...body, stepIds: selected }, `${selected.length} steps joined.`)) { setJoining(false); setSelecting(false); setSelected([]); } }} />
      )}
    </div>
  );
}

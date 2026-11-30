import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../utils/apiClient';
import { useIcon } from '../../providers/IconProvider';
import useToastStore from '../../store/toastStore';
import useProcessingStore from '../../store/processingStore';
import Tooltip from '../../components/Tooltip';
import Skeleton from '../../components/Skeleton';
import { VoiceInput } from '../../components/voiceInput/VoiceInput';
import PlanClientPicker, { useClientOptions } from './PlanClientPicker';
import { fmtDay, setTicked, relinkUnticked, splitDraftStep, joinDraftSteps, draftGroups, splitDefault } from './planLogic.mjs';

const BTN = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs border transition-opacity duration-200 hover:opacity-60 disabled:opacity-40';
const BTN_STYLE = { borderColor: 'var(--color-border)', color: 'var(--color-text)', background: 'var(--color-surface)' };
const PRIMARY = 'inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium transition-opacity duration-200 hover:opacity-70 disabled:opacity-40';
const PRIMARY_STYLE = { background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)' };
const FIELD = 'px-3 py-2 rounded-xl border text-sm';
const FIELD_STYLE = { borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' };
const LABEL_STYLE = { color: 'var(--color-muted)' };
const SHORT_BRIEF = 60;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const CONF = { high: 'fairly sure', medium: 'a reasonable guess', low: 'a rough guess', typical: 'a typical length' };

/**
 * Draft with AI (docs/plans.md "Draft with AI"): the brief (with files), the AI's questions, then the review of the proposed steps. Nothing is
 * written to a plan until Create plan. The AI only drafts steps: it never sends to Tasks, invoices or links tickets.
 */
export default function DraftPage({ draftId, templates = [] }) {
  const getIcon = useIcon();
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const { startProcessing, stopProcessing } = useProcessingStore();
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const res = await api.get(`/api/plans/drafts/${draftId}`);
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'That draft could not be opened.');
      setDraft(out.draft);
    } catch (err) { setError(err.message); }
  }, [draftId]);
  useEffect(() => { load(); }, [load]);

  const save = async (body) => {
    const res = await api.put(`/api/plans/drafts/${draftId}`, body);
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || 'That could not be saved.');
    setDraft(out.draft);
    return out.draft;
  };
  // an AI step: the blocking overlay while it runs, the draft as it comes back
  const runAi = async (path, body, label, detail) => {
    startProcessing(label, detail);
    try {
      const res = await api.post(`/api/plans/drafts/${draftId}/${path}`, body);
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'The AI step did not work. Try again.');
      setDraft(out.draft);
      return out.draft;
    } catch (err) { addToast(err.message, 'error'); return null; } finally { stopProcessing(); }
  };
  const discard = async () => {
    await api.delete(`/api/plans/drafts/${draftId}`).catch(() => {});
    navigate('/plans?view=start');
  };

  if (error) return <div className="p-6 space-y-3"><p className="text-sm" role="alert" style={{ color: 'var(--color-text)' }}>{error}</p><button type="button" onClick={() => navigate('/plans?view=start')} className={BTN} style={BTN_STYLE}>{getIcon('arrow-left', { size: 13 })} Back to Plans</button></div>;
  if (!draft) return <div className="p-6 space-y-4"><Skeleton className="h-28" label="Loading the draft" /></div>;

  const stage = draft.stage;
  const steps = ['brief', 'questions', 'review'];
  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1700px]" data-tour="plans-draft">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold" style={{ color: 'var(--color-text)' }}>{getIcon('sparkles', { size: 16 })} Draft with AI</h2>
        <ol className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="Where you are">
          {['Brief', 'Questions', 'Review'].map((l, i) => (
            <li key={l} className="px-2.5 py-1 rounded-full border" style={{ borderColor: steps.indexOf(stage) === i ? 'var(--color-primary)' : 'var(--color-border)', color: steps.indexOf(stage) === i ? 'var(--color-primary)' : 'var(--color-muted)' }}>{i + 1}. {l}</li>
          ))}
        </ol>
        <span className="flex-1" />
        <Tooltip text="Delete this draft and its files. Nothing has been added to your plans."><button type="button" onClick={discard} className={BTN} style={BTN_STYLE}>{getIcon('trash', { size: 12 })} Discard draft</button></Tooltip>
      </div>
      <p className="text-xs" style={LABEL_STYLE}>The AI only drafts steps for you to check. Nothing is added to your plans until you press Create plan, and it never sends anything to Tasks. Unused drafts are removed after 30 days.</p>
      {stage === 'brief' && <BriefStage draft={draft} templates={templates} save={save} setDraft={setDraft} runAi={runAi} />}
      {stage === 'questions' && <QuestionsStage draft={draft} save={save} runAi={runAi} />}
      {stage === 'review' && <ReviewStage draft={draft} save={save} runAi={runAi} />}
    </div>
  );
}

/** The brief: name, dates, holidays, client work, an optional template to adapt, the outline and its files (each with Send to AI). */
function BriefStage({ draft, templates, save, setDraft, runAi }) {
  const getIcon = useIcon();
  const addToast = useToastStore((s) => s.addToast);
  const options = useClientOptions();
  const s0 = draft.setup || {};
  const [title, setTitle] = useState(s0.title || '');
  const [startDate, setStartDate] = useState(s0.startDate || '');
  const [targetEndDate, setTargetEndDate] = useState(s0.targetEndDate || '');
  const [holidays, setHolidays] = useState(s0.holidays || 'qld');
  const [clientWork, setClientWork] = useState(!!s0.clientWork);
  const [link, setLink] = useState({ clientId: s0.clientId || null, clientProjectId: s0.clientProjectId || null });
  const [templateId, setTemplateId] = useState(s0.templateId ? String(s0.templateId) : '');
  const [brief, setBrief] = useState(draft.brief || '');
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);
  const setup = { title, startDate: startDate || null, targetEndDate: targetEndDate || null, holidays, clientWork, clientId: link.clientId, clientProjectId: link.clientProjectId, templateId: templateId ? Number(templateId) : null };
  const short = brief.trim().length < SHORT_BRIEF;

  const upload = async (file) => {
    if (!file) return;
    setUploading(true);
    try {
      await save({ setup, brief });
      const fd = new FormData(); fd.append('file', file);
      const res = await api.postForm(`/api/plans/drafts/${draft.id}/files`, fd);
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'The file could not be added.');
      setDraft(out.draft);
    } catch (err) { addToast(err.message, 'error'); } finally { setUploading(false); if (fileRef.current) fileRef.current.value = ''; }
  };
  const removeFile = async (f) => {
    const res = await api.delete(`/api/plans/drafts/${draft.id}/files/${f.attachmentId}`);
    const out = await res.json().catch(() => ({}));
    if (res.ok) setDraft(out.draft); else addToast(out.error || 'It could not be removed.', 'error');
  };
  const tick = async (f, on) => { try { await save({ fileTicks: { [f.attachmentId]: on } }); } catch (err) { addToast(err.message, 'error'); } };
  const next = async () => {
    try { await save({ setup, brief }); } catch (err) { addToast(err.message, 'error'); return; }
    const d = await runAi('questions', {}, 'The AI is reading your brief…', 'It reads the outline and the files you ticked, then asks a few questions. This takes up to a minute.');
    if (d && (!d.questions || !d.questions.length)) await runAi('draft', {}, 'Drafting the steps…', 'It had no questions, so it is drafting the plan now.');
  };
  const dateField = (label, value, set, tip) => (
    <label className="space-y-1 block">
      <span className="text-xs block" style={LABEL_STYLE}>{label}</span>
      <span className="flex items-center gap-2">
        <Tooltip text={tip}><input type="date" value={value} onChange={(e) => set(e.target.value)} className={FIELD} style={FIELD_STYLE} aria-label={label} /></Tooltip>
        <Tooltip text={`Set ${label} to today.`}><button type="button" onClick={() => set(today())} className={BTN} style={BTN_STYLE}>Use today</button></Tooltip>
      </span>
    </label>
  );
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="space-y-4">
        <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>Plan name</span>
          <Tooltip text="What the plan is for. You can change it before you create it. The microphone lets you say it."><div className="w-full"><VoiceInput value={title} onChange={setTitle} placeholder="Deck for the Browns" label="Plan name" /></div></Tooltip></label>
        <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>Project outline</span>
          <Tooltip text="Say what the work is: the scope, who is involved, anything that must happen first, deadlines, outside waits such as council or a client sign-off. A paragraph or two is plenty. The microphone lets you dictate it. You can paste an email here too.">
            <div className="w-full"><VoiceInput type="textarea" rows={9} append value={brief} onChange={setBrief} label="Project outline" placeholder="Build a timber deck at the back of the Browns' house in Brisbane, about 6 m by 4 m, 1.2 m off the ground. Council approval is likely. They want it finished before Christmas." /></div>
          </Tooltip></label>
        {short && <p className="text-xs flex items-center gap-1.5" style={{ color: '#b45309' }}>{getIcon('alert-triangle', { size: 12 })} That is short for the AI: add a sentence about the scope and the timing.</p>}
        <div className="flex flex-wrap gap-4">
          {dateField('Start', startDate, setStartDate, 'The first day of work, if you know it. If not, the AI asks.')}
          {dateField('Finish by', targetEndDate, setTargetEndDate, 'The date it must be done by, if there is one. Plans checks whether the steps fit.')}
        </div>
        <div className="flex flex-wrap gap-4">
          <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>Public holidays</span>
            <Tooltip text="Days that are not worked when the dates are worked out."><select value={holidays} onChange={(e) => setHolidays(e.target.value)} className={FIELD} style={FIELD_STYLE}>
              <option value="qld">Queensland</option><option value="qld-ekka">Queensland and Brisbane Ekka</option><option value="none">None</option></select></Tooltip></label>
          {templates.length > 0 && (
            <label className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>Start from a template (optional)</span>
              <Tooltip text="The AI adapts one of your templates to this brief instead of starting from nothing: it keeps what fits and changes or drops the rest."><select value={templateId} onChange={(e) => setTemplateId(e.target.value)} className={FIELD} style={FIELD_STYLE} aria-label="Template to adapt">
                <option value="">None: draft from the brief</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select></Tooltip></label>
          )}
        </div>
        {options.available !== false && (
          <div className="space-y-3 rounded-2xl border p-4" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
            <Tooltip text="Switch on when the plan is work for a client: it is filed under that client. The client is then required.">
              <label className="inline-flex items-center gap-2 text-sm font-medium cursor-pointer" style={{ color: 'var(--color-text)' }}><input type="checkbox" checked={clientWork} onChange={(e) => setClientWork(e.target.checked)} /> This is client work</label>
            </Tooltip>
            {clientWork && <div className="flex flex-wrap gap-3"><PlanClientPicker clientId={link.clientId} clientProjectId={link.clientProjectId} onChange={(fields) => setLink((l) => ({ ...l, ...fields }))} /></div>}
          </div>
        )}
      </div>
      <div className="space-y-3">
        <div className="rounded-2xl border p-4 space-y-3" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Files</h3>
            <span className="text-xs" style={LABEL_STYLE}>{(draft.files || []).length} of 8</span>
            <span className="flex-1" />
            <Tooltip text="Add a PDF, Word, Excel or PowerPoint file, a text file or a picture (such as a drawing). Up to 8 files, 15 MB each, 40 MB in all.">
              <label className={`${BTN} cursor-pointer`} style={BTN_STYLE}>{getIcon('paperclip', { size: 12 })} {uploading ? 'Adding…' : 'Add a file'}
                <input ref={fileRef} type="file" className="hidden" disabled={uploading} onChange={(e) => upload(e.target.files?.[0])} accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.md,.csv,.json,.jpg,.jpeg,.png,.gif,.webp" /></label>
            </Tooltip>
          </div>
          {(draft.files || []).length === 0 ? <p className="text-xs" style={LABEL_STYLE}>None. Drawings, a scope document or an email saved as a PDF help the AI.</p> : (
            <ul className="space-y-2">
              {draft.files.map((f) => (
                <li key={f.attachmentId} className="text-sm space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium truncate max-w-[240px]" style={{ color: 'var(--color-text)' }}>{f.filename}</span>
                    <Tooltip text="Ticked: the file goes to the AI with the brief. Untick a file with private details you do not want sent."><label className="inline-flex items-center gap-1 text-xs" style={{ color: 'var(--color-text)' }}><input type="checkbox" checked={f.sendToAi !== false} onChange={(e) => tick(f, e.target.checked)} /> Send to AI</label></Tooltip>
                    <Tooltip text="Remove this file from the brief."><button type="button" onClick={() => removeFile(f)} className="transition-opacity duration-200 hover:opacity-60" style={LABEL_STYLE} aria-label={`Remove ${f.filename}`}>{getIcon('x', { size: 12 })}</button></Tooltip>
                  </div>
                  <p className="text-xs" style={LABEL_STYLE}>{f.status}</p>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs" style={LABEL_STYLE}>Your brief and the files you tick are sent to the AI to draft the plan.</p>
        </div>
        <Tooltip text="Save the brief and let the AI read it. It asks a few questions next (you can skip any), then drafts the steps.">
          <button type="button" onClick={next} disabled={!brief.trim()} className={PRIMARY} style={PRIMARY_STYLE}>{getIcon('sparkles', { size: 14 })} Ask the AI's questions</button>
        </Tooltip>
      </div>
    </div>
  );
}

/** The AI's questions: options, an answer of your own, or "use your best guess"; a dates question has two date boxes. */
function QuestionsStage({ draft, save, runAi }) {
  const getIcon = useIcon();
  const [answers, setAnswers] = useState(draft.answers || {});
  const set = (id, v) => setAnswers((a) => ({ ...a, [id]: { ...(a[id] || {}), ...v } }));
  const draftIt = () => runAi('draft', { answers }, 'Drafting the steps…', 'The AI drafts the steps, their lengths and links from your brief and answers. This takes up to a minute.');
  return (
    <div className="space-y-4 max-w-3xl">
      <p className="text-sm" style={{ color: 'var(--color-text)' }}>A few questions before the AI drafts the plan. Skip any with Use your best guess: it then says what it assumed.</p>
      {(draft.questions || []).map((q, i) => {
        const a = answers[q.id] || {};
        return (
          <fieldset key={q.id} className="rounded-2xl border p-4 space-y-2" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)', opacity: a.skipped ? 0.6 : 1 }}>
            <legend className="sr-only">{q.text}</legend>
            <p className="text-sm font-medium" style={{ color: 'var(--color-text)' }}>{i + 1}. {q.text}</p>
            {q.why && <p className="text-xs" style={LABEL_STYLE}>{q.why}</p>}
            {q.kind === 'dates' ? (
              <div className="flex flex-wrap gap-4">
                {[['startDate', 'Start'], ['targetEndDate', 'Finish by']].map(([k, l]) => (
                  <label key={k} className="space-y-1 block"><span className="text-xs block" style={LABEL_STYLE}>{l}</span>
                    <span className="flex items-center gap-2">
                      <input type="date" value={a[k] || ''} onChange={(e) => set(q.id, { [k]: e.target.value, skipped: false })} className={FIELD} style={FIELD_STYLE} aria-label={l} />
                      <Tooltip text={`Set ${l} to today.`}><button type="button" onClick={() => set(q.id, { [k]: today(), skipped: false })} className={BTN} style={BTN_STYLE}>Use today</button></Tooltip>
                    </span></label>
                ))}
              </div>
            ) : (
              <div className="space-y-1.5">
                {(q.options || []).map((o) => (
                  <label key={o} className="flex items-center gap-2 text-sm" style={{ color: 'var(--color-text)' }}><input type="radio" name={q.id} checked={a.choice === o} onChange={() => set(q.id, { choice: o, skipped: false })} /> {o}</label>
                ))}
                <Tooltip text="Your own answer, in your words (with or instead of a choice above). The microphone lets you say it.">
                  <div className="w-full"><VoiceInput value={a.text || ''} onChange={(v) => set(q.id, { text: v, skipped: false })} placeholder={q.options?.length ? 'Or say it in your own words' : 'Your answer'} label={`Answer to ${q.text}`} /></div>
                </Tooltip>
              </div>
            )}
            <Tooltip text="Let the AI decide. It lists what it assumed so you can check it.">
              <label className="inline-flex items-center gap-2 text-xs" style={{ color: 'var(--color-text)' }}><input type="checkbox" checked={!!a.skipped} onChange={(e) => set(q.id, { skipped: e.target.checked })} /> Use your best guess</label>
            </Tooltip>
          </fieldset>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Tooltip text="Go back and change the brief or its files."><button type="button" onClick={() => save({ answers, stage: 'brief' }).catch(() => {})} className={BTN} style={BTN_STYLE}>{getIcon('arrow-left', { size: 12 })} Back to the brief</button></Tooltip>
        <Tooltip text="Draft the steps from the brief and these answers."><button type="button" onClick={draftIt} className={PRIMARY} style={PRIMARY_STYLE}>{getIcon('sparkles', { size: 14 })} Draft the plan</button></Tooltip>
      </div>
    </div>
  );
}

/** The review: a ticked checklist like the steps table, editing, join and split, relinking, the assumptions, a live finish line, and Create plan. */
function ReviewStage({ draft, save, runAi }) {
  const getIcon = useIcon();
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const p0 = draft.proposal || { steps: [], deps: [] };
  const [steps, setSteps] = useState(p0.steps || []);
  const [deps, setDeps] = useState(p0.deps || []);
  const [lagEdits, setLagEdits] = useState(p0.lagEdits || {});
  const [assumptions] = useState(p0.assumptions || []);
  const [title, setTitle] = useState(draft.setup?.title || '');
  const [preview, setPreview] = useState(null);
  const [chosen, setChosen] = useState([]);
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);
  useEffect(() => { setSteps(p0.steps || []); setDeps(p0.deps || []); setLagEdits(p0.lagEdits || {}); }, [draft.proposal]); // eslint-disable-line react-hooks/exhaustive-deps

  const nameOf = useMemo(() => Object.fromEntries(steps.map((x) => [x.ref, x.title])), [steps]);
  const groups = useMemo(() => draftGroups(steps.filter((x) => x.ticked !== false)), [steps]);
  const relinked = useMemo(() => relinkUnticked(steps, deps, lagEdits, nameOf), [steps, deps, lagEdits, nameOf]);
  const kept = useMemo(() => steps.filter((x) => x.ticked !== false).map((x) => ({ ...x, parentRef: x.parentRef != null && steps.find((p) => p.ref === x.parentRef)?.ticked !== false ? x.parentRef : null })), [steps]);
  const emptyGroups = steps.filter((x) => x.ticked !== false && draftGroups(steps).has(x.ref) && !groups.has(x.ref));

  // the live finish line (the server's rules) and the saved draft follow every change
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      api.put(`/api/plans/drafts/${draft.id}`, { proposal: { steps, deps, lagEdits } }).catch(() => {});
      if (!kept.length) { setPreview(null); return; }
      try {
        const res = await api.post(`/api/plans/drafts/${draft.id}/preview`, { steps: kept, deps: relinked.deps });
        const out = await res.json().catch(() => ({}));
        if (!cancelled) setPreview(res.ok ? out : { error: out.error });
      } catch (_) { /* the line just waits */ }
    }, 400);
    return () => { cancelled = true; clearTimeout(t); };
  }, [steps, deps, lagEdits]); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (ref, fields) => setSteps((all) => all.map((x) => (x.ref === ref ? { ...x, ...fields } : x)));
  const create = async () => {
    setCreating(true);
    try {
      const res = await api.post(`/api/plans/drafts/${draft.id}/create`, { title: title.trim() || undefined, steps: kept, deps: relinked.deps, assumptions });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'The plan could not be created.');
      navigate(`/plans/${out.plan.id}`);
    } catch (err) { addToast(err.message, 'error'); setCreating(false); }
  };
  const doJoin = () => {
    const r = joinDraftSteps(steps, deps, chosen);
    if (r.error) { addToast(r.error, 'error'); return; }
    setSteps(r.steps); setDeps(r.deps); setChosen([]);
  };
  const doSplit = (x) => { const d = splitDefault(x.days || 1); const r = splitDraftStep(steps, deps, x.ref, d.first, d.second); setSteps(r.steps); setDeps(r.deps); };
  const fileIssues = (draft.files || []).filter((f) => /^(Could not|Not sent|Not read|Read in part)/.test(f.status || ''));
  const order = [];
  const walk = (pid, depth) => { for (const x of steps.filter((k) => (k.parentRef ?? null) === pid)) { order.push({ x, depth }); walk(x.ref, depth + 1); } };
  walk(null, 0);
  const keptCount = kept.length;

  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-10 rounded-2xl border p-4 flex flex-wrap items-center gap-3 text-sm" role="status" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text)' }}>
        <span>{keptCount} of {steps.length} steps kept.</span>
        {!preview ? <span style={LABEL_STYLE}>Working out the dates…</span> : preview.error ? <span style={{ color: '#b45309' }}>{preview.error}</span>
          : !preview.projectEnd ? <span style={LABEL_STYLE}>Add a start or finish date to see when it finishes{preview.suggestedStart ? `: start ${fmtDay(preview.suggestedStart)} to finish on time` : ''}.</span>
            : <span>Finishes <strong>{fmtDay(preview.projectEnd)}</strong> ({preview.workDays} working days{preview.projectStart ? ` from ${fmtDay(preview.projectStart)}` : ''}){preview.fit ? (preview.fit.fits ? <span style={{ color: '#15803d' }}>, fits the finish date</span> : <span style={{ color: '#b45309' }}>, over the finish date by {preview.fit.overByWorkDays} working {preview.fit.overByWorkDays === 1 ? 'day' : 'days'}</span>) : ''}.</span>}
        <span className="text-xs" style={LABEL_STYLE}>Lengths are the AI's estimates.</span>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]">
        <div className="space-y-3 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex-1 min-w-[220px]"><span className="sr-only">Plan name</span>
              <Tooltip text="The plan's name. The microphone lets you say it."><div className="w-full"><VoiceInput value={title} onChange={setTitle} placeholder="Plan name" label="Plan name" /></div></Tooltip></label>
            <Tooltip text={chosen.length < 2 ? 'Tick two or more boxes in the Join column, then join them into one step.' : 'Join the chosen steps: steps one after another add their days, side by side keep the longest.'}>
              <button type="button" onClick={doJoin} disabled={chosen.length < 2} className={BTN} style={BTN_STYLE}>{getIcon('combine', { size: 12 })} Join {chosen.length || ''}</button>
            </Tooltip>
          </div>
          <div className="overflow-x-auto">
            <div className="min-w-[860px]">
              <div className="grid grid-cols-[40px_minmax(240px,3fr)_150px_minmax(160px,1.5fr)_90px] gap-3 px-3 py-2 text-xs uppercase tracking-wide border-b" style={{ ...LABEL_STYLE, borderColor: 'var(--color-border)' }}>
                <span>Keep</span><span>Step and what it involves</span><span>Length (estimate)</span><span>Waits on</span><span className="text-right">Join · split</span>
              </div>
              {order.map(({ x, depth }) => {
                const isGroup = draftGroups(steps).has(x.ref);
                const myDeps = relinked.deps.filter((d) => d.stepRef === x.ref);
                const off = x.ticked === false;
                return (
                  <div key={x.ref} className="grid grid-cols-[40px_minmax(240px,3fr)_150px_minmax(160px,1.5fr)_90px] gap-3 px-3 py-2.5 border-b items-start" style={{ borderColor: 'var(--color-border)', opacity: off ? 0.45 : 1 }}>
                    <Tooltip text={isGroup ? 'Untick to leave out this group and everything in it.' : 'Untick to leave this step out. Steps that waited on it then wait on what it waited on, with the waits added up.'}>
                      <input type="checkbox" checked={!off} onChange={(e) => setSteps((all) => setTicked(all, x.ref, e.target.checked))} aria-label={`Keep ${x.title}`} className="mt-2" />
                    </Tooltip>
                    <div className="min-w-0 space-y-1" style={{ paddingLeft: depth * 18 }}>
                      <div className="flex items-center gap-2">
                        {x.isMilestone && <span style={{ color: 'var(--color-primary)' }} aria-label="Milestone">◇</span>}
                        <input value={x.title} onChange={(e) => edit(x.ref, { title: e.target.value })} disabled={off} aria-label={`Name of ${x.title}`} className={`${FIELD} py-1 w-full font-medium`} style={FIELD_STYLE} />
                      </div>
                      {isGroup ? <p className="text-xs" style={LABEL_STYLE}>Group: its length comes from its steps.</p> : (
                        <textarea value={x.involves || ''} onChange={(e) => edit(x.ref, { involves: e.target.value })} disabled={off} rows={2} aria-label={`What ${x.title} involves`} className={`${FIELD} py-1 w-full text-xs`} style={FIELD_STYLE} placeholder="What it involves" />
                      )}
                      {x.reasoning && !isGroup && <p className="text-xs" style={LABEL_STYLE}>{getIcon('sparkles', { size: 10 })} {x.reasoning}</p>}
                    </div>
                    <div className="text-sm space-y-1" style={{ color: 'var(--color-text)' }}>
                      {isGroup ? <span style={LABEL_STYLE}>—</span> : x.isMilestone ? <span>Milestone (no days)</span> : (
                        <>
                          <Tooltip text={`The AI's estimate${x.low && x.high ? `: ${x.low} to ${x.high} working days, it used ${x.days}` : ''} (${CONF[x.confidence] || 'a guess'}). Change it if you know better.`}>
                            <span className="flex items-center gap-1">≈<input type="number" min="1" max="250" value={x.days} disabled={off} onChange={(e) => edit(x.ref, { days: Math.max(1, Math.min(250, Number(e.target.value) || 1)) })} aria-label={`Days for ${x.title}`} className={`${FIELD} py-1 w-16`} style={FIELD_STYLE} /> days</span>
                          </Tooltip>
                          {x.low && x.high && x.low !== x.high && <p className="text-xs" style={{ color: x.confidence === 'low' ? '#b45309' : 'var(--color-muted)' }}>{x.low}–{x.high} days, used {x.days}{x.confidence === 'low' ? ' (unsure)' : ''}</p>}
                        </>
                      )}
                    </div>
                    <div className="text-xs space-y-1" style={{ color: 'var(--color-text)' }}>
                      {isGroup ? <span style={LABEL_STYLE}>Its steps carry the links.</span> : (
                        <>
                          {myDeps.length === 0 ? <span style={LABEL_STYLE}>Nothing: starts with the plan.</span> : myDeps.map((d) => (
                            <span key={d.blockedByRef} className="inline-flex items-center gap-1 mr-1 mb-1 px-2 py-0.5 rounded-full border" style={BTN_STYLE}>
                              {nameOf[d.blockedByRef]}{d.lagDays ? ` ${d.lagDays > 0 ? '+' : ''}${d.lagDays}` : ''}
                              {!off && <Tooltip text="Stop waiting on this step."><button type="button" onClick={() => setDeps((all) => all.filter((e) => !(e.stepRef === x.ref && e.blockedByRef === d.blockedByRef)))} aria-label={`Stop ${x.title} waiting on ${nameOf[d.blockedByRef]}`}>{getIcon('x', { size: 9 })}</button></Tooltip>}
                            </span>
                          ))}
                          {!off && (
                            <Tooltip text="Add a step this one waits on.">
                              <select value="" onChange={(e) => { if (e.target.value) setDeps((all) => [...all, { stepRef: x.ref, blockedByRef: e.target.value, lagDays: 0 }]); }} aria-label={`Add a step ${x.title} waits on`} className="px-1 py-0.5 rounded border text-xs" style={FIELD_STYLE}>
                                <option value="">+ wait on</option>
                                {steps.filter((o) => o.ref !== x.ref && o.ticked !== false && !draftGroups(steps).has(o.ref) && !myDeps.some((d) => d.blockedByRef === o.ref)).map((o) => <option key={o.ref} value={o.ref}>{o.title}</option>)}
                              </select>
                            </Tooltip>
                          )}
                        </>
                      )}
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      {!isGroup && !off && (
                        <Tooltip text="Choose this step to join with others (tick two or more, then Join above).">
                          <input type="checkbox" checked={chosen.includes(x.ref)} onChange={() => setChosen((c) => (c.includes(x.ref) ? c.filter((r) => r !== x.ref) : [...c, x.ref]))} aria-label={`Choose ${x.title} to join`} />
                        </Tooltip>
                      )}
                      {!isGroup && !x.isMilestone && !off && (
                        <Tooltip text="Split this step in two: the days are shared, the second waits on the first and takes over what waited on it.">
                          <button type="button" onClick={() => doSplit(x)} className="transition-opacity duration-200 hover:opacity-60" style={LABEL_STYLE} aria-label={`Split ${x.title}`}>{getIcon('scissors', { size: 14 })}</button>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <aside className="space-y-4">
          {relinked.notes.length > 0 && (
            <div className="rounded-2xl border p-4 space-y-2" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
              <h3 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Links changed by unticking</h3>
              {relinked.notes.map((n) => (
                <div key={`${n.stepRef}-${n.key}`} className="text-xs space-y-1" style={{ color: 'var(--color-text)' }}>
                  <p>{n.text}</p>
                  {n.key && (
                    <Tooltip text="The combined wait in working days. Change it if part of the wait no longer applies.">
                      <label className="inline-flex items-center gap-1" style={LABEL_STYLE}>Wait <input type="number" min="-120" max="120" value={n.lag} onChange={(e) => setLagEdits((m) => ({ ...m, [n.key]: Number(e.target.value) || 0 }))} aria-label={`Combined wait for ${nameOf[n.stepRef]}`} className="w-14 px-1 py-0.5 rounded border" style={FIELD_STYLE} /> days</label>
                    </Tooltip>
                  )}
                </div>
              ))}
            </div>
          )}
          {emptyGroups.length > 0 && <p className="text-xs rounded-lg px-3 py-2" style={{ background: 'color-mix(in srgb, #f59e0b 14%, transparent)', color: 'var(--color-text)' }}>{emptyGroups.map((g) => g.title).join(', ')} {emptyGroups.length === 1 ? 'has' : 'have'} no steps left and will be a 1-day step: set its length after you create the plan, or untick it.</p>}
          <div className="rounded-2xl border p-4 space-y-2" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
            <h3 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>I assumed…</h3>
            {assumptions.length ? <ul className="list-disc ml-4 text-xs space-y-1" style={{ color: 'var(--color-text)' }}>{assumptions.map((a) => <li key={a}>{a}</li>)}</ul> : <p className="text-xs" style={LABEL_STYLE}>Nothing beyond your brief and answers.</p>}
            {(p0.fileNotes || []).concat(p0.notes || []).length > 0 && <ul className="list-disc ml-4 text-xs space-y-1" style={LABEL_STYLE}>{(p0.fileNotes || []).concat(p0.notes || []).map((a) => <li key={a}>{a}</li>)}</ul>}
            {fileIssues.length > 0 && <ul className="list-disc ml-4 text-xs space-y-1" style={{ color: '#b45309' }}>{fileIssues.map((f) => <li key={f.attachmentId}>{f.filename}: {f.status}</li>)}</ul>}
          </div>
          <div className="rounded-2xl border p-4 space-y-2" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
            <h3 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Redraft with a note</h3>
            <Tooltip text="Tell the AI what to change, such as add a step for ordering materials, or fewer, bigger steps. It redrafts the whole list (one more AI request); your ticks and edits here are replaced.">
              <div className="w-full"><VoiceInput type="textarea" rows={2} append value={note} onChange={setNote} label="Note for the redraft" placeholder="Add a step to order the timber" /></div>
            </Tooltip>
            <button type="button" onClick={async () => { if (await runAi('draft', { note }, 'Redrafting with your note…', 'The AI redrafts the steps with your change.')) setNote(''); }} disabled={!note.trim()} className={BTN} style={BTN_STYLE}>{getIcon('sparkles', { size: 12 })} Redraft</button>
          </div>
          <Tooltip text="Create the plan with the ticked steps, their lengths (marked as estimates) and links. The brief, answers and files are kept with the plan.">
            <button type="button" onClick={create} disabled={creating || !keptCount} className={`${PRIMARY} w-full justify-center`} style={PRIMARY_STYLE}>{getIcon('plus', { size: 14 })} {creating ? 'Creating…' : `Create plan with ${keptCount} ${keptCount === 1 ? 'step' : 'steps'}`}</button>
          </Tooltip>
        </aside>
      </div>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../utils/apiClient';
import { useIcon } from '../../providers/IconProvider';
import useToastStore from '../../store/toastStore';
import Tooltip from '../../components/Tooltip';
import { VoiceInput } from '../../components/voiceInput/VoiceInput';
import PlanClientPicker, { useClientOptions } from './PlanClientPicker';
import { newPlanProblems, fmtDay, shutdownText } from './planLogic.mjs';

const BTN = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs border transition-opacity duration-200 hover:opacity-60 disabled:opacity-40';
const BTN_STYLE = { borderColor: 'var(--color-border)', color: 'var(--color-text)', background: 'var(--color-surface)' };
const FIELD = 'px-3 py-2 rounded-xl border text-sm';
const FIELD_STYLE = { borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' };
const LABEL_STYLE = { color: 'var(--color-muted)' };
const HOLIDAY_LABEL = { none: 'No public holidays', qld: 'Queensland holidays', 'qld-ekka': 'Queensland holidays and the Ekka day' };
/** Today on this computer, 'YYYY-MM-DD'. */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/**
 * The New plan form: a name, a start or finish date (each with Use today), and "This is client work" with the client and project. With templates,
 * "Start from" picks one: the plan then takes the template's steps and calendar rules, and a preview (worked out by the server) shows the
 * finish and the day each pinned step lands on. Opened from a client's page it starts with the switch on and the client chosen. Make plan is held
 * back, with the reason said, until a name, a date and (for client work) the client are there. `asTemplate` makes it the New template form instead
 * (a name and the calendar rules; no client, no dates needed).
 */
export default function NewPlanForm({ clientId = null, clientProjectId = null, full, max, templates = [], templateId = null, asTemplate = false, onDraft }) {
  const getIcon = useIcon();
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const options = useClientOptions();
  const [title, setTitle] = useState('');
  const [startDate, setStartDate] = useState('');
  const [targetEndDate, setTargetEndDate] = useState('');
  const [holidays, setHolidays] = useState('qld');
  const [clientWork, setClientWork] = useState(!!(clientId || clientProjectId));
  const [link, setLink] = useState({ clientId, clientProjectId });
  const [from, setFrom] = useState(templateId ? String(templateId) : '');
  const [preview, setPreview] = useState(null);
  const [creating, setCreating] = useState(false);
  const [tried, setTried] = useState(false);
  const problems = asTemplate ? (title.trim() ? [] : ['Give the template a name.'])
    : newPlanProblems({ title, startDate, targetEndDate, clientWork, clientId: link.clientId || (link.clientProjectId ? -1 : null) });
  const template = templates.find((t) => String(t.id) === from) || null;

  // the preview of a plan from a template: where it lands with these dates, and each pinned step's day (the server's own rules)
  useEffect(() => {
    if (!template) { setPreview(null); return undefined; }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await api.post('/api/plans/from-template/preview', { templateId: template.id, startDate: startDate || null, targetEndDate: targetEndDate || null });
        const out = await res.json().catch(() => ({}));
        if (!cancelled) setPreview(res.ok ? out : { error: out.error || 'The preview could not be worked out.' });
      } catch (_) { if (!cancelled) setPreview({ error: 'The preview could not be worked out.' }); }
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [template, startDate, targetEndDate]);
  useEffect(() => { if (template && !title) setTitle(template.title.replace(/ template$/i, '')); }, [template]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async () => {
    setTried(true);
    if (creating || problems.length || full) return;
    setCreating(true);
    try {
      const client = clientWork && !asTemplate ? { clientId: link.clientId, clientProjectId: link.clientProjectId } : {};
      const res = asTemplate
        ? await api.post('/api/plans', { title: title.trim(), isTemplate: true, holidays })
        : template
          ? await api.post('/api/plans/from-template', { templateId: template.id, title: title.trim(), startDate: startDate || null, targetEndDate: targetEndDate || null, ...client })
          : await api.post('/api/plans', { title: title.trim(), startDate: startDate || null, targetEndDate: targetEndDate || null, holidays, ...client });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'That could not be made. Try again.');
      navigate(`/plans/${data.plan.id}`);
    } catch (err) { addToast(err.message, 'error'); setCreating(false); }
  };

  const dateField = (label, value, set, tip) => (
    <label className="space-y-1 block">
      <span className="text-xs block" style={LABEL_STYLE}>{label}</span>
      <span className="flex items-center gap-2">
        <Tooltip text={tip}><input type="date" value={value} onChange={(e) => set(e.target.value)} className={FIELD} style={FIELD_STYLE} disabled={creating} aria-label={label} /></Tooltip>
        <Tooltip text={`Set ${label} to today.`}>
          <button type="button" onClick={() => set(today())} disabled={creating} className={BTN} style={BTN_STYLE}>Use today</button>
        </Tooltip>
      </span>
    </label>
  );

  return (
    <div className="p-4 sm:p-6 max-w-3xl space-y-5" data-tour="plans-new">
      <div>
        <h2 className="text-lg font-semibold" style={{ color: 'var(--color-text)' }}>{asTemplate ? 'New template' : 'New plan'}</h2>
        <p className="text-sm mt-1" style={LABEL_STYLE}>{asTemplate
          ? 'A template is a plan shape you can reuse: steps, lengths, links and calendar rules, with no client and no dates of its own. The quicker way to make one is Save as template on a plan you already have.'
          : `A name and a start or finish date are enough to begin. You add the steps on the plan itself${templates.length ? ', or start from one of your templates' : ''}.`}</p>
      </div>
      {!asTemplate && templates.length > 0 && (
        <label className="space-y-1 block max-w-md">
          <span className="text-xs block" style={LABEL_STYLE}>Start from</span>
          <Tooltip text="Blank starts with no steps. A template copies its steps, lengths, links, what each step involves and its calendar rules (working week, holidays, yearly shutdowns) into the new plan. Later changes to the template do not touch the plan.">
            <select value={from} onChange={(e) => setFrom(e.target.value)} className={`${FIELD} w-full`} style={FIELD_STYLE} disabled={creating} aria-label="Start from">
              <option value="">Blank</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.title} ({t.stepCount} {t.stepCount === 1 ? 'step' : 'steps'})</option>)}
            </select>
          </Tooltip>
        </label>
      )}
      <label className="space-y-1 block">
        <span className="text-xs block" style={LABEL_STYLE}>Name</span>
        <Tooltip text={asTemplate ? 'What the template is for, such as House extension. The microphone lets you say it.' : 'What the plan is for. You can change it later. The microphone lets you say it.'}>
          <div className="w-full"><VoiceInput value={title} onChange={setTitle} placeholder={asTemplate ? 'House extension' : 'Kitchen renovation'} label={asTemplate ? 'Template name' : 'Plan name'} disabled={creating} /></div>
        </Tooltip>
      </label>
      {!asTemplate && (
        <div className="flex flex-wrap gap-4">
          {dateField('Start', startDate, setStartDate, 'The first day of work. Leave it empty if you only know when it must finish: Plans then suggests a start.')}
          {dateField('Finish by', targetEndDate, setTargetEndDate, 'The date it must be done by. Plans tells you whether the steps fit.')}
        </div>
      )}
      {template ? (
        <div className="rounded-2xl border p-4 space-y-2 text-sm" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text)' }} role="status">
          <p className="font-medium">From "{template.title}"</p>
          {!preview ? <p style={LABEL_STYLE}>Working it out…</p> : preview.error ? <p style={{ color: '#b45309' }}>{preview.error}</p> : (
            <>
              <p style={LABEL_STYLE}>{HOLIDAY_LABEL[preview.template.holidays] || HOLIDAY_LABEL.none}, {preview.template.workWeek === 'all' ? 'every day' : 'Monday to Friday'}{(preview.template.shutdowns || []).length ? `; not worked: ${preview.template.shutdowns.map(shutdownText).join(', ')}` : ''}.</p>
              {preview.startDate ? (
                <p>{preview.stepCount} {preview.stepCount === 1 ? 'step' : 'steps'}, {preview.workDays} working {preview.workDays === 1 ? 'day' : 'days'}: {preview.startChosen ? <>starts <strong>{fmtDay(preview.startDate)}</strong> so it finishes on time, </> : ''}finishes <strong>{preview.projectEnd ? fmtDay(preview.projectEnd) : '…'}</strong>
                  {preview.fit ? (preview.fit.fits ? ' (fits).' : <span style={{ color: '#b45309' }}> (over by {preview.fit.overByWorkDays} working {preview.fit.overByWorkDays === 1 ? 'day' : 'days'}).</span>) : '.'}</p>
              ) : <p style={LABEL_STYLE}>Add a start or finish date to see when it finishes.</p>}
              {preview.pins.length > 0 && (
                <div>
                  <p className="text-xs" style={LABEL_STYLE}>Pinned steps (counted in working days from the start):</p>
                  <ul className="text-sm">
                    {preview.pins.map((p) => <li key={p.stepId}>{p.title}: day {p.day}{p.date ? `, ${fmtDay(p.date)}` : ''}</li>)}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <label className="space-y-1 block max-w-xs">
          <span className="text-xs block" style={LABEL_STYLE}>Public holidays</span>
          <Tooltip text="Days that are not worked. Queensland skips the state's public holidays; Ekka adds the Brisbane show day. You can add shutdowns, such as Christmas, in Plan settings.">
            <select value={holidays} onChange={(e) => setHolidays(e.target.value)} className={`${FIELD} w-full`} style={FIELD_STYLE} disabled={creating}>
              <option value="qld">Queensland</option>
              <option value="qld-ekka">Queensland and Brisbane Ekka</option>
              <option value="none">None</option>
            </select>
          </Tooltip>
        </label>
      )}
      {!asTemplate && options.available !== false && (
        <div className="space-y-3 rounded-2xl border p-4" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
          <Tooltip text="Switch on when the plan is work for a client: it is filed under that client (and one of their projects if you choose), and the tasks you send from it are too. The client is then required.">
            <label className="inline-flex items-center gap-2 text-sm font-medium cursor-pointer" style={{ color: 'var(--color-text)' }}>
              <input type="checkbox" checked={clientWork} onChange={(e) => setClientWork(e.target.checked)} disabled={creating} />
              This is client work
            </label>
          </Tooltip>
          {clientWork && (
            <div className="flex flex-wrap gap-3">
              <PlanClientPicker clientId={link.clientId} clientProjectId={link.clientProjectId} onChange={(fields) => setLink((l) => ({ ...l, ...fields }))} disabled={creating} />
            </div>
          )}
        </div>
      )}
      {tried && problems.length > 0 && (
        <ul className="text-sm space-y-1" role="alert">
          {problems.map((p) => <li key={p} className="flex items-center gap-2" style={{ color: '#b45309' }}>{getIcon('alert-triangle', { size: 13 })} {p}</li>)}
        </ul>
      )}
      <Tooltip text={full ? `You have ${max} ${asTemplate ? 'templates' : 'plans'}, the most you can keep. Delete one first.` : problems.length ? problems.join(' ') : asTemplate ? 'Make the template and open it, ready for its steps.' : 'Make the plan and open it.'}>
        <button type="button" onClick={create} disabled={creating || full}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium transition-opacity duration-200 hover:opacity-70 disabled:opacity-40"
          style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', opacity: problems.length ? 0.6 : 1 }}>
          {getIcon('plus', { size: 14 })} {creating ? 'Making…' : asTemplate ? 'Make template' : 'Make plan'}
        </button>
      </Tooltip>
      {!asTemplate && onDraft && (
        <Tooltip text="Describe the work instead and let the AI draft the steps for you to check. What you have filled in here comes with you. Nothing is added until you press Create plan.">
          <button type="button" onClick={() => onDraft({ title: title.trim() || undefined, startDate: startDate || null, targetEndDate: targetEndDate || null, holidays, clientWork, clientId: link.clientId, clientProjectId: link.clientProjectId, templateId: template ? template.id : null })}
            className={`${BTN} ml-2`} style={BTN_STYLE}>{getIcon('sparkles', { size: 13 })} Draft with AI instead</button>
        </Tooltip>
      )}
    </div>
  );
}

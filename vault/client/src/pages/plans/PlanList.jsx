import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../utils/apiClient';
import { useIcon } from '../../providers/IconProvider';
import useToastStore from '../../store/toastStore';
import Tooltip from '../../components/Tooltip';
import Skeleton from '../../components/Skeleton';
import EmptyState from '../../components/EmptyState';
import { VoiceInput } from '../../components/voiceInput/VoiceInput';
import { useClientOptions } from './PlanClientPicker';
import { fmtDay, filterPlans, progressText } from './planLogic.mjs';

const BTN = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs border transition-opacity duration-200 hover:opacity-60 disabled:opacity-40';
const BTN_STYLE = { borderColor: 'var(--color-border)', color: 'var(--color-text)', background: 'var(--color-surface)' };

/** Choose which starter templates to add (each once). */
function StarterPicker({ onAdd, onClose }) {
  const [list, setList] = useState(null);
  const [keys, setKeys] = useState([]);
  useEffect(() => {
    api.get('/api/plans/starter-templates').then((r) => r.json()).then((d) => { setList(d.starters || []); setKeys((d.starters || []).filter((x) => !x.added).map((x) => x.key)); }).catch(() => setList([]));
  }, []);
  return (
    <div className="rounded-2xl border p-4 space-y-3" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
      <p className="text-sm font-medium" style={{ color: 'var(--color-text)' }}>Starter templates</p>
      {!list ? <p className="text-xs" style={{ color: 'var(--color-muted)' }}>Loading…</p> : list.map((x) => (
        <Tooltip key={x.key} text={x.added ? 'Already in your templates.' : x.description}>
          <label className="flex items-start gap-2 text-sm" style={{ color: 'var(--color-text)', opacity: x.added ? 0.5 : 1 }}>
            <input type="checkbox" disabled={x.added} checked={x.added || keys.includes(x.key)} onChange={(e) => setKeys((k) => (e.target.checked ? [...k, x.key] : k.filter((y) => y !== x.key)))} className="mt-1" />
            <span><strong>{x.title}</strong> ({x.stepCount} steps){x.added ? ' · added' : ''}<span className="block text-xs" style={{ color: 'var(--color-muted)' }}>{x.description}</span></span>
          </label>
        </Tooltip>
      ))}
      <div className="flex gap-2">
        <Tooltip text="Add the ticked templates to your Templates. You can change or delete them like your own."><button type="button" onClick={() => onAdd(keys)} disabled={!keys.length} className={BTN} style={{ ...BTN_STYLE, color: 'var(--color-primary)' }}>Add {keys.length || ''}</button></Tooltip>
        <Tooltip text="Close without adding."><button type="button" onClick={onClose} className={BTN} style={BTN_STYLE}>Cancel</button></Tooltip>
      </div>
    </div>
  );
}

/** One list of plans (the list chosen in the menu): search, the cards, and delete with Undo. The plans themselves are loaded by PlansPage. */
export default function PlanList({ view, items, error, onReload, onNew, projectFilter, clearProject, asTemplates = false, onUse, onAddStarters }) {
  const [startersOpen, setStartersOpen] = useState(false);
  const getIcon = useIcon();
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const options = useClientOptions();
  const [query, setQuery] = useState('');
  const [confirmId, setConfirmId] = useState(null);

  const undo = async (binId) => {
    try {
      const res = await api.post(`/api/recycle-bin/${binId}/restore`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not put the plan back.');
      addToast('Plan put back.', 'success');
      onReload();
    } catch (err) { addToast(err.message, 'error'); }
  };
  const remove = async (p) => {
    setConfirmId(null);
    try {
      const res = await api.delete(`/api/plans/${p.id}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'The plan could not be deleted. Try again.');
      addToast(`"${p.title}" deleted. Kept 30 days in the recycle bin.`, 'success', undefined, data.binId ? { label: 'Undo', onClick: () => undo(data.binId) } : undefined);
      onReload();
    } catch (err) { addToast(err.message, 'error'); }
  };

  const inView = useMemo(() => (items || []).filter(view.match).filter((p) => !projectFilter || String(p.clientProjectId) === String(projectFilter)), [items, view, projectFilter]);
  const shown = useMemo(() => filterPlans(inView, query), [inView, query]);

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-[1700px]" data-tour="plans-list">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold" style={{ color: 'var(--color-text)' }}>{view.label} <span className="text-sm font-normal" style={{ color: 'var(--color-muted)' }}>{items ? inView.length : ''}</span></h2>
        <Tooltip text="Narrow this list to plans whose name or description has all the words you type. The microphone lets you say them.">
          <div className="w-64 max-w-full">
            <VoiceInput value={query} onChange={setQuery} placeholder="Search these plans…" label="Search these plans" />
          </div>
        </Tooltip>
        {projectFilter && (
          <Tooltip text="You are looking at the plans of one client project. Clear it to see the whole list.">
            <button type="button" onClick={clearProject} className={BTN} style={BTN_STYLE}>
              {(options.projects.find((p) => String(p.id) === String(projectFilter)) || {}).name || 'One client project'} {getIcon('x', { size: 11 })}
            </button>
          </Tooltip>
        )}
        <span className="flex-1" />
        {asTemplates && (
          <Tooltip text="Add ready-made templates to your own list: House extension (Qld), Structural engineering job, Website, hosting & SEO, Small client project, Holiday planning, Habit building, Financial planner (annual review), Software feature release and Moving house (Qld). Their lengths are typical guesses to change.">
            <button type="button" onClick={() => setStartersOpen((o) => !o)} className={BTN} style={BTN_STYLE} aria-expanded={startersOpen}>{getIcon('copy', { size: 13 })} Add starter templates</button>
          </Tooltip>
        )}
        <Tooltip text={asTemplates ? 'Start an empty template. The quicker way is Save as template at the top of a plan you already have.' : 'Start a new plan. If you are looking at a client\'s plans, it starts as client work for that client.'}>
          <button type="button" onClick={onNew} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium transition-opacity duration-200 hover:opacity-70"
            style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)' }}>{getIcon('plus', { size: 14 })} {asTemplates ? 'New template' : 'New plan'}</button>
        </Tooltip>
      </div>
      <p className="text-sm" style={{ color: 'var(--color-muted)' }}>{view.tip}</p>
      {asTemplates && startersOpen && <StarterPicker onAdd={(keys) => { onAddStarters(keys); setStartersOpen(false); }} onClose={() => setStartersOpen(false)} />}
      {error && <p className="text-sm" style={{ color: '#ef4444' }} role="alert">{error}</p>}
      {items === null ? (
        <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-28" label="Loading your plans" />)}
        </div>
      ) : items.length === 0 ? (
        asTemplates
          ? <EmptyState icon="copy" title="No templates yet" body="Press Add starter templates above for ready-made ones, or open a plan you would do again and press Save as template at the top. Its steps, lengths, links and calendar rules are kept, ready to start the next one." />
          : <EmptyState icon="gantt-chart" title="No plans yet" body="Press New plan, give it a name and a date, then add its steps. Give each step a length in days and say which steps wait on others, and Plans works out the dates." />
      ) : shown.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--color-muted)' }}>{inView.length ? 'No plans here match that search.' : 'No plans in this list.'}</p>
      ) : (
        <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((p) => (
            <div key={p.id} className="rounded-2xl border p-4 flex flex-col gap-2" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
              <Tooltip text={asTemplates ? 'Open this template to change its steps, lengths and calendar rules.' : 'Open this plan to edit its steps and see the timeline.'}>
                <button type="button" onClick={() => navigate(`/plans/${p.id}`)} className="text-left transition-opacity duration-200 hover:opacity-60">
                  <span className="block text-sm font-semibold truncate" style={{ color: 'var(--color-text)' }}>{p.title}</span>
                </button>
              </Tooltip>
              {(p.clientName || p.clientProjectName) && (
                <p className="text-xs truncate" style={{ color: 'var(--color-primary)' }}>{[p.clientName, p.clientProjectName].filter(Boolean).join(' · ')}</p>
              )}
              {asTemplates ? (
                <p className="text-xs" style={{ color: 'var(--color-muted)' }}>{p.stepCount} {p.stepCount === 1 ? 'step' : 'steps'}{p.description ? ` · ${p.description.slice(0, 80)}` : ''}</p>
              ) : (
              <p className="text-xs" style={{ color: 'var(--color-muted)' }}>
                {progressText(p)}
                {p.startDate || p.targetEndDate ? ` · ${p.startDate ? fmtDay(p.startDate) : '…'} to ${p.targetEndDate ? fmtDay(p.targetEndDate) : '…'}` : ''}
                {p.status !== 'active' ? ` · ${p.status}` : ''}
              </p>
              )}
              {!asTemplates && p.overBy > 0 && (
                <Tooltip text={`The steps finish ${p.projectEnd ? fmtDay(p.projectEnd) : 'later'}, after the Finish by date. Open it to see which steps drive the finish.`}>
                  <span className="self-start inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium" style={{ background: 'color-mix(in srgb, #f59e0b 18%, transparent)', color: '#b45309' }}>
                    {getIcon('alert-triangle', { size: 11 })} Over by {p.overBy} working {p.overBy === 1 ? 'day' : 'days'}
                  </span>
                </Tooltip>
              )}
              <div className="flex items-center gap-2 mt-auto pt-1">
                {asTemplates && confirmId !== p.id && (
                  <Tooltip text="Start a new plan from this template: give it a name and a start date, and check the preview.">
                    <button type="button" onClick={() => onUse(p)} className={BTN} style={{ ...BTN_STYLE, color: 'var(--color-primary)' }}>{getIcon('plus', { size: 13 })} Use</button>
                  </Tooltip>
                )}
                {confirmId === p.id ? (
                  <>
                    <span className="text-xs" style={{ color: 'var(--color-text)' }}>Delete?</span>
                    <Tooltip text="Yes, delete it. It waits 30 days in the recycle bin and an Undo button appears.">
                      <button type="button" onClick={() => remove(p)} className={BTN} style={{ ...BTN_STYLE, color: '#ef4444' }}>Yes</button>
                    </Tooltip>
                    <Tooltip text="No, keep it."><button type="button" onClick={() => setConfirmId(null)} className={BTN} style={BTN_STYLE}>No</button></Tooltip>
                  </>
                ) : (
                  <Tooltip text={asTemplates ? 'Delete this template. Plans made from it are not touched. You are asked first, and you can undo it.' : 'Delete this plan and its steps. You are asked first, and you can undo it.'}>
                    <button type="button" onClick={() => setConfirmId(p.id)} className={BTN} style={BTN_STYLE} aria-label={`Delete ${p.title}`}>{getIcon('trash', { size: 13 })} Delete</button>
                  </Tooltip>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../utils/apiClient';
import { useIcon } from '../../providers/IconProvider';
import useToastStore from '../../store/toastStore';
import Tooltip from '../../components/Tooltip';
import { VoiceInput } from '../../components/voiceInput/VoiceInput';
import PlanClientPicker, { useClientOptions } from './PlanClientPicker';
import { newPlanProblems } from './planLogic.mjs';

const BTN = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs border transition-opacity duration-200 hover:opacity-60 disabled:opacity-40';
const BTN_STYLE = { borderColor: 'var(--color-border)', color: 'var(--color-text)', background: 'var(--color-surface)' };
const FIELD = 'px-3 py-2 rounded-xl border text-sm';
const FIELD_STYLE = { borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' };
const LABEL_STYLE = { color: 'var(--color-muted)' };
/** Today on this computer, 'YYYY-MM-DD'. */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/**
 * The New plan form: a name, a start or finish date (each with Use today), the public holidays, and "This is client work" with the client and
 * project. Opened from the client's page (or a client's list) it starts with the switch on and the client chosen. Make plan is held back,
 * with the reason said, until a name, a date and (for client work) the client are there.
 */
export default function NewPlanForm({ clientId = null, clientProjectId = null, full, max }) {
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
  const [creating, setCreating] = useState(false);
  const [tried, setTried] = useState(false);
  const problems = newPlanProblems({ title, startDate, targetEndDate, clientWork, clientId: link.clientId || (link.clientProjectId ? -1 : null) });

  const create = async () => {
    setTried(true);
    if (creating || problems.length || full) return;
    setCreating(true);
    try {
      const res = await api.post('/api/plans', { title: title.trim(), startDate: startDate || null, targetEndDate: targetEndDate || null, holidays,
        ...(clientWork ? { clientId: link.clientId, clientProjectId: link.clientProjectId } : {}) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'The plan could not be made. Try again.');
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
        <h2 className="text-lg font-semibold" style={{ color: 'var(--color-text)' }}>New plan</h2>
        <p className="text-sm mt-1" style={LABEL_STYLE}>A name and a start or finish date are enough to begin. You add the steps on the plan itself.</p>
      </div>
      <label className="space-y-1 block">
        <span className="text-xs block" style={LABEL_STYLE}>Name</span>
        <Tooltip text="What the plan is for. You can change it later. The microphone lets you say it.">
          <div className="w-full"><VoiceInput value={title} onChange={setTitle} placeholder="Kitchen renovation" label="Plan name" disabled={creating} /></div>
        </Tooltip>
      </label>
      <div className="flex flex-wrap gap-4">
        {dateField('Start', startDate, setStartDate, 'The first day of work. Leave it empty if you only know when it must finish: Plans then suggests a start.')}
        {dateField('Finish by', targetEndDate, setTargetEndDate, 'The date it must be done by. Plans tells you whether the steps fit.')}
      </div>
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
      {options.available !== false && (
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
      <Tooltip text={full ? `You have ${max} plans, the most you can keep. Delete one first.` : problems.length ? problems.join(' ') : 'Make the plan and open it, ready for its steps.'}>
        <button type="button" onClick={create} disabled={creating || full}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium transition-opacity duration-200 hover:opacity-70 disabled:opacity-40"
          style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', opacity: problems.length ? 0.6 : 1 }}>
          {getIcon('plus', { size: 14 })} {creating ? 'Making…' : 'Make plan'}
        </button>
      </Tooltip>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import api from '../../utils/apiClient';
import Tooltip from '../../components/Tooltip';
import Dialog from '../../components/Dialog';
import useToastStore from '../../store/toastStore';

const BTN = 'px-3 py-1.5 rounded-lg border text-sm font-medium transition-opacity duration-200 hover:opacity-70 disabled:opacity-40';

/**
 * Settings, Feature Access (admins only): the Plan templates switch. Off to start. Off hides every template feature in Plans for
 * everyone; saved templates are kept. Each change asks first and saves straight away. Server: /api/settings/plan-templates.
 */
export default function PlanTemplatesSwitch() {
  const addToast = useToastStore((s) => s.addToast);
  const [state, setState] = useState(null); // { enabled, count }
  const [asking, setAsking] = useState(null); // 'on' | 'off'
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/api/settings/plan-templates').then((r) => (r.ok ? r.json() : null)).then((d) => d && setState(d)).catch(() => {});
  }, []);
  if (!state) return null;

  const change = async (enabled) => {
    setBusy(true);
    try {
      const res = await api.post('/api/settings/plan-templates', { enabled });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'The switch could not be changed. Try again.');
      setState(out);
      addToast(enabled ? 'Plan templates are on.' : 'Plan templates are off.', 'success');
    } catch (err) { addToast(err.message, 'error'); }
    setBusy(false);
    setAsking(null);
  };

  const n = state.count;
  return (
    <div className="mt-8 space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--color-muted)' }}>Plans</h3>
      <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl border" style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)', opacity: state.enabled ? 1 : 0.55 }}>
        <span className="flex-1 text-sm" style={{ color: 'var(--color-text)' }}>Plan templates</span>
        <span className="text-xs px-2 py-0.5 rounded-full border" style={{ borderColor: 'var(--color-border)', color: 'var(--color-muted)' }}>Not tested in real use</span>
        <Tooltip text={state.enabled
          ? 'On: Plans shows Templates in its menu, Save as template on a plan and Start from in New plan, for everyone. Press to turn them off; saved templates are kept. You are asked first, and it saves straight away.'
          : 'Off: nothing about templates shows in Plans, for anyone. Press to turn them on (Templates in the menu, Save as template, Start from in New plan). You are asked first, and it saves straight away.'}>
          <button type="button" onClick={() => setAsking(state.enabled ? 'off' : 'on')} disabled={busy}
            className="text-xs px-3 py-1 rounded-lg border font-medium transition-opacity duration-200 hover:opacity-70"
            style={{ borderColor: state.enabled ? 'var(--color-primary)' : 'var(--color-border)', color: state.enabled ? 'var(--color-primary)' : 'var(--color-muted)', background: 'transparent' }}
            aria-pressed={state.enabled} aria-label={`Plan templates: ${state.enabled ? 'on' : 'off'}`}>
            {state.enabled ? 'On' : 'Off'}
          </button>
        </Tooltip>
      </div>
      <p className="text-xs" style={{ color: 'var(--color-muted)' }}>Saves straight away; it does not need Save Feature Access.</p>

      {asking && (
        <Dialog title={asking === 'on' ? 'Turn on plan templates?' : 'Turn off plan templates?'} size="md" onClose={() => setAsking(null)}
          footer={<div className="flex items-center gap-2">
            <Tooltip text="Leave the switch as it is."><button type="button" onClick={() => setAsking(null)} className={BTN} style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}>Cancel</button></Tooltip>
            <Tooltip text={asking === 'on' ? 'Turn plan templates on for everyone now.' : 'Turn plan templates off for everyone now. Nothing is deleted.'}>
              <button type="button" onClick={() => change(asking === 'on')} disabled={busy} className={BTN}
                style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', borderColor: 'var(--color-primary)' }}>{asking === 'on' ? 'Turn on' : 'Turn off'}</button>
            </Tooltip>
          </div>}>
          <div className="space-y-2 text-sm" style={{ color: 'var(--color-text)' }}>
            {asking === 'on' ? (
              <p>Plan templates haven&apos;t been tested in real use yet. Turning them on adds Templates to the menu, Save as template beside Plan settings, and Start from in New plan. You can turn them off again at any time.</p>
            ) : (
              <>
                <p>This hides templates for everyone. Any templates already saved are kept, not deleted, and come back if you turn this on again.</p>
                {n > 0 && <p style={{ color: 'var(--color-muted)' }}>{n} {n === 1 ? 'template is' : 'templates are'} saved at the moment.</p>}
              </>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}

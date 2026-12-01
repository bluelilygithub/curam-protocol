import React, { useState } from 'react';
import api from '../../utils/apiClient';
import Tooltip from '../../components/Tooltip';
import { VoiceInput } from '../../components/voiceInput/VoiceInput';
import { CostNote, useProcessingWhile } from './shared';

// "Change this picture": words in, the SAME picture changed (POST /api/graphics/change, Sketchbook's edit model), not a new one.
// The tool keeps the earlier versions: `earlier` is a list of the tool's own result objects (each with imageDataUrl, plus `instruction`:
// the words that replaced it), newest first; `onPutBack(i)` swaps one back. Used by Generate and Article images.
// Must sit inside a VoiceInputProvider.

export const MAX_EARLIER = 6;

/** The list after a change: the version that was replaced goes first; at most MAX_EARLIER. */
export const pushEarlier = (earlier, entry) => [entry, ...(earlier || [])].slice(0, MAX_EARLIER);

/** Put version i back: returns it, and the list with the current version in its place at the front (so putting back can be undone). */
export const putBack = (earlier, i, current) => ({ back: earlier[i], earlier: [{ ...current, instruction: '' }, ...earlier.filter((_, j) => j !== i)].slice(0, MAX_EARLIER) });

export default function ChangePicture({ imageDataUrl, onChanged, earlier = [], onPutBack, disabled = false }) {
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useProcessingWhile(busy ? 'Changing the picture…' : null);

  const run = async () => {
    setBusy(true); setError('');
    try {
      const res = await api.post('/api/graphics/change', { imageDataUrl, instruction: instruction.trim() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'The picture could not be changed');
      await onChanged(data, instruction.trim());
      setInstruction('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--color-border)' }}>
      <label className="block text-xs font-medium" style={{ color: 'var(--color-muted)' }}>Change this picture</label>
      <VoiceInput type="textarea" rows={2} append value={instruction} onChange={setInstruction} label="What should change" placeholder="e.g. add a person kneeling beside the bin, make it autumn, fewer colours" />
      <p className="text-[11px]" style={{ color: 'var(--color-muted)' }}>Keeps this picture and changes only what you say. Best for adding, removing, recolouring or changing the mood; weaker at exact positions.</p>
      <CostNote tool="change" refreshKey={imageDataUrl} />
      {error && <div className="text-xs px-3 py-2 rounded-xl" style={{ color: '#991b1b', background: '#fee2e2' }}>{error}</div>}
      <Tooltip text="Send this picture and your words to the edit model. The picture it replaces is kept below, so you can put it back.">
        <button type="button" onClick={run} disabled={busy || disabled || !instruction.trim() || !imageDataUrl} className="text-xs px-3 py-1.5 rounded-lg font-semibold text-white disabled:opacity-50 hover:opacity-90" style={{ background: 'var(--color-primary)' }}>
          {busy ? 'Changing…' : 'Change it'}
        </button>
      </Tooltip>
      {earlier.length > 0 && (
        <div>
          <p className="text-[11px] mb-1" style={{ color: 'var(--color-muted)' }}>Earlier versions (newest first)</p>
          <div className="flex flex-wrap gap-2">
            {earlier.map((v, i) => (
              <div key={i} className="w-24 text-center">
                <img src={v.imageDataUrl} alt={`Earlier version ${i + 1}`} className="w-24 h-16 object-cover rounded-lg border" style={{ borderColor: 'var(--color-border)' }} />
                <Tooltip text={v.instruction ? `Before: “${v.instruction}”. Put this version back; the current one is kept here too.` : 'Put this version back; the current one is kept here too.'}>
                  <button type="button" onClick={() => onPutBack(i)} disabled={busy || disabled} className="text-[11px] mt-0.5 hover:opacity-70 disabled:opacity-50" style={{ color: 'var(--color-primary)' }}>Put back</button>
                </Tooltip>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

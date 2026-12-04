import React, { useState } from 'react';
import Dialog from '../../components/Dialog';
import { VoiceInput, VoiceInputProvider } from '../../components/voiceInput/VoiceInput';

// "Save this search as a list": a name, plus what the list was collected for (shown on the Lists tab).

const btn = {
  padding: '0.45rem 0.9rem', borderRadius: '0.5rem', border: '1px solid var(--color-border)', fontSize: '0.85rem',
  fontFamily: 'inherit', cursor: 'pointer', background: 'var(--color-bg)', color: 'var(--color-text)',
};
const labelStyle = { display: 'block', fontSize: '0.75rem', fontWeight: 600, margin: '0 0 4px', color: 'var(--color-text)' };

export default function SaveListDialog({ count, defaultTitle, onSave, onClose }) {
  const [title, setTitle] = useState(defaultTitle || '');
  const [purpose, setPurpose] = useState('');
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!title.trim() || saving) return;
    setSaving(true);
    try { await onSave({ title: title.trim(), purpose: purpose.trim() }); onClose(); }
    catch { /* the page has already shown the error */ }
    finally { setSaving(false); }
  }

  return (
    <VoiceInputProvider>
      <Dialog
        title="Save as a list"
        onClose={onClose}
        zIndex="z-[1300]"
        footer={(
          <>
            <button type="button" onClick={onClose} style={btn}>Cancel</button>
            <button type="button" onClick={save} disabled={saving || !title.trim()}
              style={{ ...btn, fontWeight: 600, border: 'none', background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', opacity: saving || !title.trim() ? 0.6 : 1 }}>
              {saving ? 'Saving…' : `Save ${count} video${count === 1 ? '' : 's'}`}
            </button>
          </>
        )}
      >
        <label style={labelStyle} htmlFor="save-list-title">Name</label>
        <VoiceInput id="save-list-title" value={title} onChange={setTitle} placeholder="For example Drone footage ideas"
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }} />

        <label style={{ ...labelStyle, marginTop: '0.9rem' }} htmlFor="save-list-purpose">What is this list for? (optional)</label>
        <VoiceInput id="save-list-purpose" type="textarea" append rows={4} value={purpose} onChange={setPurpose}
          placeholder="For example: research for the client pitch next week, looking for how others film coastal homes" />
      </Dialog>
    </VoiceInputProvider>
  );
}

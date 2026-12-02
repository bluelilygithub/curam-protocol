import React, { useEffect, useState } from 'react';
import Tooltip from '../../components/Tooltip';

// "See the prompt": the exact text an AI step was sent, editable, with a button to send the edited text instead. Used by Article images
// for the questions, the briefs, each change's wording (text AI) and the picture prompts (image AI). Collapsed until opened.
//   <PromptPanel title="Prompt for the questions" prompt={p.prompt} system={p.system} edited={p.edited} onSend={(text) => ...} />

const btn = 'text-xs px-2 py-1 rounded-lg border hover:opacity-70 transition-opacity duration-200 disabled:opacity-50';

export default function PromptPanel({ title, prompt, system, edited, onSend, sendLabel = 'Send this prompt', sendTip, disabled, note }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(prompt || '');
  useEffect(() => { setDraft(prompt || ''); }, [prompt]);
  if (!prompt) return null;
  const changed = draft !== prompt;

  return (
    <div className="rounded-xl border text-xs" style={{ borderColor: 'var(--color-border)' }}>
      <Tooltip text="Show the exact text that was sent, edit it, and send your version instead.">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
          className="w-full text-left px-3 py-2 hover:opacity-70 transition-opacity duration-200 flex items-center justify-between gap-2" style={{ color: 'var(--color-text)' }}>
          <span>{open ? '▾' : '▸'} {title}{edited && <span className="ml-2 px-1.5 rounded-full border" style={{ borderColor: 'var(--color-primary)', color: 'var(--color-primary)' }}>your edited version</span>}</span>
          <span style={{ color: 'var(--color-muted)' }}>{prompt.length.toLocaleString()} characters</span>
        </button>
      </Tooltip>
      {open && (
        <div className="px-3 pb-3 space-y-2">
          {system && <p style={{ color: 'var(--color-muted)' }}><strong>System message (fixed):</strong> {system}</p>}
          {note && <p style={{ color: 'var(--color-muted)' }}>{note}</p>}
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} rows={14} aria-label={title}
            className="w-full font-mono text-[11px] p-2 rounded-md border resize-y" style={{ background: 'var(--color-bg)', borderColor: changed ? 'var(--color-primary)' : 'var(--color-border)', color: 'var(--color-text)' }} />
          <div className="flex flex-wrap items-center gap-2">
            <Tooltip text={sendTip || 'Send the text above instead. Costs one more AI call.'}>
              <button type="button" onClick={() => onSend(draft)} disabled={disabled || !draft.trim()} className={btn} style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>{sendLabel}</button>
            </Tooltip>
            <Tooltip text="Put back the text that was sent last time.">
              <button type="button" onClick={() => setDraft(prompt)} disabled={!changed} className={btn} style={{ color: 'var(--color-text)', borderColor: 'var(--color-border)' }}>Undo my edits</button>
            </Tooltip>
            <Tooltip text="Copy the text above.">
              <button type="button" onClick={() => navigator.clipboard?.writeText(draft)} className={btn} style={{ color: 'var(--color-text)', borderColor: 'var(--color-border)' }}>Copy</button>
            </Tooltip>
            {changed && <span style={{ color: '#f59e0b' }}>Edited, not sent yet</span>}
          </div>
        </div>
      )}
    </div>
  );
}

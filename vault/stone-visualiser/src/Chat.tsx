// The guide chat shown on the public visualiser page (no sign-in): a self-contained chat that calls the public /api/stone-tutor-public
// endpoint. Its step buttons scroll to and highlight the panel control. On the Vault page this chat is not used — the chat icon opens
// Vault's own guide chat there instead (see App.tsx). Nothing here touches Vault.
import { useEffect, useRef, useState } from 'react';

interface Step { tool: string; label: string; do: string }
interface Reply { verdict: string; answer: string; steps: Step[]; missing: string; tip: string }
type Turn = { role: 'user'; text: string } | { role: 'assistant'; reply: Reply } | { role: 'error'; text: string };

const VERDICT_LABEL: Record<string, string> = { doable: 'You can do this', partly: 'Mostly, but one piece is missing', missing: 'Not in the visualiser yet', beyond: 'Beyond the visualiser' };

export function Chat({ onNavigate, onClose }: { onNavigate: (id: string) => void; onClose: () => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [turns, busy]);

  const send = async () => {
    const q = input.trim();
    if (!q || busy) return;
    setInput('');
    setBusy(true);
    const history = turns.filter((t) => t.role === 'user').map((t) => ({ role: 'user', content: (t as { text: string }).text }));
    setTurns((t) => [...t, { role: 'user', text: q }]);
    try {
      const res = await fetch('/api/stone-tutor-public', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [...history, { role: 'user', content: q }], currentTool: '' }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'The guide could not answer just now.');
      setTurns((t) => [...t, { role: 'assistant', reply: data }]);
    } catch (e) {
      setTurns((t) => [...t, { role: 'error', text: e instanceof Error ? e.message : 'The guide could not answer just now.' }]);
    } finally { setBusy(false); }
  };

  return (
    <div style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 55, width: 'min(360px, calc(100vw - 32px))', height: 'min(520px, calc(100dvh - 32px))', display: 'flex', flexDirection: 'column', background: '#fff', color: '#2b2722', border: '1px solid #dedad4', borderRadius: 12, boxShadow: '0 12px 40px rgba(0,0,0,0.28)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderBottom: '1px solid #eee' }}>
        <strong style={{ fontSize: 14, fontWeight: 600 }}>Stone Visualiser guide</strong>
        <button onClick={onClose} className="sv-btn" aria-label="Close" style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 18, color: '#6b6359', padding: '0 4px' }}>×</button>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, lineHeight: 1.5 }}>
        {turns.length === 0 && <p style={{ color: '#6b6359' }}>Tell me what you want to see — the veins over a mitred edge, a rounded corner, a darker light. I cannot see the screen.</p>}
        {turns.map((t, i) => t.role === 'user' ? (
          <div key={i} style={{ alignSelf: 'flex-end', maxWidth: '85%', background: '#9B5B46', color: '#fff', padding: '7px 11px', borderRadius: 12, borderBottomRightRadius: 4 }}>{t.text}</div>
        ) : t.role === 'error' ? (
          <div key={i} style={{ alignSelf: 'flex-start', maxWidth: '90%', background: '#fdf2f2', color: '#b91c1c', padding: '7px 11px', borderRadius: 12 }}>{t.text}</div>
        ) : (
          <div key={i} style={{ alignSelf: 'flex-start', maxWidth: '90%', background: '#f6f5f3', padding: '9px 11px', borderRadius: 12, borderBottomLeftRadius: 4 }}>
            {t.reply.answer && <p style={{ margin: 0 }}>{t.reply.answer}</p>}
            {t.reply.verdict && t.reply.verdict !== 'doable' && <p style={{ margin: '6px 0 0', fontSize: 11, fontWeight: 600, color: '#b45309' }}>{VERDICT_LABEL[t.reply.verdict]}</p>}
            {t.reply.missing && <p style={{ margin: '6px 0 0', fontSize: 12, color: '#6b6359' }}>{t.reply.missing}</p>}
            {t.reply.steps.length > 0 && <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
              {t.reply.steps.map((s, j) => (
                <button key={j} className="sv-btn" onClick={() => onNavigate(s.tool)} style={{ textAlign: 'left', border: '1px solid #dedad4', background: '#fff', borderRadius: 8, padding: '6px 9px', cursor: 'pointer', fontSize: 12.5, lineHeight: 1.35 }}>
                  <strong>{s.label}</strong>{s.do ? <> — {s.do}</> : null}
                </button>
              ))}
            </div>}
            {t.reply.tip && <p style={{ margin: '6px 0 0', fontSize: 11, fontStyle: 'italic', color: '#6b6359' }}>Tip: {t.reply.tip}</p>}
          </div>
        ))}
        {busy && <div style={{ alignSelf: 'flex-start', color: '#6b6359', fontSize: 12 }}>Checking…</div>}
        <div ref={endRef} />
      </div>

      <div style={{ display: 'flex', gap: 8, padding: 10, borderTop: '1px solid #eee' }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') send(); }} placeholder="What do you want to see?" aria-label="Ask the guide" style={{ flex: 1, minHeight: 40, padding: '0 10px', border: '1px solid #dedad4', borderRadius: 8, fontSize: 14, fontFamily: 'inherit' }} />
        <button onClick={send} disabled={busy} className="sv-btn" style={{ border: 'none', background: '#9B5B46', color: '#fff', borderRadius: 8, padding: '0 14px', fontSize: 14, cursor: 'pointer', opacity: busy ? 0.5 : 1 }}>Send</button>
      </div>
    </div>
  );
}

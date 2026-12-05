// Hover/focus tooltip, copied in the style of Vault's components/Tooltip.jsx (this app can't import Vault code): a small card above the
// control, 200 ms fade, kept inside the window. Adds handlers to the single child, so it never changes the layout. Not shown on touch.
import { cloneElement, useState, type ReactElement } from 'react';

const EDGE = 8, W = 240;

export function Tip({ text, children }: { text: string; children: ReactElement<Record<string, unknown>> }) {
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean } | null>(null);
  const show = (e: { currentTarget: Element }) => {
    const r = e.currentTarget.getBoundingClientRect(), below = r.top < 60;
    setPos({ x: Math.max(EDGE, Math.min(r.left + r.width / 2 - W / 2, window.innerWidth - W - EDGE)), y: below ? r.bottom + 8 : r.top - 8, below });
  };
  const hide = () => setPos(null);
  return <>
    {cloneElement(children, { onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide, onPointerDown: hide })}
    {pos && <div role="tooltip" className="sv-tip" style={{ position: 'fixed', left: pos.x, top: pos.y, width: W, transform: pos.below ? 'none' : 'translateY(-100%)', display: 'flex', justifyContent: 'center', pointerEvents: 'none', zIndex: 45 }}>
      <span style={{ maxWidth: W, padding: '6px 10px', background: '#fff', color: '#2b2722', border: '1px solid #dedad4', borderRadius: 6, boxShadow: '0 4px 14px rgba(0,0,0,0.12)', fontSize: 12, lineHeight: 1.4, fontWeight: 400 }}>{text}</span>
    </div>}
  </>;
}

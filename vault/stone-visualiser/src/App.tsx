import { useEffect, useRef, useState } from 'react';
import slabs from './slabs/slabs.json';
import { createStoneScene, type Finish, type LightPreset } from './scene';
import { netOverflow } from './mapping';

const ISLAND = { L: 2400, D: 1000, H: 900, T: 20 };
const LIGHT_LABELS: Record<LightPreset, string> = { daylight: 'Soft daylight', evening: 'Warm evening', raking: 'Raking spotlight', low: 'Lights low' };

export default function App() {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<ReturnType<typeof createStoneScene> | null>(null);
  const slab = slabs[0];
  const cut = { x: 0, y: (slab.heightMm - ISLAND.D) / 2 };
  const [finish, setFinish] = useState<Finish>(slab.finish as Finish);
  const [light, setLight] = useState<LightPreset>('daylight');
  const [error, setError] = useState('');

  useEffect(() => {
    const v = createStoneScene(host.current!);
    view.current = v;
    v.setFinish(finish);
    v.setLight(light);
    v.setSlab(slab, cut).catch(() => setError(`Slab photo not found. Copy ${slab.source.split('/').pop()} into stone-visualiser/source-slabs/ and run npm run prep.`));
    return () => v.dispose();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const over = netOverflow(ISLAND, cut, slab);
  const btn = (active: boolean) => ({ ...S.btn, ...(active ? S.btnOn : {}) });

  return (
    <div style={S.page}>
      <div ref={host} style={S.canvas}>{error && <p style={S.error}>{error}</p>}</div>
      <aside style={S.panel}>
        <h1 style={S.h1}>{slab.name}</h1>
        <p style={S.meta}>Bundle {slab.bundle} · {slab.thicknessMm} mm · {slab.widthMm} × {slab.heightMm} mm</p>
        <p style={S.meta}>Waterfall island {ISLAND.L} × {ISLAND.D} × {ISLAND.H} mm</p>

        <h2 style={S.h2}>Finish</h2>
        <div style={S.row}>{(['honed', 'polished'] as Finish[]).map((f) => (
          <button key={f} style={btn(finish === f)} onClick={() => { setFinish(f); view.current?.setFinish(f); }}>{f === 'honed' ? 'Honed' : 'Polished'}</button>
        ))}</div>

        <h2 style={S.h2}>Lighting</h2>
        <div style={S.row}>{(Object.keys(LIGHT_LABELS) as LightPreset[]).map((p) => (
          <button key={p} style={btn(light === p)} onClick={() => { setLight(p); view.current?.setLight(p); }}>{LIGHT_LABELS[p]}</button>
        ))}</div>

        {over.length > 0 && <p style={S.note}>The island needs {over.length} mm more than one slab, so the bottom of the waterfall continues on the next slab in the bundle (shown mirrored, with a seam line).</p>}
        {over.depth > 0 && <p style={S.warn}>The top runs off the slab by {over.depth} mm.</p>}

        <div style={S.honesty}>
          <p>Colours are indicative. See the slab in person.</p>
          {!slab.sizeConfirmed && <p>Slab size not yet confirmed.</p>}
          <p>Rendered from a website-sized photo; sharper originals are coming.</p>
        </div>
      </aside>
    </div>
  );
}

const S: Record<string, React.CSSProperties> = {
  page: { display: 'flex', flexWrap: 'wrap', minHeight: '100dvh', background: '#f3efe9', color: '#2b2722', fontFamily: 'system-ui, sans-serif', fontSize: 16 },
  canvas: { flex: '1 1 640px', minHeight: '60dvh', position: 'relative' },
  panel: { flex: '0 1 340px', padding: 24, boxSizing: 'border-box' },
  h1: { fontFamily: 'Georgia, "Times New Roman", serif', fontWeight: 400, fontSize: 28, margin: '0 0 6px' },
  h2: { fontSize: 13, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#6b6359', margin: '24px 0 8px' },
  meta: { margin: '2px 0', color: '#6b6359', fontSize: 14 },
  row: { display: 'flex', flexWrap: 'wrap', gap: 8 },
  btn: { minHeight: 44, padding: '0 14px', fontSize: 16, border: '1px solid #cfc6ba', background: '#fff', color: '#2b2722', borderRadius: 6, cursor: 'pointer', transition: 'all 200ms' },
  btnOn: { background: '#2b2722', color: '#fff', borderColor: '#2b2722' },
  note: { marginTop: 20, fontSize: 14, color: '#6b6359' },
  warn: { marginTop: 12, fontSize: 14, color: '#b45309' },
  honesty: { marginTop: 28, paddingTop: 16, borderTop: '1px solid #ddd5ca', fontSize: 13, color: '#6b6359', lineHeight: 1.5 },
  error: { position: 'absolute', inset: 0, margin: 'auto', height: 'fit-content', maxWidth: 420, padding: 16, textAlign: 'center', color: '#b45309' },
};

import { useEffect, useMemo, useRef, useState } from 'react';
import slabs from './slabs/slabs.json';
import { createStoneScene, type Finish, type LightPreset, type ViewPreset } from './scene';
import { cornerProfile, EDGE_IDS, fitCut, fitLength, ISLAND, PROFILES, RADII, templateNet, type EdgeId, type Template } from './geometry';
import { decodeDesign, encodeDesign, type Design } from './designCode';
import { netToSlab, overflowMm, type Cut, type Rect, type Slab, type V2 } from './mapping';

const BASE = import.meta.env.BASE_URL;
const DEFAULT_L = 2200;
const PHONE = matchMedia('(max-width: 639px)').matches;
const LIGHT_LABELS: Record<LightPreset, string> = { daylight: 'Soft daylight', evening: 'Warm evening', raking: 'Raking spotlight', low: 'Lights low' };
const VIEW_LABELS: Record<ViewPreset, string> = { front: 'Front', corner: 'Corner', edge: 'Edge close-up', top: 'Top' };

// sized for the widest edge (60 mm apron), so the default never starts off the slab whichever edge is picked
const defaultCut = (t: Template, slab: Slab) => fitCut(t, 'mitred60', slab).cut;

const SLAB_IDS = slabs.map((s) => s.id);
const START_L = fitLength(slabs[0], DEFAULT_L);
const DEFAULTS: Design = {
  slab: slabs[0].id, kind: 'island', edge: 'eased', finish: slabs[0].finish as Finish, light: 'daylight', bookmatch: false,
  cut: defaultCut({ kind: 'island', L: START_L }, slabs[0]), view: 'corner', L: START_L, radius: 0, cam: null,
};
// a link with ?d=SV1.… reopens that exact view; anything unreadable falls back to the defaults
const START = decodeDesign(new URLSearchParams(location.search).get('d'), SLAB_IDS, DEFAULTS) ?? DEFAULTS;

export default function App() {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<ReturnType<typeof createStoneScene> | null>(null);
  const [slabId, setSlabId] = useState(START.slab);
  const slab = slabs.find((s) => s.id === slabId)!;
  const [kind, setKind] = useState<Template['kind']>(START.kind);
  const [L, setL] = useState(START.L);
  const [edge, setEdge] = useState<EdgeId>(START.edge);
  const [bookmatched, setBookmatched] = useState(START.bookmatch);
  const [radius, setRadius] = useState(START.radius);
  const template: Template = useMemo(() => (kind === 'island' ? { kind, L, radius } : { kind, radius }), [kind, L, radius]);
  const [cut, setCut] = useState<Cut>(START.cut);
  const [finish, setFinish] = useState<Finish>(START.finish);
  const [light, setLight] = useState<LightPreset>(START.light);
  const [camView, setCamView] = useState<ViewPreset>(START.view);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(0); // slab photos and lighting files still loading
  const [copied, setCopied] = useState(false);
  const [linkBox, setLinkBox] = useState('');
  const netInfo = useMemo(() => templateNet(template, edge, bookmatched && kind === 'island'), [template, edge, bookmatched, kind]);

  useEffect(() => {
    const v = createStoneScene(host.current!);
    view.current = v;
    v.setFinish(finish);
    track(v.setLight(light));
    v.setTemplate(template, edge);
    v.setView(camView);
    if (START.cam) v.setCamera(START.cam);
    return () => v.dispose();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setError('');
    if (view.current) track(view.current.setSlab(slab).catch(() => setError(`Slab photo not found. Copy ${slab.source.split('/').pop()} into stone-visualiser/source-slabs/ and run npm run prep.`)));
  }, [slab]);

  // keep the address in step, so copying it shares this exact view (replaceState: no history entry per drag)
  useEffect(() => {
    const code = encodeDesign(design(null), SLAB_IDS);
    history.replaceState(null, '', `${location.pathname}?d=${code}`);
  }, [slabId, kind, edge, finish, light, bookmatched, cut, camView, L, radius]);

  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } view.current?.setTemplate(template, edge); }, [template, edge]);
  useEffect(() => { view.current?.setCut(cut, netInfo.pivot, netInfo.seamZ); }, [cut, netInfo]);

  function track(p: Promise<unknown>) {
    setLoading((n) => n + 1);
    p.catch(() => {}).finally(() => setLoading((n) => n - 1));
  }
  const design = (cam: number[] | null): Design => ({ slab: slabId, kind, edge, finish, light, bookmatch: bookmatched, cut, view: camView, L, radius, cam });
  const copyLink = async () => {
    const url = `${location.origin}${location.pathname}?d=${encodeDesign(design(view.current?.getCamera() ?? null), SLAB_IDS)}`;
    history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url);
      setLinkBox(''); setCopied(true); setTimeout(() => setCopied(false), 2000);
    } catch { setLinkBox(url); } // copying is often blocked inside a frame: show the link to copy by hand
  };

  const over = overflowMm(netInfo.rects, cut, netInfo.pivot, slab);
  // a length or edge change that pushes the cut off the slab re-places it, if a fitting cut exists
  const refit = (t: Template, e: EdgeId) => {
    const n = templateNet(t, e, false);
    if (overflowMm(n.rects, cut, n.pivot, slab) > 0) { const f = fitCut(t, e, slab); if (f.fits) setCut(f.cut); }
  };
  const changeL = (next: number) => { setL(next); refit({ kind: 'island', L: next }, edge); };
  const changeEdge = (next: EdgeId) => { setEdge(next); refit(template, next); };
  const fallback = cornerProfile(edge, radius).fallback;
  const btn = (active: boolean) => ({ ...S.btn, ...(active ? S.btnOn : {}) });
  const chooseKind = (k: Template['kind']) => {
    if (k === kind) return;
    setKind(k); setCamView('corner'); setCut(defaultCut(k === 'island' ? { kind: k, L } : { kind: k }, slab));
  };
  const chooseSlab = (id: string) => {
    const next = slabs.find((s) => s.id === id)!;
    const nextT: Template = kind === 'island' ? { kind, L: fitLength(next, L) } : template;
    if (nextT.kind === 'island') setL(nextT.L);
    setSlabId(id); setCut(defaultCut(nextT, next));
  };
  const showView = (v: ViewPreset) => { setCamView(v); view.current?.setView(v); };
  const reset = () => {
    const L0 = fitLength(slab, DEFAULT_L);
    setL(L0); setBookmatched(false);
    setCut(defaultCut(kind === 'island' ? { kind, L: L0 } : { kind }, slab));
    showView('corner');
  };

  return (
    <div style={S.page}>
      <div ref={host} style={S.canvas}>{error ? <p style={S.error}>{error}</p> : loading > 0 && <p style={S.loading}>Loading slab…</p>}</div>
      <aside style={S.panel}>
        {slabs.length > 1 && <select value={slabId} onChange={(e) => chooseSlab(e.target.value)} style={{ ...S.select, marginBottom: 12 }} aria-label="Slab">
          {slabs.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.bundle})</option>)}
        </select>}
        <h1 style={S.h1}>{slab.name}</h1>
        <p style={S.meta}>Bundle {slab.bundle} · {slab.thicknessMm} mm · {slab.widthMm} × {slab.heightMm} mm</p>

        <h2 style={S.h2}>Template</h2>
        <div style={S.row}>
          <button style={btn(kind === 'island')} onClick={() => chooseKind('island')}>Waterfall island</button>
          <button style={btn(kind === 'studio')} onClick={() => chooseKind('studio')}>Edge studio</button>
        </div>
        {kind === 'island' && <>
          <label style={S.label}>Length {L} mm · depth {ISLAND.D} · height {ISLAND.H}
            <input type="range" min={1800} max={3600} step={100} value={L} onChange={(e) => changeL(Number(e.target.value))} style={S.range} />
          </label>
          <div style={S.row}><button style={btn(bookmatched)} onClick={() => setBookmatched(!bookmatched)}>Bookmatch {bookmatched ? 'on' : 'off'}</button></div>
        </>}

        <h2 style={S.h2}>Edge</h2>
        <select value={edge} onChange={(e) => changeEdge(e.target.value as EdgeId)} style={S.select} aria-label="Edge profile">
          {EDGE_IDS.map((id) => <option key={id} value={id}>{PROFILES[id].label}</option>)}
        </select>

        <h2 style={S.h2}>Corner</h2>
        <div style={S.row}>{RADII.map((r) => (
          <button key={r} style={btn(radius === r)} onClick={() => setRadius(r)}>{r ? `${r} mm radius` : 'Square'}</button>
        ))}</div>
        {fallback && <p style={S.warn}>A seamless mitre can't follow a curve; masons would use a solid edge or a laminated curve. The curves are shown laminated.</p>}
        {radius > 0 && kind === 'island' && <p style={S.note}>The waterfall end stays square: a mitred waterfall fold can't follow a curve.</p>}

        <h2 style={S.h2}>Cut on the slab</h2>
        <SlabMap slab={slab} cut={cut} rects={netInfo.rects} pivot={netInfo.pivot} over={over > 0} onMove={(dx, dy) => setCut((c) => ({ ...c, x: c.x + dx, y: c.y + dy }))} />
        <div style={{ ...S.row, marginTop: 8 }}>
          <button style={S.btn} onClick={() => setCut((c) => ({ ...c, rot: c.rot - 1 }))} aria-label="Rotate the cut left">⟲ 90°</button>
          <button style={S.btn} onClick={() => setCut((c) => ({ ...c, rot: c.rot + 1 }))} aria-label="Rotate the cut right">⟳ 90°</button>
          {/* the pivot is the net's centre, so this puts the net's centre on the slab's centre at any rotation */}
          <button style={S.btn} onClick={() => setCut((c) => ({ ...c, x: Math.round(slab.widthMm / 2 - netInfo.pivot[0]), y: Math.round(slab.heightMm / 2 - netInfo.pivot[1]) }))}>Centre cut</button>
        </div>
        <label style={S.label}>Fine angle {cut.fine}°
          <input type="range" min={-10} max={10} step={0.5} value={cut.fine} onChange={(e) => setCut((c) => ({ ...c, fine: Number(e.target.value) }))} style={S.range} />
        </label>
        {over > 0 && <p style={S.warn}>The cut runs {over} mm past the slab edge. It continues on the next slab in bundle (assumed), shown mirrored, with a seam line where they meet.</p>}

        <h2 style={S.h2}>Finish</h2>
        <div style={S.row}>{(['honed', 'polished'] as Finish[]).map((f) => (
          <button key={f} style={btn(finish === f)} onClick={() => { setFinish(f); view.current?.setFinish(f); }}>{f === 'honed' ? 'Honed' : 'Polished'}</button>
        ))}</div>

        <h2 style={S.h2}>Lighting</h2>
        <div style={S.row}>{(Object.keys(LIGHT_LABELS) as LightPreset[]).map((p) => (
          <button key={p} style={btn(light === p)} onClick={() => { setLight(p); if (view.current) track(view.current.setLight(p)); }}>{LIGHT_LABELS[p]}</button>
        ))}</div>

        <h2 style={S.h2}>View</h2>
        <div style={S.row}>
          {(Object.keys(VIEW_LABELS) as ViewPreset[]).map((v) => <button key={v} style={btn(camView === v)} onClick={() => showView(v)}>{VIEW_LABELS[v]}</button>)}
          <button style={S.btn} onClick={() => view.current?.fit()} title="Fit the piece to the view (or double-click the view)">Fit</button>
          <button style={S.btn} onClick={() => view.current?.zoom(0.8)} aria-label="Zoom in">+</button>
          <button style={S.btn} onClick={() => view.current?.zoom(1.25)} aria-label="Zoom out">−</button>
          <button style={S.btn} onClick={reset}>Reset</button>
          <button style={S.btn} onClick={copyLink} aria-live="polite">{copied ? 'Link copied' : 'Copy link'}</button>
        </div>
        {linkBox && <input readOnly value={linkBox} aria-label="Link to this view" style={{ ...S.select, marginTop: 8 }} ref={(el) => el?.select()} onFocus={(e) => e.target.select()} />}

        <div style={S.honesty}>
          <p>Colours are indicative. See the slab in person.</p>
          {!slab.sizeConfirmed && <p>Slab size not yet confirmed.</p>}
          <p>Edge sizes are typical industry values. The chosen edge runs around every exposed edge.</p>
          {bookmatched && kind === 'island' && <p>Bookmatch assumes the next slab in the bundle matches this one, mirrored.</p>}
          <p>Rendered from a website-sized photo; sharper originals are coming.</p>
        </div>
      </aside>
    </div>
  );
}

/** The whole slab with the net outlined on it. Drag to move the cut. */
function SlabMap({ slab, cut, rects, pivot, over, onMove }: { slab: Slab & { texture: string }; cut: Cut; rects: Rect[]; pivot: V2; over: boolean; onMove: (dx: number, dy: number) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const img = useRef<HTMLImageElement | null>(null);
  const drag = useRef<[number, number] | null>(null);
  const [, setLoaded] = useState(0);
  const W = PHONE ? Math.min(window.innerWidth - 48, 560) : 292, scale = W / slab.widthMm, H = Math.round(slab.heightMm * scale);

  useEffect(() => {
    const i = new Image();
    i.onload = () => setLoaded((n) => n + 1);
    i.src = BASE + slab.texture.replace(/\.jpg$/, '-2048.jpg');
    img.current = i;
  }, [slab.texture]);

  useEffect(() => {
    const c = canvas.current!, ctx = c.getContext('2d')!, dpr = window.devicePixelRatio || 1;
    c.width = W * dpr; c.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ddd5ca'; ctx.fillRect(0, 0, W, H);
    if (img.current?.complete && img.current.naturalWidth) ctx.drawImage(img.current, 0, 0, W, H);
    ctx.lineWidth = 2; ctx.strokeStyle = over ? '#ef4444' : '#ffffff';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 3;
    for (const [x0, z0, x1, z1] of rects) {
      ctx.beginPath();
      ([[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as V2[]).forEach((p, i) => {
        const [x, y] = netToSlab(p, cut, pivot);
        ctx[i ? 'lineTo' : 'moveTo'](x * scale, y * scale);
      });
      ctx.closePath(); ctx.stroke();
    }
  });

  return (
    <canvas ref={canvas} style={{ width: W, height: H, display: 'block', borderRadius: 4, cursor: 'grab', touchAction: 'none' }}
      aria-label="Slab map: drag to move the cut"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = [e.clientX, e.clientY]; }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const dx = Math.round((e.clientX - drag.current[0]) / scale), dy = Math.round((e.clientY - drag.current[1]) / scale);
        if (!dx && !dy) return;
        drag.current = [drag.current[0] + dx * scale, drag.current[1] + dy * scale];
        onMove(dx, dy);
      }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} />
  );
}

const S: Record<string, React.CSSProperties> = {
  page: { display: 'flex', flexWrap: PHONE ? 'wrap' : 'nowrap', minHeight: '100dvh', background: '#f3efe9', color: '#2b2722', fontFamily: 'system-ui, sans-serif', fontSize: 16 },
  // in a frame the page sets our height from our content, so a viewport-relative canvas would chase its own tail
  // minWidth 0 + overflow hidden: three.js sizes its canvas in px, which would otherwise stop this box shrinking and push the panel below
  canvas: { flex: '1 1 640px', minWidth: 0, overflow: 'hidden', minHeight: window.parent !== window ? (PHONE ? 420 : 560) : PHONE ? '55dvh' : '60dvh', position: 'relative' },
  panel: { flex: PHONE ? '1 1 100%' : '0 0 340px', padding: 24, boxSizing: 'border-box' },
  h1: { fontFamily: 'Georgia, "Times New Roman", serif', fontWeight: 400, fontSize: 28, margin: '0 0 6px' },
  h2: { fontSize: 13, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#6b6359', margin: '24px 0 8px' },
  meta: { margin: '2px 0', color: '#6b6359', fontSize: 14 },
  row: { display: 'flex', flexWrap: 'wrap', gap: 8 },
  btn: { minHeight: 44, padding: '0 14px', fontSize: 16, border: '1px solid #cfc6ba', background: '#fff', color: '#2b2722', borderRadius: 6, cursor: 'pointer', transition: 'all 200ms' },
  btnOn: { background: '#2b2722', color: '#fff', borderColor: '#2b2722' },
  label: { display: 'block', marginTop: 12, fontSize: 14, color: '#6b6359' },
  range: { display: 'block', width: '100%', minHeight: 44 },
  select: { width: '100%', minHeight: 44, fontSize: 16, padding: '0 10px', border: '1px solid #cfc6ba', borderRadius: 6, background: '#fff', color: '#2b2722' },
  note: { marginTop: 8, fontSize: 14, color: '#6b6359' },
  warn: { marginTop: 12, fontSize: 14, color: '#b45309' },
  honesty: { marginTop: 28, paddingTop: 16, borderTop: '1px solid #ddd5ca', fontSize: 13, color: '#6b6359', lineHeight: 1.5 },
  loading: { position: 'absolute', top: 16, left: 16, margin: 0, padding: '6px 12px', borderRadius: 6, background: 'rgba(243,239,233,0.85)', color: '#6b6359', fontSize: 14 },
  error: { position: 'absolute', inset: 0, margin: 'auto', height: 'fit-content', maxWidth: 420, padding: 16, textAlign: 'center', color: '#b45309' },
};

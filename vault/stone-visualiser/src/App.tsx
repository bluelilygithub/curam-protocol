import { useEffect, useMemo, useRef, useState } from 'react';
import slabs from './slabs/slabs.json';
import { createStoneScene, type Finish, type LightPreset, type ViewPreset } from './scene';
import { cornerProfile, EDGE_IDS, fitCut, fitLength, ISLAND, PROFILES, RADII, templateNet, type EdgeId, type Template } from './geometry';
import { CornerIcon, FinishIcon, Glyph, ProfileIcon, TemplateIcon } from './icons';
import { decodeDesign, encodeDesign, type Design } from './designCode';
import { netToSlab, overflowMm, type Cut, type Rect, type Slab, type V2 } from './mapping';

const BASE = import.meta.env.BASE_URL;
const DEFAULT_L = 2200;
const PHONE = matchMedia('(max-width: 639px)').matches;
const FRAMED = window.parent !== window;
// docked: panel fixed at the right, full height, scrolling on its own. Not on phones, and not in a frame (a frame is as tall as its content)
const DOCKED = !PHONE && !FRAMED;
const PANEL_W = 300;
// one tile per profile, except the mitred aprons, which share a tile and pick their depth with chips
const MITRED = EDGE_IDS.filter((id) => PROFILES[id].kind === 'mitred');
const EDGE_TILES = EDGE_IDS.filter((id) => PROFILES[id].kind !== 'mitred' || id === MITRED[0]);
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
  const tile = (on: boolean): React.CSSProperties => ({ ...S.tile, ...(on ? S.on : {}) });
  const small = (on: boolean): React.CSSProperties => ({ ...S.small, ...(on ? S.on : {}) });
  const icon: React.CSSProperties = { ...S.small, width: 44, justifyContent: 'center', padding: 0 };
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
        {slabs.length > 1 && <select value={slabId} onChange={(e) => chooseSlab(e.target.value)} style={S.select} aria-label="Slab">
          {slabs.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.bundle})</option>)}
        </select>}
        <h1 style={S.h1}>{slab.name}</h1>
        <p style={S.meta}>Bundle {slab.bundle} · {slab.thicknessMm} mm · {slab.widthMm} × {slab.heightMm} mm</p>

        <h2 style={S.h2}>Template</h2>
        <div style={S.grid2}>
          {(['island', 'studio'] as const).map((k) => (
            <button key={k} className="sv-btn" style={tile(kind === k)} onClick={() => chooseKind(k)}>
              <TemplateIcon kind={k} /><span>{k === 'island' ? 'Waterfall island' : 'Edge studio'}</span>
            </button>
          ))}
        </div>
        {kind === 'island' && <>
          <label style={S.label}>Length {L} mm · Depth {ISLAND.D} mm · Height {ISLAND.H} mm
            <input className="sv-range" type="range" min={1800} max={3600} step={100} value={L} onChange={(e) => changeL(Number(e.target.value))} />
          </label>
          <button className="sv-btn" style={small(bookmatched)} onClick={() => setBookmatched(!bookmatched)}><Glyph name="book" />Bookmatch {bookmatched ? 'on' : 'off'}</button>
        </>}

        <h2 style={S.h2}>Edge</h2>
        <div style={S.grid3}>
          {EDGE_TILES.map((id) => {
            const on = PROFILES[edge].kind === 'mitred' ? PROFILES[id].kind === 'mitred' : edge === id;
            return (
              <button key={id} className="sv-btn" style={tile(on)} onClick={() => !on && changeEdge(id)}>
                <ProfileIcon id={on ? edge : id} /><span>{PROFILES[id].kind === 'mitred' ? 'Mitred apron' : PROFILES[id].label}</span>
              </button>
            );
          })}
        </div>
        {PROFILES[edge].kind === 'mitred' && <div style={{ ...S.row, marginTop: 8 }}>
          {MITRED.map((id) => <button key={id} className="sv-btn" style={small(edge === id)} onClick={() => changeEdge(id)}>{(PROFILES[id] as { apron?: number }).apron} mm</button>)}
        </div>}

        <h2 style={S.h2}>Corner</h2>
        <div style={S.grid3}>{RADII.map((r) => (
          <button key={r} className="sv-btn" style={tile(radius === r)} onClick={() => setRadius(r)}><CornerIcon radius={r} /><span>{r ? `${r} mm radius` : 'Square'}</span></button>
        ))}</div>
        {fallback && <p style={S.warn}>A seamless mitre can't follow a curve; masons would use a solid edge or a laminated curve. The curves are shown laminated.</p>}
        {radius > 0 && kind === 'island' && <p style={S.note}>The waterfall end stays square: a mitred waterfall fold can't follow a curve.</p>}

        <h2 style={S.h2}>Cut on the slab</h2>
        <SlabMap slab={slab} cut={cut} rects={netInfo.rects} pivot={netInfo.pivot} over={over > 0} onMove={(dx, dy) => setCut((c) => ({ ...c, x: c.x + dx, y: c.y + dy }))} />
        <div style={{ ...S.row, marginTop: 8 }}>
          <button className="sv-btn" style={icon} onClick={() => setCut((c) => ({ ...c, rot: c.rot - 1 }))} aria-label="Rotate the cut left 90°" title="Rotate left 90°"><Glyph name="rotL" /></button>
          <button className="sv-btn" style={icon} onClick={() => setCut((c) => ({ ...c, rot: c.rot + 1 }))} aria-label="Rotate the cut right 90°" title="Rotate right 90°"><Glyph name="rotR" /></button>
          {/* the pivot is the net's centre, so this puts the net's centre on the slab's centre at any rotation */}
          <button className="sv-btn" style={small(false)} onClick={() => setCut((c) => ({ ...c, x: Math.round(slab.widthMm / 2 - netInfo.pivot[0]), y: Math.round(slab.heightMm / 2 - netInfo.pivot[1]) }))}><Glyph name="centre" />Centre cut</button>
        </div>
        <label style={S.label}>Fine angle {cut.fine}°
          <input className="sv-range" type="range" min={-10} max={10} step={0.5} value={cut.fine} onChange={(e) => setCut((c) => ({ ...c, fine: Number(e.target.value) }))} />
        </label>
        {over > 0 && <p style={S.warn}>The cut runs {over} mm past the slab edge. It continues on the next slab in bundle (assumed), shown mirrored, with a seam line where they meet.</p>}

        <h2 style={S.h2}>Finish</h2>
        <div style={S.grid2}>{(['honed', 'polished'] as Finish[]).map((f) => (
          <button key={f} className="sv-btn" style={tile(finish === f)} onClick={() => { setFinish(f); view.current?.setFinish(f); }}><FinishIcon polished={f === 'polished'} /><span>{f === 'honed' ? 'Honed' : 'Polished'}</span></button>
        ))}</div>

        <h2 style={S.h2}>Lighting</h2>
        <div style={S.grid2}>{(Object.keys(LIGHT_LABELS) as LightPreset[]).map((p) => (
          <button key={p} className="sv-btn" style={small(light === p)} onClick={() => { setLight(p); if (view.current) track(view.current.setLight(p)); }}><Glyph name={p} />{LIGHT_LABELS[p]}</button>
        ))}</div>

        <h2 style={S.h2}>View</h2>
        <div style={S.grid2}>
          {(Object.keys(VIEW_LABELS) as ViewPreset[]).map((v) => <button key={v} className="sv-btn" style={small(camView === v)} onClick={() => showView(v)}><Glyph name={v} />{VIEW_LABELS[v]}</button>)}
        </div>
        <div style={{ ...S.row, marginTop: 8 }}>
          <button className="sv-btn" style={small(false)} onClick={() => view.current?.fit()} title="Fit the piece to the view (or double-click the view)"><Glyph name="fit" />Fit</button>
          <button className="sv-btn" style={icon} onClick={() => view.current?.zoom(1.25)} aria-label="Zoom out" title="Zoom out">−</button>
          <button className="sv-btn" style={icon} onClick={() => view.current?.zoom(0.8)} aria-label="Zoom in" title="Zoom in">+</button>
          <button className="sv-btn" style={small(false)} onClick={reset}>Reset</button>
          <button className="sv-btn" style={small(false)} onClick={copyLink} aria-live="polite"><Glyph name="link" />{copied ? 'Link copied' : 'Copy link'}</button>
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
  const W = PHONE ? Math.min(window.innerWidth - 40, 560) : PANEL_W - 40, scale = W / slab.widthMm, H = Math.round(slab.heightMm * scale);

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
    ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]); ctx.strokeStyle = over ? '#ef4444' : '#ffffff';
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

const INK = '#2b2722', MUTED = '#6b6359', LINE = '#dedad4';
const TXT = PHONE ? 16 : 12; // touch-safe: 16 px on phones (iPhones zoom into smaller inputs); buttons stay 44 px tall
const S: Record<string, React.CSSProperties> = {
  page: DOCKED
    ? { display: 'flex', height: '100vh', overflow: 'hidden', background: '#fff', color: INK, fontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif', fontWeight: 300 }
    : { display: 'flex', flexWrap: PHONE ? 'wrap' : 'nowrap', minHeight: '100dvh', background: '#fff', color: INK, fontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif', fontWeight: 300 },
  // minWidth 0 + overflow hidden: three.js sizes its canvas in px, which would otherwise stop this box shrinking and push the panel below
  canvas: { flex: '1 1 640px', minWidth: 0, overflow: 'hidden', position: 'relative', ...(DOCKED ? { height: '100%' } : { minHeight: FRAMED ? (PHONE ? 420 : 560) : '55dvh' }) },
  panel: { flex: PHONE ? '1 1 100%' : `0 0 ${PANEL_W}px`, padding: '16px 20px 32px', boxSizing: 'border-box', background: '#f6f5f3', borderLeft: PHONE ? 'none' : `1px solid ${LINE}`, fontSize: TXT, ...(DOCKED ? { height: '100%', overflowY: 'auto' } : {}) },
  h1: { fontFamily: 'Georgia, "Times New Roman", serif', fontWeight: 400, fontSize: 22, margin: '14px 0 4px' },
  h2: { fontSize: 10, fontWeight: 500, letterSpacing: '0.2em', textTransform: 'uppercase', color: MUTED, margin: '22px 0 8px' },
  meta: { margin: 0, color: MUTED, fontSize: 11 },
  row: { display: 'flex', flexWrap: 'wrap', gap: 6 },
  grid2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 },
  grid3: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 },
  tile: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 64, padding: '8px 4px', fontSize: TXT - 1, lineHeight: 1.25, fontWeight: 300, textAlign: 'center', border: `1px solid ${LINE}`, background: '#fff', color: INK, borderRadius: 0, cursor: 'pointer', fontFamily: 'inherit' },
  small: { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 10px', fontSize: TXT, fontWeight: 300, border: `1px solid ${LINE}`, background: '#fff', color: INK, borderRadius: 0, cursor: 'pointer', fontFamily: 'inherit' },
  on: { border: `1.5px solid ${INK}` },
  label: { display: 'block', marginTop: 10, fontSize: TXT - 1, color: MUTED },
  select: { width: '100%', minHeight: 44, fontSize: PHONE ? 16 : 13, padding: '0 10px', border: `1px solid ${LINE}`, borderRadius: 0, background: '#fff', color: INK, fontFamily: 'inherit' },
  note: { marginTop: 8, fontSize: TXT, color: MUTED },
  warn: { marginTop: 8, fontSize: TXT, color: '#b45309' },
  honesty: { marginTop: 24, paddingTop: 12, borderTop: `1px solid ${LINE}`, fontSize: 11, color: MUTED, lineHeight: 1.5 },
  loading: { position: 'absolute', top: 16, left: 16, margin: 0, padding: '6px 12px', background: 'rgba(255,255,255,0.9)', border: `1px solid ${LINE}`, color: MUTED, fontSize: 12 },
  error: { position: 'absolute', inset: 0, margin: 'auto', height: 'fit-content', maxWidth: 420, padding: 16, textAlign: 'center', color: '#b45309' },
};

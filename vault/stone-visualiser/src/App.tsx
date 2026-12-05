import { useEffect, useMemo, useRef, useState } from 'react';
import slabs from './slabs/slabs.json';
import { createStoneScene, type Finish, type LightPreset, type ViewPreset } from './scene';
import { cornerProfile, EDGE_IDS, fitCut, fitLength, ISLAND, PROFILES, RADII, templateNet, type EdgeId, type Template } from './geometry';
import { Tip } from './Tip';
import { designPdfBytes } from './pdf';
import { InfoModal, Tour } from './help';
import { Chat } from './Chat';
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
const LIGHT_TIPS: Record<LightPreset, string> = { daylight: 'Soft window light.', evening: 'Warm downlights, about 2,700 K.', raking: 'A low light skimming the top: shows an edge best.', low: 'A dim room.' };
const EDGE_TIPS: Partial<Record<string, string>> = { mitred: 'A deeper front, mitred so the veins fold on unbroken. Pick the depth below.', laminated: 'A strip glued under the edge, cut from elsewhere on the slab, so its veins do not match.' };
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
  const [note, setNote] = useState('');
  const [info, setInfo] = useState(false);
  const [tour, setTour] = useState(false);
  const [chat, setChat] = useState(false);
  const [decor, setDecor] = useState(false);
  useEffect(() => { if (kind !== 'island') setDecor(false); }, [kind]);
  useEffect(() => { view.current?.setDecor(decor && kind === 'island'); }, [decor, kind]);
  const [mailOn, setMailOn] = useState(false); // only inside Vault, after the parent says so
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

  // Vault's guide (the /stone page that frames this) asks to show a section: scroll to it and mark it for a moment. Same origin only.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.data?.type !== 'sv-guide') return;
      scrollGuide(String(e.data.id));
    };
    addEventListener('message', onMsg);
    const onMail = (e: MessageEvent) => {
      if (e.origin !== location.origin) return;
      if (e.data?.type === 'sv-enabled') setMailOn(true);
      if (e.data?.type === 'sv-email-result') setNote(e.data.ok ? 'PDF emailed to you' : 'Could not email');
    };
    addEventListener('message', onMail);
    if (FRAMED) parent.postMessage({ type: 'sv-ready' }, location.origin);
    return () => { removeEventListener('message', onMsg); removeEventListener('message', onMail); };
  }, []);

  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } view.current?.setTemplate(template, edge); }, [template, edge]);
  useEffect(() => { view.current?.setCut(cut, netInfo.pivot, netInfo.seamZ); }, [cut, netInfo]);

  function track(p: Promise<unknown>) {
    setLoading((n) => n + 1);
    p.catch(() => {}).finally(() => setLoading((n) => n - 1));
  }
  const say = (t: string) => { setNote(t); setTimeout(() => setNote(''), 2500); };
  const designLink = (cam: number[] | null) => `${location.origin}${location.pathname}?d=${encodeDesign(design(cam), SLAB_IDS)}`;
  const mailPdf = async () => {
    say('Preparing PDF…');
    try {
      const snap = view.current?.snapshot() ?? '';
      const pdf = await designPdfBytes(design(view.current?.getCamera() ?? null), slab, snap, designLink(view.current?.getCamera() ?? null));
      const b64 = btoa(Array.from(pdf, (b) => String.fromCharCode(b)).join(''));
      parent.postMessage({ type: 'sv-email', pdf: b64, title: `${slab.name} — ${kind === 'island' ? `${L} mm island` : 'Edge studio'}`, link: designLink(view.current?.getCamera() ?? null) }, location.origin);
    } catch { say('Could not make the PDF'); }
  };
  const downloadPdf = async () => {
    say('Preparing PDF…');
    try {
      const snap = view.current?.snapshot() ?? '';
      const pdf = await designPdfBytes(design(view.current?.getCamera() ?? null), slab, snap, designLink(view.current?.getCamera() ?? null));
      const url = URL.createObjectURL(new Blob([pdf as unknown as BlobPart], { type: 'application/pdf' }));
      const a = document.createElement('a'); a.href = url; a.download = `${slab.name.replace(/\s+/g, '-')}-${kind}-${L || 'studio'}.pdf`;
      a.click(); URL.revokeObjectURL(url); say('PDF downloaded');
    } catch { say('Could not make the PDF'); }
  };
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
      <div ref={host} style={S.canvas}>
        {error ? <p style={S.error}>{error}</p> : loading > 0 && <p style={S.loading}>Loading slab…</p>}
        <div data-guide="icons" style={{ position: 'absolute', top: 12, right: 12, display: 'flex', gap: 8, zIndex: 30, alignItems: 'center' }}>
          <Tip text="Copy a link that reopens exactly this view."><button className="sv-icbtn" onClick={() => { copyLink(); say('Link copied'); }} aria-label="Copy link"><Glyph name="copy" size={19} /></button></Tip>
          <Tip text="Download this design as a one-page PDF."><button className="sv-icbtn" onClick={downloadPdf} aria-label="Download PDF"><Glyph name="pdf" size={19} /></button></Tip>
          {mailOn && <Tip text="Email this design PDF to your own address."><button className="sv-icbtn" onClick={mailPdf} aria-label="Email PDF to me"><Glyph name="email" size={19} /></button></Tip>}
          {kind === 'island' && <Tip text={decor ? 'Back to the free 3D view.' : 'See the island dressed for a formal dinner, in the light you have chosen, from a fixed viewpoint.'}><button className="sv-icbtn" onClick={() => setDecor((d) => !d)} aria-label="Decorate" aria-pressed={decor} style={decor ? { outline: '2px solid #9B5B46' } : undefined}><Glyph name="decor" size={19} /></button></Tip>}
          <Tip text="A quick tour of the panel."><button className="sv-icbtn" onClick={() => setTour(true)} aria-label="Tour"><Glyph name="tour" size={19} /></button></Tip>
          <Tip text="How the Stone Visualiser works."><button className="sv-icbtn" onClick={() => setInfo(true)} aria-label="Info"><Glyph name="info" size={19} /></button></Tip>
          {note && <span style={{ fontSize: 11, color: MUTED, background: 'rgba(255,255,255,0.8)', padding: '3px 8px', borderRadius: 6 }}>{note}</span>}
        </div>
        {!FRAMED && <button className="sv-btn sv-round" onClick={() => setChat(true)} aria-label="Ask the guide chat" style={{ position: 'absolute', bottom: 16, right: 16, zIndex: 30 }}><Glyph name="chat" size={22} /></button>}
      </div>
      <aside style={S.panel}>
        <div data-guide="slab">{slabs.length > 1 && <Tip text="Pick the photographed slab. The cut resets, and the island shortens if it no longer fits."><select value={slabId} onChange={(e) => chooseSlab(e.target.value)} style={S.select} aria-label="Slab">
          {slabs.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.bundle})</option>)}
        </select></Tip>}
        <h1 style={S.h1}>{slab.name}</h1>
        <p style={S.meta}>Bundle {slab.bundle} · {slab.thicknessMm} mm · {slab.widthMm} × {slab.heightMm} mm</p></div>

        <h2 style={S.h2}>Template</h2>
        <div style={S.grid2} data-guide="template">
          {(['island', 'studio'] as const).map((k) => (
            <Tip key={k} text={k === 'island' ? 'A benchtop whose end folds down to the floor, mitred so the veins run on.' : 'A close-up 600 × 600 mm benchtop corner, for judging an edge.'}><button className="sv-btn" style={tile(kind === k)} onClick={() => chooseKind(k)}>
              <TemplateIcon kind={k} /><span>{k === 'island' ? 'Waterfall island' : 'Edge studio'}</span>
            </button></Tip>
          ))}
        </div>
        {kind === 'island' && <>
          <label style={S.label} data-guide="length">Length {L} mm · Depth {ISLAND.D} mm · Height {ISLAND.H} mm
            <Tip text="Island length, 1800 to 3600 mm. Past one slab, a seam shows where the next slab starts."><input className="sv-range" type="range" min={1800} max={3600} step={100} value={L} onChange={(e) => changeL(Number(e.target.value))} /></Tip>
          </label>
          <Tip text="Mirror the back half of the top onto the front half, meeting at a seam (assumes a matching next slab)."><button data-guide="bookmatch" className="sv-btn" style={small(bookmatched)} onClick={() => setBookmatched(!bookmatched)}><Glyph name="book" />Bookmatch {bookmatched ? 'on' : 'off'}</button></Tip>
        </>}

        <h2 style={S.h2}>Edge</h2>
        <div style={S.grid3} data-guide="edge">
          {EDGE_TILES.map((id) => {
            const on = PROFILES[edge].kind === 'mitred' ? PROFILES[id].kind === 'mitred' : edge === id;
            return (
              <Tip key={id} text={EDGE_TIPS[PROFILES[id].kind] ?? `${PROFILES[id].label} edge, drawn from its real cross-section. Typical industry size.`}><button className="sv-btn" style={tile(on)} onClick={() => !on && changeEdge(id)}>
                <ProfileIcon id={on ? edge : id} /><span>{PROFILES[id].kind === 'mitred' ? 'Mitred apron' : PROFILES[id].label}</span>
              </button></Tip>
            );
          })}
        </div>
        {PROFILES[edge].kind === 'mitred' && <div style={{ ...S.row, marginTop: 8 }} data-guide="mitred-depth">
          {MITRED.map((id) => <Tip key={id} text="Apron depth. 20 mm is the slab itself, mitred so the veins wrap."><button className="sv-btn" style={small(edge === id)} onClick={() => changeEdge(id)}>{(PROFILES[id] as { apron?: number }).apron} mm</button></Tip>)}
        </div>}

        <h2 style={S.h2}>Corner</h2>
        <div style={S.grid3} data-guide="corner">{RADII.map((r) => (
          <Tip key={r} text={r ? `Round the free corners to ${r} mm. The profile follows the curve; the waterfall end stays square.` : 'Square corners.'}><button className="sv-btn" style={tile(radius === r)} onClick={() => setRadius(r)}><CornerIcon radius={r} /><span>{r ? `${r} mm radius` : 'Square'}</span></button></Tip>
        ))}</div>
        {fallback && <p style={S.warn}>A seamless mitre can't follow a curve; masons would use a solid edge or a laminated curve. The curves are shown laminated.</p>}
        {radius > 0 && kind === 'island' && <p style={S.note}>The waterfall end stays square: a mitred waterfall fold can't follow a curve.</p>}

        <h2 style={S.h2}>Cut on the slab</h2>
        <div data-guide="cut"><SlabMap slab={slab} cut={cut} rects={netInfo.rects} pivot={netInfo.pivot} over={over > 0} onMove={(dx, dy) => setCut((c) => ({ ...c, x: c.x + dx, y: c.y + dy }))} /></div>
        <div style={{ ...S.row, marginTop: 8 }}>
          <span data-guide="rotate-cut" style={S.row}>
            <Tip text="Rotate the cut 90° left on the slab."><button className="sv-btn" style={icon} onClick={() => setCut((c) => ({ ...c, rot: c.rot - 1 }))} aria-label="Rotate the cut left 90°"><Glyph name="rotL" /></button></Tip>
            <Tip text="Rotate the cut 90° right on the slab."><button className="sv-btn" style={icon} onClick={() => setCut((c) => ({ ...c, rot: c.rot + 1 }))} aria-label="Rotate the cut right 90°"><Glyph name="rotR" /></button></Tip>
          </span>
          {/* the pivot is the net's centre, so this puts the net's centre on the slab's centre at any rotation */}
          <Tip text="Put the middle of the pieces on the middle of the slab."><button data-guide="centre-cut" className="sv-btn" style={small(false)} onClick={() => setCut((c) => ({ ...c, x: Math.round(slab.widthMm / 2 - netInfo.pivot[0]), y: Math.round(slab.heightMm / 2 - netInfo.pivot[1]) }))}><Glyph name="centre" />Centre cut</button></Tip>
        </div>
        <label style={S.label} data-guide="fine-angle">Fine angle {cut.fine}°
          <Tip text="Turn the cut up to 10° either way, to line the veins up with an edge."><input className="sv-range" type="range" min={-10} max={10} step={0.5} value={cut.fine} onChange={(e) => setCut((c) => ({ ...c, fine: Number(e.target.value) }))} /></Tip>
        </label>
        {over > 0 && <p style={S.warn}>The cut runs {over} mm past the slab edge. It continues on the next slab in bundle (assumed), shown mirrored, with a seam line where they meet.</p>}

        <h2 style={S.h2}>Finish</h2>
        <div style={S.grid2} data-guide="finish">{(['honed', 'polished'] as Finish[]).map((f) => (
          <Tip key={f} text={f === 'honed' ? 'Matt, how both slabs are sold.' : 'Glossy, with reflections.'}><button className="sv-btn" style={tile(finish === f)} onClick={() => { setFinish(f); view.current?.setFinish(f); }}><FinishIcon polished={f === 'polished'} /><span>{f === 'honed' ? 'Honed' : 'Polished'}</span></button></Tip>
        ))}</div>

        <h2 style={S.h2}>Lighting</h2>
        <div style={S.grid2} data-guide="lighting">{(Object.keys(LIGHT_LABELS) as LightPreset[]).map((p) => (
          <Tip key={p} text={LIGHT_TIPS[p]}><button className="sv-btn" style={small(light === p)} onClick={() => { setLight(p); if (view.current) track(view.current.setLight(p)); }}><Glyph name={p} />{LIGHT_LABELS[p]}</button></Tip>
        ))}</div>

        <h2 style={S.h2} data-guide="view">View</h2>
        <div style={S.grid2} data-guide="view">
          {(Object.keys(VIEW_LABELS) as ViewPreset[]).map((v) => <Tip key={v} text={`${VIEW_LABELS[v]} camera, fitted to the piece.`}><button className="sv-btn" style={small(camView === v)} onClick={() => showView(v)}><Glyph name={v} />{VIEW_LABELS[v]}</button></Tip>)}
        </div>
        <div style={{ ...S.row, marginTop: 8 }}>
          <span data-guide="fit-zoom" style={S.row}>
            <Tip text="Fit the piece to the view (or double-click the view)."><button className="sv-btn" style={small(false)} onClick={() => view.current?.fit()}><Glyph name="fit" />Fit</button></Tip>
            <Tip text="Zoom out (or Ctrl + scroll over the view)."><button className="sv-btn" style={icon} onClick={() => view.current?.zoom(1.25)} aria-label="Zoom out">−</button></Tip>
            <Tip text="Zoom in (or Ctrl + scroll over the view)."><button className="sv-btn" style={icon} onClick={() => view.current?.zoom(0.8)} aria-label="Zoom in">+</button></Tip>
          </span>
          <Tip text="Put the length, bookmatch, cut and camera back to their starting values."><button data-guide="reset" className="sv-btn" style={small(false)} onClick={reset}>Reset</button></Tip>
          <Tip text="Copy a link that reopens exactly this view, camera angle included."><button data-guide="copy-link" className="sv-btn" style={small(false)} onClick={copyLink} aria-live="polite"><Glyph name="link" />{copied ? 'Link copied' : 'Copy link'}</button></Tip>
        </div>
        {linkBox && <input readOnly value={linkBox} aria-label="Link to this view" style={{ ...S.select, marginTop: 8 }} ref={(el) => el?.select()} onFocus={(e) => e.target.select()} />}

        {info && <InfoModal onClose={() => setInfo(false)} />}
        {chat && <Chat onNavigate={scrollGuide} onClose={() => setChat(false)} />}
        {tour && <Tour onClose={() => setTour(false)} />}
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

/** Scroll to and briefly highlight a panel control (data-guide). Used by Vault's sv-guide message and the public chat's step buttons. */
function scrollGuide(id: string) {
  const el = document.querySelector<HTMLElement>(`[data-guide="${String(id).replace(/[^a-z-]/g, '')}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  el.classList.add('sv-flash'); setTimeout(() => el.classList.remove('sv-flash'), 1600);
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

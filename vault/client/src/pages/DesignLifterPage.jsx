import React, { useCallback, useEffect, useRef, useState } from 'react';
import api from '../utils/apiClient';
import { useIcon } from '../providers/IconProvider';
import useToastStore from '../store/toastStore';
import Tooltip from '../components/Tooltip';
import ToolSidebar from '../components/ToolSidebar';
import { JobStart, BackToJobs, stepIndex } from '../components/JobStart';
import { VoiceInput, VoiceInputProvider } from '../components/voiceInput/VoiceInput';
import ToolInfoModal, { useToolInfoModal } from '../components/ToolInfoModal';
import EmptyState from '../components/EmptyState';
import Dialog from '../components/Dialog';
import Skeleton from '../components/Skeleton';
import { offerUndo } from '../utils/binUndo';
import useProcessingStore from '../store/processingStore';
import { compressScreenshot } from './designLifter/compressScreenshot';
import TokenOverview from './designLifter/TokenOverview';
import DesignMdView from './designLifter/DesignMdView';
import { NewProjectForm, ProjectList, ProjectView } from './designLifter/ProjectView';

const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;

// Design Lifter (docs/design-lifter.md), milestones 1-3: capture a site's pages or upload screenshots; the design is then worked out
// (tokens, font swaps, the AI description, design.md and tokens.css) and opens on Overview / design.md / Captures / Projects tabs.
// M3: projects (a brief) and the homepage built in a design's style (designLifter/ProjectView.jsx). Internal pages, GitHub and Plans later.

const TOOLS = [
  { id: 'capture', label: 'Capture a site', group: 'Designs', icon: 'globe' },
  { id: 'screenshots', label: 'From screenshots', group: 'Designs', icon: 'image' },
  { id: 'designs', label: 'Your designs', group: 'Designs', icon: 'swatch' },
  { id: 'newProject', label: 'New project', group: 'Pages', icon: 'folder-plus' },
  { id: 'projects', label: 'Your projects', group: 'Pages', icon: 'folder' },
];
const TOOL_TIPS = {
  capture: 'Give the address of a site you like, plus up to 4 of its internal pages. A real browser opens each page at desktop and phone width and measures its colours, type, spacing and components.',
  screenshots: 'No live site? Upload 1 to 10 screenshots (a mood board). Values read from pictures are estimates and are marked as such.',
  designs: 'Every design you captured: open, rename or delete one. A deleted design goes to the recycle bin for 30 days.',
  newProject: 'Pick one of your designs and write a brief about your business. The pages are built in the design\'s style, about your business, never the inspiration site.',
  projects: 'Every project: open one to build its homepage, ask for changes or go back to an earlier version. A deleted project goes to the recycle bin for 30 days.',
};
const GOALS = [
  { id: 'url', title: 'Capture a site\'s design', blurb: 'Read the design of a public website you like: the homepage and up to 4 internal pages.', icon: 'globe', steps: [{ tool: 'capture', note: 'Enter the address and pick the pages.' }, { tool: 'design', note: 'Watch it capture and work the design out, then read the tokens and the design.md.' }] },
  { id: 'home', title: 'Build a homepage', blurb: 'Write a brief about your business and build a homepage in the style of one of your designs.', icon: 'app-window', steps: [{ tool: 'newProject', note: 'Pick a design and write the brief.' }, { tool: 'project', note: 'Build the homepage, then ask for changes in plain words.' }] },
  { id: 'shots', title: 'Design from screenshots', blurb: 'Upload screenshots of designs you like, when there is no live site to read.', icon: 'image', steps: [{ tool: 'screenshots', note: 'Add the pictures and a name.' }, { tool: 'design', note: 'The AI estimates the tokens from the pictures and writes the design.md.' }] },
];
const HOW_IT_WORKS = [
  ['Being built step by step', 'Capturing a site or uploading screenshots, working out the design tokens, writing the design.md and tokens.css, and building a homepage work now. Internal pages, images, GitHub and Plans come in the next milestones.'],
  ['Build pages', 'Write a brief once (business name, offer, audience, tone, must-haves), then build the homepage. Ask for changes in plain words; every version is kept and any can be restored. Code checks each page: no scripts, colours and sizes from the tokens, and no wording or name from the source site (it says so when there is).'],
  ['The design.md', 'Code writes the tokens at the top of the file. An AI then describes the colour use, type, layout, components, imagery, motion and voice, and may only name those tokens: a description that uses any other colour or size is rejected and asked for again once. Re-analyse runs it again; each run costs a few cents and the cost is shown.'],
  ['What it does', 'Design Lifter reads the design of a website you like (its colours, type, spacing, components, imagery, motion and voice) and writes it down as a design.md that Claude Code or any builder can follow. Then it builds example pages in that style, about your business, not theirs.'],
  ['Measured, not guessed', 'For a live site, a real browser opens the pages at desktop and phone width, and code measures every colour, font size, gap and corner. The AI only describes what was measured. For screenshots, the values are estimates and are marked ⚠️.'],
  ['Inspired by, not copied', 'Their logo, photos, brand name and wording are never used. Paid fonts are swapped for the closest free Google Font, and the swap is noted.'],
  ['Saved and recoverable', 'Designs stay until you delete them. A deleted one goes to Vault\'s recycle bin for 30 days.'],
];
const RUNNING = ['pending', 'capturing', 'measuring', 'analysing'];
const KIND_COLOURS = { header: '#2563eb', nav: '#0891b2', hero: '#9333ea', button: '#ef4444', card: '#f59e0b', input: '#16a34a', footer: '#64748b' };
const labelFor = (id) => (id === 'design' ? 'Design' : id === 'project' ? 'Project' : (TOOLS.find((t) => t.id === id) || {}).label || id);
const field = 'w-full rounded-lg border px-3 py-2 text-sm';
const fieldStyle = { borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' };
const CARD = { borderColor: 'var(--color-border)', background: 'var(--color-surface)' };

const readError = async (res) => { try { return (await res.json()).error || 'Something went wrong.'; } catch { return 'Something went wrong.'; } };

const PrimaryButton = React.forwardRef(({ children, ...rest }, ref) => (
    <button ref={ref} type="button" className="px-4 py-2 rounded-lg text-sm font-medium transition-opacity duration-200 hover:opacity-70 disabled:opacity-50"
      style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)' }} {...rest}>{children}</button>
));

const SmallButton = React.forwardRef(({ children, ...rest }, ref) => (
    <button ref={ref} type="button" className="px-2.5 py-1 rounded-lg border text-xs transition-opacity duration-200 hover:opacity-70"
      style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' }} {...rest}>{children}</button>
));

/** A screenshot from the owner-only route: fetched with the sign-in, shown from a local object address. */
function CaptureImage({ captureId, alt, className, style, onLoad }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let url = null;
    let cancelled = false;
    api.get(`/api/design-lifter/captures/${captureId}/image`)
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => { if (blob && !cancelled) { url = URL.createObjectURL(blob); setSrc(url); } })
      .catch(() => {});
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [captureId]);
  if (!src) return <div className={className} style={{ ...style, background: 'var(--color-bg)', minHeight: 120 }} aria-label={`${alt} (loading)`} />;
  return <img src={src} alt={alt} className={className} style={style} onLoad={onLoad} />;
}

/** One capture with the measured component boxes drawn over it (scaled from capture pixels to the shown size). */
function CaptureFigure({ capture, overlay }) {
  const [scale, setScale] = useState(0);
  const title = capture.pageRole === 'screenshot' ? `Screenshot ${capture.sortOrder + 1}` : `${capture.pageRole === 'home' ? 'Homepage' : new URL(capture.pageUrl).pathname}${capture.width ? ` · ${capture.width}px` : ''}`;
  return (
    <figure className="rounded-xl border p-2 space-y-2" style={CARD}>
      <figcaption className="text-xs flex items-center justify-between gap-2" style={{ color: 'var(--color-muted)' }}>
        <span className="truncate" title={capture.pageUrl || ''}>{title}</span>
        {capture.cut && <Tooltip text="Very long page: the picture stops at 8000 pixels."><span>cut</span></Tooltip>}
      </figcaption>
      {capture.error && <p className="text-xs" style={{ color: '#f59e0b' }}>⚠️ {capture.error}</p>}
      {capture.hasImage && (
        <div className="relative max-h-[640px] overflow-y-auto rounded-lg">
          <CaptureImage captureId={capture.id} alt={title} className="w-full block" onLoad={(e) => setScale(e.currentTarget.clientWidth / (capture.width || e.currentTarget.naturalWidth))} />
          {overlay && scale > 0 && (capture.components || []).filter((c) => c.box && c.box.y < (capture.height || Infinity)).map((c, i) => (
            <div key={i} className="absolute pointer-events-none" title={c.kind}
              style={{ left: c.box.x * scale, top: c.box.y * scale, width: c.box.w * scale, height: c.box.h * scale, border: `2px solid ${KIND_COLOURS[c.kind] || '#ef4444'}` }}>
              <span className="absolute left-0 top-0 text-[10px] px-1" style={{ background: KIND_COLOURS[c.kind] || '#ef4444', color: '#fff' }}>{c.kind}</span>
            </div>
          ))}
        </div>
      )}
    </figure>
  );
}

function StatusLine({ design }) {
  if (RUNNING.includes(design.status)) {
    return (
      <div className="space-y-1" role="status">
        <div className="text-sm" style={{ color: 'var(--color-text)' }}>{design.stage || 'Starting…'}</div>
        <div className="h-2 rounded-full overflow-hidden" style={{ background: 'var(--color-border)' }}>
          <div className="h-full transition-all duration-200" style={{ width: `${design.progress || 1}%`, background: 'var(--color-primary)' }} />
        </div>
        <p className="text-xs" style={{ color: 'var(--color-muted)' }}>You can leave this page; it carries on and is here when you come back.</p>
      </div>
    );
  }
  if (design.status === 'failed') return <p className="text-sm" style={{ color: '#ef4444' }}>{design.errorMessage || 'The capture failed.'}</p>;
  return design.errorMessage ? <p className="text-sm" style={{ color: '#f59e0b' }}>⚠️ {design.errorMessage}</p> : null;
}

function DesignRow({ design, onOpen, onDeleted, onRenamed }) {
  const getIcon = useIcon();
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(design.name);
  const addToast = useToastStore((s) => s.addToast);
  const save = async () => {
    setEditing(false);
    if (name.trim() === design.name || !name.trim()) { setName(design.name); return; }
    const res = await api.patch(`/api/design-lifter/designs/${design.id}`, { name });
    if (!res.ok) { addToast(await readError(res), 'error'); setName(design.name); return; }
    onRenamed();
  };
  const remove = async () => {
    const res = await api.delete(`/api/design-lifter/designs/${design.id}`);
    if (!res.ok) { addToast(await readError(res), 'error'); setConfirm(false); return; }
    const { binId } = await res.json();
    onDeleted();
    offerUndo({ message: `“${design.name}” moved to the recycle bin.`, binIds: [binId], after: onDeleted });
  };
  return (
    <li className="group flex items-center gap-3 rounded-xl border p-2" style={CARD}>
      <button type="button" onClick={() => onOpen(design.id)} className="w-24 h-16 shrink-0 overflow-hidden rounded-lg transition-opacity duration-200 hover:opacity-70" aria-label={`Open ${design.name}`}>
        {design.thumbCaptureId ? <CaptureImage captureId={design.thumbCaptureId} alt="" className="w-full h-full object-cover object-top" />
          : <span className="w-full h-full flex items-center justify-center" style={{ background: 'var(--color-bg)', color: 'var(--color-muted)' }}>{getIcon('designLifter', { size: 18 })}</span>}
      </button>
      <div className="flex-1 min-w-0">
        {editing ? (
          <VoiceInput value={name} onChange={setName} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { setName(design.name); setEditing(false); } }}
            className={field} style={fieldStyle} aria-label="Design name" autoFocus />
        ) : (
          <button type="button" onClick={() => onOpen(design.id)} className="text-sm font-medium truncate block max-w-full text-left transition-opacity duration-200 hover:opacity-70" style={{ color: 'var(--color-text)' }}>{design.name}</button>
        )}
        <div className="text-xs truncate" style={{ color: 'var(--color-muted)' }}>
          {design.sourceKind === 'url' ? design.sourceUrl : `${design.captureCount} screenshot${design.captureCount === 1 ? '' : 's'}`}
          {' · '}{RUNNING.includes(design.status) ? 'capturing…' : design.status === 'failed' ? 'failed' : new Date(design.updatedAt).toLocaleDateString()}
        </div>
      </div>
      {confirm ? (
        <span className="flex items-center gap-1 text-xs" style={{ color: 'var(--color-text)' }}>
          {design.projectCount ? `Delete? This also removes ${design.projectCount} project${design.projectCount === 1 ? '' : 's'}.` : 'Delete?'}
          <Tooltip text="Move this design, its screenshots and its projects to the recycle bin (kept 30 days)."><SmallButton onClick={remove}>Yes</SmallButton></Tooltip>
          <Tooltip text="Keep it."><SmallButton onClick={() => setConfirm(false)}>No</SmallButton></Tooltip>
        </span>
      ) : (
        <span className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200">
          <Tooltip text="Rename this design."><button type="button" onClick={() => setEditing(true)} aria-label="Rename" className="p-1.5 hover:opacity-60" style={{ color: 'var(--color-muted)' }}>{getIcon('edit', { size: 14 })}</button></Tooltip>
          <Tooltip text="Delete this design (it goes to the recycle bin for 30 days)."><button type="button" onClick={() => setConfirm(true)} aria-label="Delete" className="p-1.5 hover:opacity-60" style={{ color: 'var(--color-muted)' }}>{getIcon('trash', { size: 14 })}</button></Tooltip>
        </span>
      )}
    </li>
  );
}

function DesignList({ designs, loading, onOpen, reload, limit, onNew }) {
  if (loading) return <Skeleton lines={3} className="h-16" label="Loading designs" />;
  if (!designs.length) {
    return <EmptyState icon="designLifter" title="No designs yet" body="Capture a site you like, or upload screenshots, and it appears here." action={onNew && <PrimaryButton onClick={onNew}>Capture a site</PrimaryButton>} />;
  }
  return (
    <ul className="grid grid-cols-1 xl:grid-cols-2 gap-2">
      {designs.slice(0, limit || designs.length).map((d) => <DesignRow key={d.id} design={d} onOpen={onOpen} onDeleted={reload} onRenamed={reload} />)}
    </ul>
  );
}

function CaptureForm({ onStarted, browser }) {
  const [url, setUrl] = useState('');
  const [pages, setPages] = useState(['']);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const start = async () => {
    setBusy(true); setError('');
    try {
      const res = await api.post('/api/design-lifter/designs/from-url', { url, pages: pages.filter((p) => p.trim()), name });
      if (!res.ok) { setError(await readError(res)); return; }
      onStarted((await res.json()).id);
    } finally { setBusy(false); }
  };
  return (
    <section className="rounded-2xl border p-4 space-y-3 max-w-3xl" style={CARD}>
      {browser === false && <p className="text-sm" style={{ color: '#f59e0b' }}>⚠️ The headless browser is not installed on this server, so sites cannot be captured here. Screenshots still work.</p>}
      <label className="block text-sm space-y-1" style={{ color: 'var(--color-text)' }}>
        <span className="font-medium">Homepage address</span>
        <Tooltip text="The public address of the site whose design you like, for example https://example.com. Pages behind a sign-in cannot be read.">
          <VoiceInput value={url} onChange={setUrl} placeholder="https://example.com" className={field} style={fieldStyle} />
        </Tooltip>
      </label>
      <div className="space-y-1">
        <span className="block text-sm font-medium" style={{ color: 'var(--color-text)' }}>Internal pages (up to 4, optional)</span>
        <p className="text-xs" style={{ color: 'var(--color-muted)' }}>Full addresses or paths such as /about. They must be on the same site.</p>
        {pages.map((p, i) => (
          <div key={i} className="flex items-center gap-2">
            <Tooltip text="An internal page with a different layout from the homepage (about, a service, an article) shows more of the design.">
              <VoiceInput value={p} onChange={(v) => setPages(pages.map((x, j) => (j === i ? v : x)))} placeholder="/about" className={field} style={fieldStyle} />
            </Tooltip>
            <Tooltip text="Remove this page."><SmallButton onClick={() => setPages(pages.length > 1 ? pages.filter((_, j) => j !== i) : [''])} aria-label="Remove page">×</SmallButton></Tooltip>
          </div>
        ))}
        {pages.length < 4 && <Tooltip text="Add another internal page (at most 4)."><SmallButton onClick={() => setPages([...pages, ''])}>+ Add a page</SmallButton></Tooltip>}
      </div>
      <label className="block text-sm space-y-1" style={{ color: 'var(--color-text)' }}>
        <span className="font-medium">Name (optional)</span>
        <Tooltip text="What to call this design in your list. Left empty, it is “Inspired by” and the site's name.">
          <VoiceInput value={name} onChange={setName} placeholder="Inspired by example.com" className={field} style={fieldStyle} />
        </Tooltip>
      </label>
      {error && <p className="text-sm" style={{ color: '#ef4444' }}>{error}</p>}
      <Tooltip text="Opens each page at 1440 and 390 pixels wide, takes a full-page screenshot and measures its styles. Takes about half a minute a page; you can leave the page meanwhile.">
        <PrimaryButton onClick={start} disabled={busy || !url.trim() || browser === false}>{busy ? 'Starting…' : 'Capture the design'}</PrimaryButton>
      </Tooltip>
    </section>
  );
}

function ScreenshotForm({ onCreated }) {
  const [files, setFiles] = useState([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    const p = useProcessingStore.getState();
    p.startProcessing('Saving the screenshots…', 'Making them smaller first, so the upload is quicker.', {
      steps: [...files.map((f, i) => `Compressing ${i + 1} of ${files.length}: ${f.name}`), 'Uploading'],
    });
    try {
      const form = new FormData();
      form.append('name', name);
      let before = 0; let after = 0;
      for (const f of files) {
        const small = await compressScreenshot(f);
        before += f.size; after += small.size;
        form.append('files', small);
        p.advanceProcessingStep();
      }
      const sizes = `${mb(before)} became ${mb(after)}`;
      p.updateProcessingDetail(sizes);
      const res = await api.postForm('/api/design-lifter/designs/from-screenshots', form, {
        onUploadProgress: (f) => {
          p.setActiveProcessingLabel(f < 1 ? `Uploading… ${Math.round(f * 100)}% of ${mb(after)}` : 'Uploaded; saving…');
        },
      });
      if (!res.ok) { setError(await readError(res)); return; }
      onCreated((await res.json()).id);
    } catch (e) {
      setError(e.message || 'The upload failed.');
    } finally { p.stopProcessing(); setBusy(false); }
  };
  return (
    <section className="rounded-2xl border p-4 space-y-3 max-w-3xl" style={CARD}>
      <label className="block text-sm space-y-1" style={{ color: 'var(--color-text)' }}>
        <span className="font-medium">Screenshots (1 to 10; PNG, JPEG or WebP, 10 MB each)</span>
        <Tooltip text="Pick the pictures of the designs you like. They count toward your file space.">
          <input type="file" multiple accept="image/png,image/jpeg,image/webp" onChange={(e) => setFiles(Array.from(e.target.files || []).slice(0, 10))} className="block text-sm" />
        </Tooltip>
      </label>
      {files.length > 0 && <p className="text-xs" style={{ color: 'var(--color-muted)' }}>{files.length} picture{files.length === 1 ? '' : 's'}: {files.map((f) => f.name).join(', ')}</p>}
      <label className="block text-sm space-y-1" style={{ color: 'var(--color-text)' }}>
        <span className="font-medium">Name (optional)</span>
        <Tooltip text="What to call this mood board in your list.">
          <VoiceInput value={name} onChange={setName} placeholder="Calm green mood board" className={field} style={fieldStyle} />
        </Tooltip>
      </label>
      {error && <p className="text-sm" style={{ color: '#ef4444' }}>{error}</p>}
      <Tooltip text="Stores the pictures as a new design. Values read from pictures will be estimates, marked ⚠️.">
        <PrimaryButton onClick={save} disabled={busy || !files.length}>{busy ? 'Uploading…' : 'Save the screenshots'}</PrimaryButton>
      </Tooltip>
    </section>
  );
}

// Failed site captures whose advice was already shown this visit (so reopening one does not show it again).
const advised = new Set();

/** Shown once when a site capture fails: the usual reason, and the way forward (screenshots). */
function CaptureFailedDialog({ design, onClose, onUseScreenshots }) {
  return (
    <Dialog title="This site could not be captured" size="lg" onClose={onClose}
      footer={(
        <span className="flex gap-2">
          <Tooltip text="Close this and stay on the design."><SmallButton onClick={onClose}>Close</SmallButton></Tooltip>
          <Tooltip text="Open From screenshots to upload pictures of this site instead."><PrimaryButton onClick={onUseScreenshots}>Use screenshots instead</PrimaryButton></Tooltip>
        </span>
      )}>
      <div className="space-y-3 text-sm" style={{ color: 'var(--color-text)' }}>
        <p style={{ color: '#ef4444' }}>{design.errorMessage}</p>
        <p>Many sites, including most on SiteGround and other shared hosts, turn away automated browsers and visits from data centres such as the one Vault runs in. Design Lifter respects that and does not try to get round it.</p>
        <p className="font-medium">Focus on screenshots instead:</p>
        <ol className="list-decimal pl-5 space-y-1">
          <li>Open the site in your own browser and close any cookie banner.</li>
          <li>Take a full-page screenshot of the homepage and up to 9 other pages (in Chrome: F12, then Ctrl+Shift+P, type <em>full size</em>, choose <em>Capture full size screenshot</em>).</li>
          <li>A phone-width screenshot or two helps as well (in the same panel, turn on the device toolbar with Ctrl+Shift+M first).</li>
          <li>Press <strong>Use screenshots instead</strong> and upload them.</li>
        </ol>
        <p style={{ color: 'var(--color-muted)' }}>Values read from screenshots are estimates and are marked ⚠️. If it is your own site, whoever manages it can loosen its bot protection while you capture, then try again.</p>
      </div>
    </Dialog>
  );
}

function DesignView({ id, onGone, onUseScreenshots, onOpenProject, onNewProject }) {
  const [design, setDesign] = useState(null);
  const [advise, setAdvise] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const [tab, setTab] = useState(null);
  const [error, setError] = useState('');
  const addToast = useToastStore((st) => st.addToast);
  const load = useCallback(async () => {
    const res = await api.get(`/api/design-lifter/designs/${id}`);
    if (!res.ok) { setError(await readError(res)); return null; }
    const d = await res.json();
    setDesign(d);
    return d;
  }, [id]);
  useEffect(() => { setDesign(null); setError(''); load(); }, [load]);
  useEffect(() => {
    if (design && design.sourceKind === 'url' && design.status === 'failed' && !design.tokens && !advised.has(design.id)) { advised.add(design.id); setAdvise(true); }
  }, [design]);
  // while it captures, poll the small status route; reload the whole design when it finishes
  useEffect(() => {
    if (!design || !RUNNING.includes(design.status)) return undefined;
    const t = setInterval(async () => {
      const res = await api.get(`/api/design-lifter/designs/${id}/status`).catch(() => null);
      if (!res || !res.ok) return;
      const s = await res.json();
      if (RUNNING.includes(s.status)) setDesign((d) => ({ ...d, ...s }));
      else load();
    }, 2000);
    return () => clearInterval(t);
  }, [design, id, load]);

  if (error) return <EmptyState icon="alert-triangle" title="Not found" body={error} action={<PrimaryButton onClick={onGone}>Your designs</PrimaryButton>} />;
  if (!design) return <Skeleton lines={4} className="h-6" label="Loading the design" />;
  const shown = design.captures.filter((c) => c.hasImage || c.error);
  const running = RUNNING.includes(design.status);
  const current = tab || (design.tokens ? 'overview' : 'captures');
  const usage = design.analysisUsage;
  const reanalyse = async () => {
    const res = await api.post(`/api/design-lifter/designs/${id}/reanalyse`, {});
    if (!res.ok) { addToast(await readError(res), 'error'); return; }
    setDesign((d) => ({ ...d, status: 'measuring', stage: 'Starting', progress: 5, errorMessage: null }));
  };
  const download = (which) => api.download(`/api/design-lifter/designs/${id}/${which}`, which).catch((e) => addToast(e.message, 'error'));
  const copyMd = () => navigator.clipboard.writeText(design.designMd).then(() => addToast('design.md copied.', 'success'), () => addToast('Could not copy.', 'error'));
  const TABS = [
    ['overview', 'Overview', 'The tokens: colours, type, spacing, corners, shadows, layout and motion, with the font swaps.'],
    ['md', 'design.md', 'The file to give Claude Code or any builder: the tokens at the top, then the description.'],
    ['captures', 'Captures', 'The screenshots that were read, with the measured component boxes.'],
    ['projects', 'Projects', 'Projects that build pages in this design\'s style.'],
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold" style={{ color: 'var(--color-text)' }}>{design.name}</h2>
        {design.sourceUrl && <a href={design.sourceUrl} target="_blank" rel="noreferrer noopener" className="text-xs underline hover:opacity-60" style={{ color: 'var(--color-primary)' }}>{design.sourceUrl}</a>}
        {design.sourceKind === 'screenshots' && <Tooltip text="Read from pictures, not a live site: values taken from these will be estimates."><span className="text-xs" style={{ color: '#f59e0b' }}>⚠️ estimated</span></Tooltip>}
      </div>
      <StatusLine design={design} />
      {advise && <CaptureFailedDialog design={design} onClose={() => setAdvise(false)} onUseScreenshots={() => { setAdvise(false); onUseScreenshots(); }} />}
      {!running && (
        <div className="flex flex-wrap items-center gap-2">
          {design.designMd && <Tooltip text="Download the design.md file."><SmallButton onClick={() => download('design.md')}>Download design.md</SmallButton></Tooltip>}
          {design.designMd && <Tooltip text="Copy the whole design.md to paste into Claude Code or a repo."><SmallButton onClick={copyMd}>Copy design.md</SmallButton></Tooltip>}
          {design.tokensCss && <Tooltip text="Download tokens.css: every token as a CSS variable, with the Google Fonts import."><SmallButton onClick={() => download('tokens.css')}>Download tokens.css</SmallButton></Tooltip>}
          {shown.some((c) => c.hasImage) && (
            <Tooltip text="Work the tokens, font swaps and description out again from the stored captures. Uses the AI: a few cents.">
              <SmallButton onClick={reanalyse}>Re-analyse</SmallButton>
            </Tooltip>
          )}
          {usage && usage.calls > 0 && (
            <Tooltip text={`Last analysis: ${usage.calls} AI call${usage.calls === 1 ? '' : 's'} on ${usage.model}, ${Number(usage.inputTokens).toLocaleString()} tokens in and ${Number(usage.outputTokens).toLocaleString()} out.`}>
              <span className="text-xs" style={{ color: 'var(--color-muted)' }}>AI cost {usage.costUsd != null ? `US${Number(usage.costUsd).toFixed(3)}` : 'not priced'}</span>
            </Tooltip>
          )}
        </div>
      )}
      {(design.tokens || shown.length > 0) && (
        <div className="flex gap-1 border-b" style={{ borderColor: 'var(--color-border)' }} role="tablist">
          {TABS.filter(([k]) => k === 'captures' || (k === 'overview' ? design.tokens : design.designMd)).map(([k, label, tip]) => (
            <Tooltip key={k} text={tip}>
              <button type="button" role="tab" aria-selected={current === k} onClick={() => setTab(k)}
                className="px-3 py-1.5 text-sm transition-opacity duration-200 hover:opacity-70 -mb-px border-b-2"
                style={{ borderColor: current === k ? 'var(--color-primary)' : 'transparent', color: current === k ? 'var(--color-primary)' : 'var(--color-text)' }}>{label}</button>
            </Tooltip>
          ))}
        </div>
      )}
      {current === 'overview' && design.tokens && <TokenOverview tokens={design.tokens} swaps={design.fontSwaps} />}
      {current === 'md' && design.designMd && <DesignMdView text={design.designMd} />}
      {current === 'projects' && <DesignProjects designId={id} onOpen={onOpenProject} onNew={() => onNewProject(id)} />}
      {current === 'captures' && design.sourceKind === 'url' && !running && shown.some((c) => c.hasImage) && (
        <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--color-muted)' }}>
          <Tooltip text="Draw the boxes the browser measured (header, hero, buttons, cards, inputs, footer) over the screenshots, to see what was found.">
            <input type="checkbox" checked={overlay} onChange={(e) => setOverlay(e.target.checked)} />
          </Tooltip>
          Show the measured component boxes
        </label>
      )}
      {!running && !shown.length && <EmptyState icon="image" title="Nothing captured" body="No page could be read for this design." />}
      {current === 'captures' && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 items-start">
          {shown.map((c) => <CaptureFigure key={c.id} capture={c} overlay={overlay} />)}
        </div>
      )}
    </div>
  );
}

/** The Projects tab of a design: its projects and "New project". */
function DesignProjects({ designId, onOpen, onNew }) {
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    const res = await api.get(`/api/design-lifter/projects?designId=${designId}`).catch(() => null);
    if (res && res.ok) setProjects((await res.json()).projects);
    setLoading(false);
  }, [designId]);
  useEffect(() => { reload(); }, [reload]);
  return (
    <div className="space-y-3">
      <Tooltip text="Start a project that builds pages in this design's style."><PrimaryButton onClick={onNew}>New project</PrimaryButton></Tooltip>
      <ProjectList projects={projects} loading={loading} onOpen={onOpen} reload={reload} />
    </div>
  );
}

export default function DesignLifterPage() {
  const getIcon = useIcon();
  const info = useToolInfoModal('vault_design_lifter_info_seen');
  const [tool, setTool] = useState('start');
  const [goal, setGoal] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [projectId, setProjectId] = useState(null);
  const [projectDesign, setProjectDesign] = useState(null);
  const [projects, setProjects] = useState([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [designs, setDesigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [config, setConfig] = useState({});
  const searchRef = useRef('');
  searchRef.current = search;

  const reload = useCallback(async () => {
    const res = await api.get(`/api/design-lifter/designs?search=${encodeURIComponent(searchRef.current)}`).catch(() => null);
    if (res && res.ok) setDesigns((await res.json()).designs);
    setLoading(false);
  }, []);
  useEffect(() => { reload(); }, [reload, search]);
  const reloadProjects = useCallback(async () => {
    const res = await api.get('/api/design-lifter/projects').catch(() => null);
    if (res && res.ok) setProjects((await res.json()).projects);
    setProjectsLoading(false);
  }, []);
  useEffect(() => { reloadProjects(); }, [reloadProjects]);
  useEffect(() => { api.get('/api/design-lifter/config').then((r) => (r.ok ? r.json() : {})).then(setConfig).catch(() => {}); }, []);

  const open = (id) => { setOpenId(id); setTool('design'); };
  const opened = (id) => { reload(); open(id); };
  const backToStart = () => { setTool('start'); setGoal(null); reload(); reloadProjects(); };
  const openProject = (id) => { setProjectId(id); setTool('project'); reloadProjects(); };
  const newProject = (designId) => { setProjectDesign(designId || null); setTool('newProject'); };
  const startGoal = (g) => { setGoal(g); setTool(g.steps[0].tool); };
  const menu = [
    { label: 'Designs', tip: 'Capture a design and see what was read.', tools: TOOLS.filter((t) => t.group === 'Designs').map((t) => ({ ...t, tip: TOOL_TIPS[t.id] })) },
    { label: 'Pages', tip: 'Build pages in a design\'s style.', tools: TOOLS.filter((t) => t.group === 'Pages').map((t) => ({ ...t, tip: TOOL_TIPS[t.id] })) },
  ];

  return (
    <div style={{ background: 'var(--color-bg)', color: 'var(--color-text)', minHeight: '100dvh' }}>
      <VoiceInputProvider lang="en-AU">
        <div className="flex flex-col sm:flex-row min-h-[calc(100dvh-5rem)]">
          <ToolSidebar title="Design Lifter" icon="designLifter" groups={menu} current={tool === 'design' ? 'designs' : tool === 'project' ? 'projects' : tool} onSelect={(t) => { setGoal(null); if (t === 'newProject') setProjectDesign(null); setTool(t); }}
            onInfo={info.open} infoTip="How Design Lifter works: what is measured, what is estimated, and what it never copies.">
            <Tooltip text="Go back to the list of jobs.">
              <button type="button" onClick={backToStart} className="w-full flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border transition-opacity duration-200 hover:opacity-70"
                style={{ borderColor: tool === 'start' ? 'var(--color-primary)' : 'var(--color-border)', color: tool === 'start' ? 'var(--color-primary)' : 'var(--color-text)', background: 'var(--color-bg)' }}>
                {getIcon('layout-grid', { size: 13 })}
                What do you want to do?
              </button>
            </Tooltip>
          </ToolSidebar>

          <div className="flex-1 min-w-0 p-4 sm:p-6">
            <div className="max-w-[1700px] space-y-4">
              {tool === 'start' && (
                <div className="space-y-6">
                  <JobStart goals={GOALS} intro="Read the design of a site you like, get it as a design.md and tokens.css, and build a homepage in that style about your own business." onPick={startGoal} labelFor={labelFor} appName="Design Lifter" />
                  <section className="space-y-2">
                    <h3 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Recent designs</h3>
                    <DesignList designs={designs} loading={loading} onOpen={open} reload={reload} limit={6} onNew={() => setTool('capture')} />
                  </section>
                  <section className="space-y-2">
                    <h3 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Recent projects</h3>
                    <ProjectList projects={projects} loading={projectsLoading} onOpen={openProject} reload={reloadProjects} limit={6} onNew={() => newProject()} />
                  </section>
                </div>
              )}
              {tool !== 'start' && (
                <>
                  <BackToJobs onBack={backToStart} toolLabel={labelFor(tool)} goal={stepIndex(goal, tool) >= 0 ? goal : null} />
                  {TOOL_TIPS[tool] && <p className="text-sm" style={{ color: 'var(--color-muted)' }}>{TOOL_TIPS[tool]}</p>}
                  {tool === 'capture' && <CaptureForm onStarted={opened} browser={config.browser} />}
                  {tool === 'screenshots' && <ScreenshotForm onCreated={opened} />}
                  {tool === 'designs' && (
                    <div className="space-y-3">
                      <div className="max-w-md">
                        <Tooltip text="Find a design by its name or address.">
                          <VoiceInput value={search} onChange={setSearch} placeholder="Search your designs" className={field} style={fieldStyle} />
                        </Tooltip>
                      </div>
                      <DesignList designs={designs} loading={loading} onOpen={open} reload={reload} onNew={() => setTool('capture')} />
                    </div>
                  )}
                  {tool === 'design' && openId && <DesignView id={openId} onGone={() => { setTool('designs'); reload(); }} onUseScreenshots={() => { setGoal(GOALS.find((g) => g.id === 'shots')); setTool('screenshots'); }} onOpenProject={openProject} onNewProject={newProject} />}
                  {tool === 'newProject' && <NewProjectForm designs={designs} designId={projectDesign} onCreated={openProject} />}
                  {tool === 'projects' && <ProjectList projects={projects} loading={projectsLoading} onOpen={openProject} reload={reloadProjects} onNew={() => newProject()} />}
                  {tool === 'project' && projectId && <ProjectView id={projectId} onGone={() => { setTool('projects'); reloadProjects(); }} SourceImage={CaptureImage} />}
                </>
              )}
            </div>
          </div>
        </div>
      </VoiceInputProvider>
      {info.show && (
        <ToolInfoModal title="How Design Lifter Works" onClose={info.close}>
          <div className="rounded-lg p-3 text-sm space-y-2" style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)' }}>
            {HOW_IT_WORKS.map(([heading, text]) => <p key={heading} style={{ color: 'var(--color-text)' }}><strong>{heading}</strong>: {text}</p>)}
          </div>
        </ToolInfoModal>
      )}
    </div>
  );
}

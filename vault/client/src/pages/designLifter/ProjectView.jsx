import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import api from '../../utils/apiClient';
import useToastStore from '../../store/toastStore';
import Tooltip from '../../components/Tooltip';
import EmptyState from '../../components/EmptyState';
import Skeleton from '../../components/Skeleton';
import { VoiceInput } from '../../components/voiceInput/VoiceInput';
import { offerUndo } from '../../utils/binUndo';

// Design Lifter projects (docs/design-lifter.md, "Projects and pages", M3): the list, the new-project form (a design + the brief), and the
// project view: the brief, the pages, and the builder (a sandboxed preview at phone / tablet / desktop width, versions with restore,
// change requests, the warning badges, and Compare with source). Builds run on the server; the page polls their status.

const CARD = { borderColor: 'var(--color-border)', background: 'var(--color-surface)' };
const field = 'w-full rounded-lg border px-3 py-2 text-sm';
const fieldStyle = { borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' };
const readError = async (res) => { try { return (await res.json()).error || 'Something went wrong.'; } catch { return 'Something went wrong.'; } };
const WIDTHS = [['Phone', 390, 'iPhone 14 width (390 px).'], ['Tablet', 820, 'iPad width (820 px).'], ['Desktop', 1440, 'Laptop width (1440 px).']];
const BRIEF = [
  ['businessName', 'Business name', 'The name the pages use instead of the inspiration site\'s.', false],
  ['offer', 'What they offer', 'Products or services, in a sentence or two.', true],
  ['audience', 'Audience', 'Who the site is for.', true],
  ['toneNotes', 'Tone notes', 'How it should sound: friendly, formal, playful …', true],
  ['mustHaves', 'Must-haves', 'Anything every page needs: phone number, opening hours, service areas …', true],
];
const WARN_LABEL = { tokens: 'Raw values', copy: 'Source wording', brand: 'Source name replaced' };

const Primary = React.forwardRef(({ children, ...rest }, ref) => (
  <button ref={ref} type="button" className="px-4 py-2 rounded-lg text-sm font-medium transition-opacity duration-200 hover:opacity-70 disabled:opacity-50"
    style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)' }} {...rest}>{children}</button>
));
const Small = React.forwardRef(({ children, active, ...rest }, ref) => (
  <button ref={ref} type="button" className="px-2.5 py-1 rounded-lg border text-xs transition-opacity duration-200 hover:opacity-70 disabled:opacity-50"
    style={{ borderColor: active ? 'var(--color-primary)' : 'var(--color-border)', background: 'var(--color-bg)', color: active ? 'var(--color-primary)' : 'var(--color-text)' }} {...rest}>{children}</button>
));

function BriefFields({ brief, onChange }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {BRIEF.map(([key, label, tip, multi]) => (
        <label key={key} className={`block text-sm space-y-1 ${multi && key !== 'audience' && key !== 'toneNotes' ? 'md:col-span-2' : ''}`} style={{ color: 'var(--color-text)' }}>
          <span className="font-medium">{label}</span>
          <Tooltip text={tip}>
            <VoiceInput value={brief[key] || ''} onChange={(v) => onChange({ ...brief, [key]: v })} type={multi ? 'textarea' : 'text'} rows={2} className={field} style={fieldStyle} placeholder={tip} />
          </Tooltip>
        </label>
      ))}
    </div>
  );
}

/** Start a project: pick a worked-out design, write the brief. */
export function NewProjectForm({ designs, designId: preset, onCreated }) {
  const ready = designs.filter((d) => d.hasDesignMd);
  const [designId, setDesignId] = useState(preset || (ready[0] && ready[0].id) || '');
  const [name, setName] = useState('');
  const [brief, setBrief] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (preset) setDesignId(preset); }, [preset]);
  const save = async () => {
    setBusy(true); setError('');
    try {
      const res = await api.post('/api/design-lifter/projects', { designId: Number(designId), name, brief });
      if (!res.ok) { setError(await readError(res)); return; }
      onCreated((await res.json()).id);
    } finally { setBusy(false); }
  };
  if (!designs.length) return <EmptyState icon="swatch" title="No designs yet" body="Capture a site or upload screenshots first; a project builds pages in a design's style." />;
  return (
    <section className="rounded-2xl border p-4 space-y-3 max-w-4xl" style={CARD}>
      <label className="block text-sm space-y-1" style={{ color: 'var(--color-text)' }}>
        <span className="font-medium">Design to build in</span>
        <Tooltip text="The design whose design.md and tokens the pages follow. Only designs that have been worked out are listed.">
          <select value={designId} onChange={(e) => setDesignId(e.target.value)} className={field} style={fieldStyle}>
            {ready.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </Tooltip>
      </label>
      {!ready.length && <p className="text-sm" style={{ color: '#f59e0b' }}>⚠️ None of your designs has a design.md yet. Open one and wait for it to be worked out, or press Re-analyse.</p>}
      <label className="block text-sm space-y-1" style={{ color: 'var(--color-text)' }}>
        <span className="font-medium">Project name (optional)</span>
        <Tooltip text="What to call the project; the business name is used when this is empty.">
          <VoiceInput value={name} onChange={setName} placeholder="Bright Pipes website" className={field} style={fieldStyle} />
        </Tooltip>
      </label>
      <p className="text-sm font-medium" style={{ color: 'var(--color-text)' }}>The brief: the pages are about this business, never the inspiration site</p>
      <BriefFields brief={brief} onChange={setBrief} />
      {error && <p className="text-sm" style={{ color: '#ef4444' }}>{error}</p>}
      <Tooltip text="Create the project. You build the homepage on the next screen.">
        <Primary onClick={save} disabled={busy || !designId}>{busy ? 'Creating…' : 'Create the project'}</Primary>
      </Tooltip>
    </section>
  );
}

function ProjectRow({ project, onOpen, onDeleted }) {
  const addToast = useToastStore((s) => s.addToast);
  const [confirm, setConfirm] = useState(false);
  const remove = async () => {
    const res = await api.delete(`/api/design-lifter/projects/${project.id}`);
    if (!res.ok) { addToast(await readError(res), 'error'); setConfirm(false); return; }
    const { binId } = await res.json();
    onDeleted();
    offerUndo(binId, `Deleted "${project.name}".`, onDeleted);
  };
  return (
    <div className="group flex items-center gap-3 rounded-xl border px-3 py-2" style={CARD}>
      <button type="button" onClick={() => onOpen(project.id)} className="flex-1 min-w-0 text-left transition-opacity duration-200 hover:opacity-70">
        <div className="text-sm font-medium truncate" style={{ color: 'var(--color-text)' }}>{project.name}</div>
        <div className="text-xs truncate" style={{ color: 'var(--color-muted)' }}>{project.designName} · {project.pageCount} page{project.pageCount === 1 ? '' : 's'}</div>
      </button>
      {confirm ? (
        <span className="text-xs flex items-center gap-2" style={{ color: 'var(--color-text)' }}>Delete with its pages?
          <button type="button" onClick={remove} className="underline hover:opacity-70" style={{ color: '#ef4444' }}>Yes</button>
          <button type="button" onClick={() => setConfirm(false)} className="underline hover:opacity-70">No</button>
        </span>
      ) : (
        <Tooltip text="Delete this project and its pages. It goes to the recycle bin for 30 days.">
          <button type="button" onClick={() => setConfirm(true)} className="text-xs opacity-0 group-hover:opacity-70 focus:opacity-70 transition-opacity duration-200" style={{ color: 'var(--color-muted)' }}>Delete</button>
        </Tooltip>
      )}
    </div>
  );
}

export function ProjectList({ projects, loading, onOpen, reload, onNew, limit }) {
  if (loading) return <Skeleton lines={3} className="h-10" label="Loading projects" />;
  if (!projects.length) return <EmptyState icon="folder" title="No projects yet" body="A project is a brief plus pages built in one of your designs' style." action={onNew && <Primary onClick={onNew}>New project</Primary>} />;
  return <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">{projects.slice(0, limit || projects.length).map((p) => <ProjectRow key={p.id} project={p} onOpen={onOpen} onDeleted={reload} />)}</div>;
}

/** The page shown in a sandboxed frame (no scripts), with tokens.css put inline, scaled to fit the space at the chosen width. */
function Preview({ html, tokensCss, width }) {
  const box = useRef(null);
  const [avail, setAvail] = useState(900);
  // re-measure whenever the space changes (window size, or Compare halving the column)
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    setAvail(el.clientWidth);
    const ro = new ResizeObserver(() => setAvail(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const srcDoc = String(html || '').replace(/<link[^>]+href=["'](?:\.\.\/|\.\/)?tokens\.css["'][^>]*>/i, `<style>${tokensCss || ''}</style>`);
  const scale = Math.min(1, avail / width);
  const height = 900;
  return (
    <div ref={box} className="w-full overflow-hidden rounded-lg border" style={{ borderColor: 'var(--color-border)', height: height * scale, background: '#fff' }}>
      <iframe title="Page preview" sandbox="" srcDoc={srcDoc} style={{ width, height, border: 0, transform: `scale(${scale})`, transformOrigin: '0 0' }} />
    </div>
  );
}

function PageBuilder({ pageId, SourceImage, onChanged }) {
  const addToast = useToastStore((s) => s.addToast);
  const [page, setPage] = useState(null);
  const [error, setError] = useState('');
  const [width, setWidth] = useState(1440);
  const [viewing, setViewing] = useState(null); // { id, html } of an older version
  const [request, setRequest] = useState('');
  const [compare, setCompare] = useState(false);
  const load = useCallback(async () => {
    const res = await api.get(`/api/design-lifter/pages/${pageId}`);
    if (!res.ok) { setError(await readError(res)); return; }
    setPage(await res.json());
  }, [pageId]);
  useEffect(() => { setPage(null); setViewing(null); load(); }, [load]);
  useEffect(() => {
    if (!page || page.status !== 'building') return undefined;
    const t = setInterval(async () => {
      const res = await api.get(`/api/design-lifter/pages/${pageId}/status`).catch(() => null);
      if (!res || !res.ok) return;
      const s = await res.json();
      if (s.status === 'building') setPage((p) => ({ ...p, ...s }));
      else { setViewing(null); load(); onChanged && onChanged(); }
    }, 2000);
    return () => clearInterval(t);
  }, [page, pageId, load, onChanged]);

  if (error) return <p className="text-sm" style={{ color: '#ef4444' }}>{error}</p>;
  if (!page) return <Skeleton lines={4} className="h-8" label="Loading the page" />;
  const building = page.status === 'building';
  const shown = viewing || (page.html ? { id: page.currentVersionId, html: page.html } : null);
  const shownVersion = shown && page.versions.find((v) => v.id === shown.id);
  const post = async (url, body, okText) => {
    const res = await api.post(url, body || {});
    if (!res.ok) { addToast(await readError(res), 'error'); return false; }
    if (okText) addToast(okText, 'success');
    await load();
    return true;
  };
  const view = async (v) => {
    if (v.id === page.currentVersionId) { setViewing(null); return; }
    const res = await api.get(`/api/design-lifter/pages/${pageId}/versions/${v.id}`);
    if (res.ok) setViewing({ id: v.id, html: (await res.json()).html });
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_340px] gap-4 items-start">
      <div className="space-y-2 min-w-0">
        {building && (
          <div className="space-y-1" role="status">
            <div className="text-sm" style={{ color: 'var(--color-text)' }}>{page.stage || 'Starting…'}</div>
            <div className="h-2 rounded-full overflow-hidden" style={{ background: 'var(--color-border)' }}>
              <div className="h-full transition-all duration-200" style={{ width: `${page.progress || 2}%`, background: 'var(--color-primary)' }} />
            </div>
            <p className="text-xs" style={{ color: 'var(--color-muted)' }}>A page takes a minute or two. You can leave; it carries on.</p>
          </div>
        )}
        {page.status === 'failed' && <p className="text-sm" style={{ color: '#ef4444' }}>{page.errorMessage}</p>}
        {page.status === 'failed' && !page.currentVersionId && (
          <Tooltip text="Build this page again with the same brief and prompt (an AI call)."><Primary onClick={() => post(`/api/design-lifter/pages/${pageId}/rebuild`)}>Build it again</Primary></Tooltip>
        )}
        {shown && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {WIDTHS.map(([label, w, tip]) => <Tooltip key={w} text={tip}><Small active={width === w} onClick={() => setWidth(w)}>{label}</Small></Tooltip>)}
              {SourceImage && page.sourceCaptureId && (
                <Tooltip text="Show the inspiration site's screenshot beside the page, to compare the style."><Small active={compare} onClick={() => setCompare(!compare)}>Compare with source</Small></Tooltip>
              )}
              {viewing && <span className="text-xs" style={{ color: '#f59e0b' }}>Showing version {shownVersion && shownVersion.versionNo}, not the current one.</span>}
              {(shownVersion && shownVersion.warnings || []).map((w) => (
                <Tooltip key={w.kind} text={`${w.text}${w.values ? ` ${w.values.join(', ')}` : ''}${w.phrases ? ` "${w.phrases.join('", "')}"` : ''}`}>
                  <span className="text-[11px] px-1.5 py-0.5 rounded" style={{ background: w.kind === 'tokens' ? '#f59e0b' : '#ef4444', color: '#fff' }}>⚠️ {WARN_LABEL[w.kind] || w.kind}</span>
                </Tooltip>
              ))}
            </div>
            <div className={compare ? 'grid grid-cols-2 gap-2' : ''}>
              <Preview html={shown.html} tokensCss={page.tokensCss} width={width} />
              {compare && (
                <div className="rounded-lg border overflow-y-auto" style={{ borderColor: 'var(--color-border)', maxHeight: 900 }}>
                  <SourceImage captureId={page.sourceCaptureId} alt="The inspiration site" className="w-full block" />
                </div>
              )}
            </div>
          </>
        )}
      </div>
      <aside className="space-y-3">
        {page.currentVersionId && (
          <section className="rounded-2xl border p-3 space-y-2" style={CARD}>
            <h4 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Ask for a change</h4>
            <Tooltip text="Say what to change in plain words. A new version is made; the old ones are kept.">
              <VoiceInput value={request} onChange={setRequest} type="textarea" rows={3} placeholder="Make the hero shorter and the buttons bigger" className={field} style={fieldStyle} disabled={building} />
            </Tooltip>
            <Tooltip text="Send the change to the AI (a minute or two; costs a few cents).">
              <Primary disabled={building || !request.trim()} onClick={async () => { if (await post(`/api/design-lifter/pages/${pageId}/change`, { request })) setRequest(''); }}>Make the change</Primary>
            </Tooltip>
          </section>
        )}
        {page.versions.length > 0 && (
          <section className="rounded-2xl border p-3 space-y-2" style={CARD}>
            <h4 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Versions</h4>
            <ul className="space-y-1.5 max-h-96 overflow-y-auto">
              {page.versions.map((v) => {
                const current = v.id === page.currentVersionId;
                return (
                  <li key={v.id} className="rounded-lg border px-2 py-1.5 text-xs space-y-1" style={{ borderColor: shown && shown.id === v.id ? 'var(--color-primary)' : 'var(--color-border)' }}>
                    <div className="flex items-center gap-2" style={{ color: 'var(--color-text)' }}>
                      <strong>v{v.versionNo}</strong>
                      <span style={{ color: 'var(--color-muted)' }}>{v.reason}{current ? ' · current' : ''}</span>
                      {v.costUsd != null && <span className="ml-auto" style={{ color: 'var(--color-muted)' }}>US${Number(v.costUsd).toFixed(3)}</span>}
                    </div>
                    {v.changeRequest && <div className="truncate" style={{ color: 'var(--color-muted)' }} title={v.changeRequest}>{v.changeRequest}</div>}
                    <div className="flex gap-2">
                      <Tooltip text="Show this version in the preview."><Small onClick={() => view(v)} disabled={shown && shown.id === v.id}>View</Small></Tooltip>
                      {!current && <Tooltip text="Make a copy of this version the current one (no AI)."><Small onClick={() => post(`/api/design-lifter/pages/${pageId}/restore/${v.id}`, null, `Version ${v.versionNo} restored.`).then(() => setViewing(null))} disabled={building}>Restore</Small></Tooltip>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </aside>
    </div>
  );
}

/** One project: the brief (editable), the pages, and the builder for the open page. */
export function ProjectView({ id, onGone, SourceImage }) {
  const addToast = useToastStore((s) => s.addToast);
  const [project, setProject] = useState(null);
  const [error, setError] = useState('');
  const [brief, setBrief] = useState({});
  const [editing, setEditing] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [openPage, setOpenPage] = useState(null);
  const load = useCallback(async () => {
    const res = await api.get(`/api/design-lifter/projects/${id}`);
    if (!res.ok) { setError(await readError(res)); return; }
    const p = await res.json();
    setProject(p);
    setBrief(p.brief || {});
    setOpenPage((cur) => cur || (p.pages[0] && p.pages[0].id) || null);
  }, [id]);
  useEffect(() => { setProject(null); setOpenPage(null); load(); }, [load]);
  if (error) return <EmptyState icon="alert-triangle" title="Not found" body={error} action={<Primary onClick={onGone}>Your projects</Primary>} />;
  if (!project) return <Skeleton lines={4} className="h-6" label="Loading the project" />;
  const home = project.pages.find((g) => g.pageType === 'home');
  const saveBrief = async () => {
    const res = await api.patch(`/api/design-lifter/projects/${id}`, { brief });
    if (!res.ok) { addToast(await readError(res), 'error'); return; }
    setEditing(false); addToast('Brief saved. It is used for the next build or change.', 'success'); load();
  };
  const buildHome = async () => {
    const res = await api.post(`/api/design-lifter/projects/${id}/pages`, { pageType: 'home', prompt });
    if (!res.ok) { addToast(await readError(res), 'error'); return; }
    const { id: pid } = await res.json();
    setPrompt(''); setOpenPage(pid); load();
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="text-lg font-semibold" style={{ color: 'var(--color-text)' }}>{project.name}</h2>
        <span className="text-xs" style={{ color: 'var(--color-muted)' }}>in the style of {project.design ? project.design.name : 'a deleted design'}</span>
      </div>
      <section className="rounded-2xl border p-4 space-y-3" style={CARD}>
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Brief</h3>
          {!editing && <Tooltip text="Change the brief. Existing versions stay as they are; the next build or change uses the new brief."><Small onClick={() => setEditing(true)}>Edit</Small></Tooltip>}
        </div>
        {editing ? (
          <>
            <BriefFields brief={brief} onChange={setBrief} />
            <div className="flex gap-2">
              <Tooltip text="Save the brief."><Primary onClick={saveBrief}>Save brief</Primary></Tooltip>
              <Tooltip text="Leave the brief as it was."><Small onClick={() => { setBrief(project.brief || {}); setEditing(false); }}>Cancel</Small></Tooltip>
            </div>
          </>
        ) : (
          <dl className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1 text-sm">
            {BRIEF.map(([key, label]) => (
              <div key={key} className="flex gap-2"><dt className="shrink-0" style={{ color: 'var(--color-muted)' }}>{label}:</dt><dd style={{ color: 'var(--color-text)' }}>{project.brief[key] || '—'}</dd></div>
            ))}
          </dl>
        )}
      </section>
      {!home && (
        <section className="rounded-2xl border p-4 space-y-2 max-w-3xl" style={CARD}>
          <h3 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Build the homepage</h3>
          <Tooltip text="Anything this page needs beyond the brief: sections, a message, a call to action.">
            <VoiceInput value={prompt} onChange={setPrompt} type="textarea" rows={3} placeholder="A big phone number in the hero, and a section on emergency call-outs" className={field} style={fieldStyle} />
          </Tooltip>
          <Tooltip text="Write the homepage with the AI in this design's style (a minute or two; costs a few cents).">
            <Primary onClick={buildHome}>Build the homepage</Primary>
          </Tooltip>
          <p className="text-xs" style={{ color: 'var(--color-muted)' }}>Internal pages (About, Services, Contact …) come in the next milestone.</p>
        </section>
      )}
      {project.pages.length > 1 && (
        <div className="flex gap-2">{project.pages.map((g) => <Small key={g.id} active={openPage === g.id} onClick={() => setOpenPage(g.id)}>{g.title}</Small>)}</div>
      )}
      {openPage && <PageBuilder key={openPage} pageId={openPage} SourceImage={SourceImage} onChanged={load} />}
    </div>
  );
}

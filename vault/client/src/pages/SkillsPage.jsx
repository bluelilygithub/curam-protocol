import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import api from '../utils/apiClient';
import useAuthStore from '../store/authStore';
import useToastStore from '../store/toastStore';
import useProcessingStore from '../store/processingStore';
import { useIcon } from '../providers/IconProvider';
import Tooltip from '../components/Tooltip';
import EmptyState from '../components/EmptyState';
import Skeleton from '../components/Skeleton';
import ToolInfoModal, { useToolInfoModal } from '../components/ToolInfoModal';
import PcLinkStatus from '../components/PcLinkStatus';

// Skills (admin): the owner's Claude Code SKILL.md files. Vault's database holds the master copy (edit from anywhere); the PC copy in
// .claude is read and written through PC Link (tools skills.list / skills.write); changes made on the PC (Claude Code, plugin updates) arrive
// by themselves through PC Link's watcher. Every version is kept (History). Server: routes/skills.js. Docs: docs/skills.md.

const FIELD = { background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text)' };
const BTN = 'text-sm px-3 py-1.5 rounded-md border hover:opacity-70 transition-opacity duration-200 disabled:opacity-40';
const PRIMARY = { background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', borderColor: 'var(--color-primary)' };
const PLAIN = { borderColor: 'var(--color-border)', color: 'var(--color-text)' };
const MINE = 'Your skills';
const REMOVED = 'Removed from your PC';
const DAY_MS = 24 * 3600 * 1000;
// Safe-to-edit levels come from the server (config/skillSafety.js); status colours are outside the theme on purpose (client/DESIGN.md)
const SAFETY_COLOR = { safe: '#16a34a', caution: '#f59e0b', locked: '#ef4444', unused: 'var(--color-muted)' };
const SOURCE_LABEL = { pc: 'On the PC', vault: 'In Vault', import: 'Imported' };
const when = (v) => new Date(v).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const PC_TOOLS = ['skills.list', 'skills.write'];

// "skills/x/SKILL.md" -> Your skills; "plugins/cache/<marketplace>/<plugin>/<version>/..." -> Plugin: <plugin> <version>
function describe(s) {
  const parts = s.path.split('/');
  const plugin = parts[0] === 'plugins';
  const recentPc = !!s.changedOnPcAt && Date.now() - new Date(s.changedOnPcAt).getTime() < DAY_MS;
  const fileName = s.skillDir ? s.path.slice(s.skillDir.length + 1) : parts[parts.length - 1];
  const dir = s.isSkill ? s.path.slice(0, s.path.lastIndexOf('/')) : s.skillDir;
  return { ...s, dir, fileName, name: s.isSkill ? parts[parts.length - 2] : fileName, plugin, recentPc, source: s.deletedOnPcAt ? REMOVED : plugin ? `Plugin: ${parts[3]} ${parts[4]}` : MINE };
}

async function json(res, fallback) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || fallback);
  return body;
}

export default function SkillsPage() {
  const user = useAuthStore((s) => s.user);
  const addToast = useToastStore((s) => s.addToast);
  const { startProcessing, stopProcessing } = useProcessingStore();
  const getIcon = useIcon();
  const info = useToolInfoModal('vault_skills_info_seen');
  const [skills, setSkills] = useState(null);
  const [pc, setPc] = useState(null);
  const [search, setSearch] = useState('');
  const [current, setCurrent] = useState(null);
  const [content, setContent] = useState('');
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState(null);     // versions of the open skill, or null when the panel is closed
  const [preview, setPreview] = useState(null);     // one version being looked at
  const [changedUnder, setChangedUnder] = useState(false); // the open skill changed on the PC while you were editing it
  const [overrideId, setOverrideId] = useState(null);    // a locked skill the person chose to edit anyway
  const [confirmOverride, setConfirmOverride] = useState(false);
  const [purposeInfo, setPurposeInfo] = useState(null);   // Purpose panel: null closed, { loading } or the answer
  const [onlySafe, setOnlySafe] = useState(false);
  const [showUnused, setShowUnused] = useState(false);
  const [copyName, setCopyName] = useState(null); // "Make my own copy": null closed, otherwise the new name being typed
  const [copying, setCopying] = useState(false);
  const dirty = content !== saved;
  const pcReady = !!(pc?.online && pc?.allowed);

  const load = useCallback(() => api.get('/api/skills').then((r) => json(r, 'Could not load skills.'))
    .then((d) => setSkills(d.skills.map(describe))).catch((e) => { setSkills([]); addToast(e.message, 'error'); }), [addToast]);

  useEffect(() => { if (user?.isAdmin) load(); }, [user?.isAdmin, load]);
  // while edits are on their way to the PC, refresh so the amber dots clear when the PC has saved them
  const pending = useMemo(() => (skills || []).filter((s) => s.pending), [skills]);
  // files of each skill (SKILL.md first), and whether any of them is pending or changed on the PC
  const filesByDir = useMemo(() => {
    const m = new Map();
    for (const r of skills || []) {
      if (!r.dir) continue;
      if (!m.has(r.dir)) m.set(r.dir, []);
      m.get(r.dir).push(r);
    }
    for (const list of m.values()) list.sort((a, b) => (a.isSkill ? -1 : b.isSkill ? 1 : a.fileName.localeCompare(b.fileName)));
    return m;
  }, [skills]);
  // while the PC is connected, refresh so its changes (and saves reaching it) show up without reloading the page
  useEffect(() => {
    if (!pcReady) return undefined;
    const t = setInterval(load, pending.length ? 5000 : 15000);
    return () => clearInterval(t);
  }, [pending.length, pcReady, load]);

  // the open skill changed in Vault (from the PC): take it if you have not typed anything, otherwise say so
  const currentRow = useMemo(() => (current && skills ? skills.find((s) => s.id === current.id) : null), [current, skills]);
  useEffect(() => {
    if (!currentRow || !current || currentRow.updatedAt === current.updatedAt) return;
    (async () => {
      try {
        const full = await json(await api.get(`/api/skills/${current.id}`), 'Could not refresh that skill.');
        if (full.content === saved) { setCurrent(currentRow); return; }
        if (!dirty) { setContent(full.content); setSaved(full.content); setCurrent(currentRow); if (history) loadHistory(currentRow); }
        else setChangedUnder(true);
      } catch { /* next refresh tries again */ }
    })();
  }, [currentRow]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const map = new Map();
    for (const s of skills || []) {
      if (!s.isSkill) continue;
      if (q && !s.path.toLowerCase().includes(q)) continue;
      if (s.safety?.level === 'unused' && !showUnused) continue;
      if (onlySafe && s.safety?.level !== 'safe') continue;
      if (!map.has(s.source)) map.set(s.source, []);
      map.get(s.source).push(s);
    }
    for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    const rank = (k) => (k === MINE ? 0 : k === REMOVED ? 2 : 1);
    return [...map.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
  }, [skills, search, onlySafe, showUnused]);
  const unusedCount = useMemo(() => (skills || []).filter((s) => s.isSkill && s.safety?.level === 'unused').length, [skills]);
  const safeCount = useMemo(() => (skills || []).filter((s) => s.isSkill && s.safety?.level === 'safe').length, [skills]);
  const skillCount = useMemo(() => (skills || []).filter((s) => s.isSkill).length, [skills]);

  const importFromPc = async () => {
    startProcessing('Reading skills from your PC…', 'PC Link reads every SKILL.md in .claude/skills and .claude/plugins/cache.');
    try {
      const r = await json(await api.post('/api/skills/import-from-pc', {}), 'Import failed.');
      addToast(`Read your PC: ${r.imported} new or changed, ${r.unchanged} the same.${r.kept ? ` Kept ${r.kept} edited in Vault and not yet on the PC.` : ''}`, 'success');
      await load();
    } catch (e) { addToast(e.message, 'error', 15000); } finally { stopProcessing(); }
  };

  const sendPending = async () => {
    try {
      const r = await json(await api.post('/api/skills/send-pending', {}), 'Could not send them.');
      addToast(r.online ? `Sending ${r.queued} skill${r.queued === 1 ? '' : 's'} to your PC.` : `${r.queued} skill${r.queued === 1 ? '' : 's'} will be saved on your PC when it is next connected.`, 'success');
      await load();
    } catch (e) { addToast(e.message, 'error', 15000); }
  };

  const open = async (s) => {
    if (dirty && !window.confirm('Discard your unsaved changes?')) return;
    try {
      const full = await json(await api.get(`/api/skills/${s.id}`), 'Could not open that skill.');
      setCurrent({ ...s, safety: full.safety || s.safety }); setContent(full.content); setSaved(full.content); setChangedUnder(false); setPreview(null);
      setOverrideId(null); setConfirmOverride(false); setPurposeInfo(null); setCopyName(null);
      if (history) loadHistory(s);
    } catch (e) { addToast(e.message, 'error'); }
  };

  async function loadHistory(s = current) {
    try { setHistory((await json(await api.get(`/api/skills/${s.id}/history`), 'Could not load the history.')).versions); }
    catch (e) { addToast(e.message, 'error'); }
  }
  const showVersion = async (v) => {
    try { setPreview(await json(await api.get(`/api/skills/${current.id}/history/${v.id}`), 'Could not open that version.')); }
    catch (e) { addToast(e.message, 'error'); }
  };
  const reloadFromVault = async () => {
    const full = await json(await api.get(`/api/skills/${current.id}`), 'Could not reload.');
    setContent(full.content); setSaved(full.content); setChangedUnder(false); setCurrent(currentRow || current);
  };

  const showPurpose = async () => {
    if (purposeInfo) { setPurposeInfo(null); return; }
    setPurposeInfo({ loading: true });
    try { setPurposeInfo(await json(await api.post(`/api/skills/${current.id}/purpose`, {}), 'Could not explain this skill.')); }
    catch (e) { setPurposeInfo(null); addToast(e.message, 'error'); }
  };

  const skillRow = current ? (filesByDir.get(current.dir) || []).find((x) => x.isSkill) : null;
  const makeCopy = async () => {
    setCopying(true);
    try {
      const r = await json(await api.post(`/api/skills/${skillRow.id}/copy`, { name: copyName }), 'Could not make the copy.');
      addToast(`Copied to .claude/${r.path} (${r.files} files). It appears under Your skills in a few seconds, safe to edit. Change its description so Claude knows when to use yours instead of the original.`, 'success', 15000);
      setCopyName(null);
      setTimeout(load, 3000);
    } catch (e) { addToast(e.message, 'error', 15000); } finally { setCopying(false); }
  };

  const save = async () => {
    setSaving(true);
    try {
      const r = await json(await api.put(`/api/skills/${current.id}`, { content, override: overrideId === current.id }), 'Save failed.');
      setSaved(content); setChangedUnder(false); setCurrent((c) => ({ ...c, updatedAt: r.updatedAt }));
      if (history) loadHistory();
      if (r.pc === 'sent') addToast('Saved in Vault and sent to your PC.', 'success');
      else if (r.pc === 'waiting') addToast('Saved in Vault. It will be saved on your PC when the PC is next connected.', 'success');
      else addToast(`Saved in Vault, but not sent to your PC: ${r.pc}`, 'error', 15000);
      await load();
    } catch (e) { addToast(e.message, 'error'); } finally { setSaving(false); }
  };

  if (!user?.isAdmin) return <Navigate to="/" replace />;

  const importTip = !pc?.setUp ? 'Set up PC Link first (click the status light).' : !pc.allowed ? 'Your PC does not allow the skills tools yet (click the status light).'
    : !pc.online ? 'Your PC is offline. Turn it on and try again.' : 'Read every SKILL.md from your PC into Vault. Skills edited here and not yet on the PC are kept.';

  return (
    <div className="p-4 sm:p-6 max-w-[1700px] mx-auto">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-1.5" style={{ color: 'var(--color-text)' }}>
            Skills
            <Tooltip text="Where skills are kept, how they reach your PC, and when edits are lost.">
              <button type="button" onClick={info.open} aria-label="How Skills works" className="hover:opacity-70 transition-opacity duration-200" style={{ color: 'var(--color-muted)', lineHeight: 1, background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}>
                {getIcon('info', { size: 14 })}
              </button>
            </Tooltip>
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--color-muted)' }}>Your Claude Code SKILL.md files, kept in Vault and saved to your PC through PC Link. Edit from any device.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PcLinkStatus tools={PC_TOOLS} onChange={setPc} />
          <Tooltip text={importTip}>
            <button type="button" onClick={importFromPc} disabled={!pcReady} className={BTN} style={PLAIN}>Import from PC</button>
          </Tooltip>
          {pending.length > 0 && (
            <Tooltip text="Send every skill with an amber dot to your PC again (now if it is connected, otherwise when it is next on).">
              <button type="button" onClick={sendPending} disabled={!pc?.setUp || !pc?.allowed} className={BTN} style={PRIMARY}>Send {pending.length} to PC</button>
            </Tooltip>
          )}
        </div>
      </div>

      {info.show && (
        <ToolInfoModal title="How Skills Works" onClose={info.close}>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>Vault keeps a copy of your Claude Code skills, so you can edit them on the live site from any device. Claude Code itself still reads the files on your PC, in the <strong>.claude</strong> folder.</p>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>Vault reaches your PC through <strong>PC Link</strong> (Admin → PC Link), set up once. <strong>Import from PC</strong> reads your own skills (.claude/skills) and installed plugins (.claude/plugins/cache) into Vault.</p>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}><strong>Save</strong> stores your edit in Vault and sends it to the PC. If the PC is off, it waits (amber dot) and is saved when the PC is next connected. The PC keeps the previous text in .vault-pc-link\backups.</p>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}><strong>Changes on your PC come in by themselves.</strong> When Claude Code (or a plugin update, or you) creates, changes or deletes a skill on the PC, Vault has it within seconds while the PC is on. If you had an edit waiting here, yours wins and the PC's text is kept in <strong>History</strong>. Deleted skills move to "Removed from your PC".</p>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>Edits to a <strong>plugin</strong> skill are replaced when that plugin updates. Claude Code reads a changed skill in its next session.</p>
        </ToolInfoModal>
      )}

      {!skills && <Skeleton lines={6} />}
      {skills && !skills.length && (
        <EmptyState icon="wand" title="No skills in Vault yet"
          body={pcReady ? 'Import them from your PC to start.' : 'Connect your PC with PC Link (click the status light above), then import your skills.'}
          action={pcReady && <button type="button" onClick={importFromPc} className={BTN} style={PRIMARY}>Import from PC</button>} />
      )}
      {skills?.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-4">
          <div className="rounded-lg border p-2 lg:max-h-[calc(100dvh-180px)] overflow-y-auto" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
            <div className="flex flex-wrap gap-x-3 gap-y-1 px-1 mb-2 text-xs" style={{ color: 'var(--color-text)' }}>
              <Tooltip text="Show only your own skills, which nothing else depends on and no update overwrites.">
                <label className="flex items-center gap-1 cursor-pointer"><input type="checkbox" checked={onlySafe} onChange={(e) => setOnlySafe(e.target.checked)} />Only safe to edit ({safeCount})</label>
              </Tooltip>
              {unusedCount > 0 && (
                <Tooltip text="Copies meant for another tool (OpenClaw). Claude Code never reads them, so they are hidden.">
                  <label className="flex items-center gap-1 cursor-pointer"><input type="checkbox" checked={showUnused} onChange={(e) => setShowUnused(e.target.checked)} />Show unused copies ({unusedCount})</label>
                </Tooltip>
              )}
            </div>
            <Tooltip text="Filter by skill name, plugin or path.">
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${skillCount} skills`} aria-label="Search skills" className="w-full text-sm px-2 py-1.5 rounded-md border mb-2" style={FIELD} />
            </Tooltip>
            {!groups.length && <p className="text-sm p-2" style={{ color: 'var(--color-muted)' }}>No skills match.</p>}
            {groups.map(([source, list]) => (
              <div key={source} className="mb-3">
                <div className="text-[11px] uppercase tracking-wide px-2 mb-1 flex items-center gap-1" style={{ color: 'var(--color-muted)' }}>
                  {source}
                  {list.every((x) => x.safety?.level === list[0].safety?.level) && list[0].safety && (
                    <Tooltip text={list[0].safety.reason}>
                      <span className="normal-case tracking-normal px-1.5 rounded-full border" style={{ borderColor: SAFETY_COLOR[list[0].safety.level], color: SAFETY_COLOR[list[0].safety.level] }}>{list[0].safety.label}</span>
                    </Tooltip>
                  )}
                </div>
                {list.map((s) => (
                  <Tooltip key={s.id} text={s.pending ? `${s.path} (edited, not yet saved on your PC)` : s.deletedOnPcAt ? `${s.path} (deleted on your PC ${when(s.deletedOnPcAt)}; Save puts it back)` : s.recentPc ? `${s.path} (changed on your PC ${when(s.changedOnPcAt)})` : `${s.path}. ${s.safety?.label || ''}: ${s.safety?.reason || ''}`}>
                    <button type="button" onClick={() => open(s)} className="w-full text-left text-sm px-2 py-1 rounded hover:opacity-70 transition-opacity duration-200 truncate"
                      style={{ color: 'var(--color-text)', background: current?.dir === s.dir ? 'var(--color-bg)' : 'transparent', fontWeight: current?.dir === s.dir ? 600 : 400 }}>
                      <span aria-label={s.safety?.label} className="inline-block w-1.5 h-1.5 rounded-sm mr-1.5 align-middle" style={{ background: SAFETY_COLOR[s.safety?.level] || 'transparent' }} />
                      {s.name}{(filesByDir.get(s.dir) || [s]).some((x) => x.pending) && <span style={{ color: '#f59e0b' }}> •</span>}{!(filesByDir.get(s.dir) || [s]).some((x) => x.pending) && (filesByDir.get(s.dir) || [s]).some((x) => x.recentPc) && <span style={{ color: 'var(--color-primary)' }}> •</span>}
                      {(filesByDir.get(s.dir) || []).length > 1 && <span className="text-[11px] ml-1" style={{ color: 'var(--color-muted)' }}>{filesByDir.get(s.dir).length} files</span>}
                    </button>
                  </Tooltip>
                ))}
              </div>
            ))}
          </div>

          <div className="rounded-lg border p-3 flex flex-col min-h-[60vh]" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
            {!current ? (
              <EmptyState icon="file-text" title="Pick a skill" body="Choose a skill on the left to edit it. An amber dot means it was edited in Vault and is not on your PC yet; a coloured dot means it changed on your PC in the last day." />
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate" style={{ color: 'var(--color-text)' }}>{skillRow?.name || current.name}{!current.isSkill && <span className="font-normal" style={{ color: 'var(--color-muted)' }}> / {current.fileName}</span>}{dirty ? ' (unsaved)' : ''}</div>
                    <div className="text-xs truncate" style={{ color: 'var(--color-muted)' }}>.claude/{current.path}</div>
                    {current.safety && <div className="text-xs font-semibold" style={{ color: SAFETY_COLOR[current.safety.level] }}>{current.safety.label}</div>}
                  </div>
                  <div className="flex gap-2">
                    <Tooltip text="What this skill is for, when Claude uses it, what it relies on, and whether it is safe to edit.">
                      <button type="button" onClick={showPurpose} className={BTN} style={PLAIN} aria-pressed={!!purposeInfo}>Purpose</button>
                    </Tooltip>
                    <Tooltip text="Every earlier version of this skill: changed on your PC, edited in Vault or imported. Look at one and use it.">
                      <button type="button" onClick={() => { if (history) { setHistory(null); setPreview(null); } else loadHistory(); }} className={BTN} style={PLAIN} aria-pressed={!!history}>History</button>
                    </Tooltip>
                    <Tooltip text="Undo every change since the last save.">
                      <button type="button" onClick={() => setContent(saved)} disabled={!dirty} className={BTN} style={PLAIN}>Revert</button>
                    </Tooltip>
                    <Tooltip text="Save in Vault and send to your PC (Ctrl+S). If the PC is off it is saved there when it is next on.">
                      <button type="button" onClick={save} disabled={!dirty || saving} className={BTN} style={PRIMARY}>{saving ? 'Saving…' : 'Save'}</button>
                    </Tooltip>
                  </div>
                </div>
                {(filesByDir.get(current.dir) || []).length > 1 && (
                  <div className="flex flex-wrap gap-1 mb-2" role="tablist" aria-label="Files of this skill">
                    {filesByDir.get(current.dir).map((fr) => (
                      <Tooltip key={fr.id} text={fr.isSkill ? 'The skill itself: what Claude reads first.' : `A file of this skill: ${fr.fileName}`}>
                        <button type="button" role="tab" aria-selected={fr.id === current.id} onClick={() => fr.id !== current.id && open(fr)}
                          className="text-xs px-2 py-1 rounded-md border hover:opacity-70 transition-opacity duration-200"
                          style={{ borderColor: 'var(--color-border)', background: fr.id === current.id ? 'var(--color-primary)' : 'transparent', color: fr.id === current.id ? 'var(--color-on-primary, #fff)' : 'var(--color-text)' }}>
                          {fr.isSkill ? 'SKILL.md' : fr.fileName}{fr.pending && ' •'}
                        </button>
                      </Tooltip>
                    ))}
                  </div>
                )}
                {skillRow && skillRow.safety?.level !== 'safe' && (
                  <div className="text-xs mb-2 flex flex-wrap items-center gap-2" style={{ color: 'var(--color-text)' }}>
                    {copyName === null ? (
                      <Tooltip text="Copy this whole skill (all its files and scripts) into your own skills under a new name. Your copy is safe to edit and survives updates; the original keeps working.">
                        <button type="button" onClick={() => setCopyName(`${skillRow.name}-custom`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 60))} className={BTN} style={PLAIN} disabled={!pcReady}>Make my own copy</button>
                      </Tooltip>
                    ) : (
                      <>
                        <span>New skill name</span>
                        <Tooltip text="Lowercase letters, digits and hyphens. It becomes the folder name and the skill's name.">
                          <input value={copyName} onChange={(e) => setCopyName(e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 60))} aria-label="New skill name" className="text-xs px-2 py-1 rounded-md border" style={FIELD} />
                        </Tooltip>
                        <Tooltip text="Your PC copies the folder now; the copy appears in this list a few seconds later.">
                          <button type="button" onClick={makeCopy} disabled={copying || copyName.length < 2} className={BTN} style={PRIMARY}>{copying ? 'Copying…' : 'Copy'}</button>
                        </Tooltip>
                        <button type="button" onClick={() => setCopyName(null)} className={BTN} style={PLAIN}>Cancel</button>
                      </>
                    )}
                  </div>
                )}
                {current.safety && current.safety.level !== 'safe' && (
                  <div className="text-xs mb-2 rounded-md border p-2" style={{ borderColor: SAFETY_COLOR[current.safety.level], color: 'var(--color-text)' }}>
                    <strong style={{ color: SAFETY_COLOR[current.safety.level] }}>{current.safety.label}.</strong> {current.safety.reason}
                    {(current.safety?.level === 'locked' || current.safety?.level === 'unused') && overrideId !== current.id && (
                      <span className="ml-2 inline-flex items-center gap-2">
                        {!confirmOverride ? (
                          <Tooltip text="Unlock the editor for this skill. It stays marked as risky.">
                            <button type="button" onClick={() => setConfirmOverride(true)} className="underline hover:opacity-70 transition-opacity duration-200">Edit anyway</button>
                          </Tooltip>
                        ) : (
                          <>Edit it knowing it may break something or be overwritten?
                            <button type="button" onClick={() => { setOverrideId(current.id); setConfirmOverride(false); }} className="underline hover:opacity-70 transition-opacity duration-200" style={{ color: '#ef4444' }}>Yes</button>
                            <button type="button" onClick={() => setConfirmOverride(false)} className="underline hover:opacity-70 transition-opacity duration-200">No</button>
                          </>
                        )}
                      </span>
                    )}
                    {(current.safety?.level === 'locked' || current.safety?.level === 'unused') && overrideId === current.id && <span className="ml-2" style={{ color: '#ef4444' }}>Unlocked for editing.</span>}
                  </div>
                )}
                {purposeInfo && (
                  <div className="text-sm mb-2 rounded-md border p-3 space-y-1.5" style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' }}>
                    {purposeInfo.loading ? <Skeleton lines={3} label="Reading the skill" /> : (
                      <>
                        {purposeInfo.summary ? (
                          <>
                            <p><strong>What it is for:</strong> {purposeInfo.summary.purpose}</p>
                            {purposeInfo.summary.usedWhen && <p><strong>When Claude uses it:</strong> {purposeInfo.summary.usedWhen}</p>}
                            {purposeInfo.summary.reliesOn?.length > 0 && <p><strong>Relies on:</strong> {purposeInfo.summary.reliesOn.join(', ')}</p>}
                          </>
                        ) : <p className="text-xs" style={{ color: '#f59e0b' }}>{purposeInfo.summaryError}</p>}
                        {purposeInfo.frontmatter?.description && <p className="text-xs" style={{ color: 'var(--color-muted)' }}><strong>Its own description:</strong> {purposeInfo.frontmatter.description}</p>}
                        <p className="text-xs" style={{ color: 'var(--color-muted)' }}><strong style={{ color: SAFETY_COLOR[purposeInfo.safety.level] }}>{purposeInfo.safety.label}:</strong> {purposeInfo.safety.reason}</p>
                        {purposeInfo.summary && <p className="text-[11px]" style={{ color: 'var(--color-muted)' }}>Summary written by AI from the skill's text{purposeInfo.cached ? ' (saved earlier)' : ''}; it can be wrong. The skill file is the record.</p>}
                      </>
                    )}
                  </div>
                )}
                {current.deletedOnPcAt && <div className="text-xs mb-2" style={{ color: '#f59e0b' }}>Deleted on your PC {when(current.deletedOnPcAt)}. Saving puts it back on the PC.</div>}
                {changedUnder && (
                  <div className="text-xs mb-2 flex flex-wrap items-center gap-2" style={{ color: '#f59e0b' }}>
                    This skill changed on your PC while you were editing. Saving replaces the PC version (it stays in History).
                    <Tooltip text="Throw away your unsaved typing and load the version from your PC.">
                      <button type="button" onClick={reloadFromVault} className="underline hover:opacity-70 transition-opacity duration-200">Load the PC version</button>
                    </Tooltip>
                  </div>
                )}
                {history && (
                  <div className="mb-2 rounded-md border p-2 text-xs max-h-64 overflow-y-auto" style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)' }}>
                    {!history.length ? <p style={{ color: 'var(--color-muted)' }}>No earlier versions yet. From now on every change is kept here.</p> : (
                      <ul className="space-y-1">
                        {history.map((v) => (
                          <li key={v.id} className="flex flex-wrap items-baseline gap-x-2">
                            <span className="font-mono" style={{ color: 'var(--color-muted)' }}>{when(v.createdAt)}</span>
                            <span style={{ color: 'var(--color-text)' }}>{SOURCE_LABEL[v.source]}</span>
                            <span style={{ color: 'var(--color-muted)' }}>{v.note}</span>
                            {!v.deleted && (
                              <Tooltip text="Show this version.">
                                <button type="button" onClick={() => showVersion(v)} className="underline hover:opacity-70 transition-opacity duration-200" style={{ color: 'var(--color-primary)' }}>View</button>
                              </Tooltip>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {preview && (
                      <div className="mt-2 border-t pt-2" style={{ borderColor: 'var(--color-border)' }}>
                        <div className="flex flex-wrap items-center gap-2 mb-1">
                          <span style={{ color: 'var(--color-text)' }}>{SOURCE_LABEL[preview.source]}, {when(preview.createdAt)}</span>
                          <Tooltip text="Put this version in the editor. Nothing is saved until you press Save.">
                            <button type="button" onClick={() => { setContent(preview.content); setPreview(null); }} className={BTN} style={PRIMARY}>Use this version</button>
                          </Tooltip>
                          <Tooltip text="Close this version.">
                            <button type="button" onClick={() => setPreview(null)} className={BTN} style={PLAIN}>Close</button>
                          </Tooltip>
                        </div>
                        <pre className="whitespace-pre-wrap font-mono max-h-40 overflow-y-auto" style={{ color: 'var(--color-text)' }}>{preview.content}</pre>
                      </div>
                    )}
                  </div>
                )}
                <textarea value={content} onChange={(e) => setContent(e.target.value)} spellCheck={false} aria-label={`Contents of ${current.path}`}
                  readOnly={(current.safety?.level === 'locked' || current.safety?.level === 'unused') && overrideId !== current.id}
                  onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); if (dirty && !saving) save(); } }}
                  className="flex-1 w-full text-sm font-mono p-3 rounded-md border resize-none min-h-[60vh]" style={FIELD} />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

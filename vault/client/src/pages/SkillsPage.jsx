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
// .claude is read and written through PC Link (tools skills.list / skills.write). Server: routes/skills.js. Docs: docs/skills.md.

const FIELD = { background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text)' };
const BTN = 'text-sm px-3 py-1.5 rounded-md border hover:opacity-70 transition-opacity duration-200 disabled:opacity-40';
const PRIMARY = { background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', borderColor: 'var(--color-primary)' };
const PLAIN = { borderColor: 'var(--color-border)', color: 'var(--color-text)' };
const MINE = 'Your skills';
const PC_TOOLS = ['skills.list', 'skills.write'];

// "skills/x/SKILL.md" -> Your skills; "plugins/cache/<marketplace>/<plugin>/<version>/..." -> Plugin: <plugin> <version>
function describe(s) {
  const parts = s.path.split('/');
  const plugin = parts[0] === 'plugins';
  return { ...s, name: parts[parts.length - 2], plugin, source: plugin ? `Plugin: ${parts[3]} ${parts[4]}` : MINE };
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
  const dirty = content !== saved;
  const pcReady = !!(pc?.online && pc?.allowed);

  const load = useCallback(() => api.get('/api/skills').then((r) => json(r, 'Could not load skills.'))
    .then((d) => setSkills(d.skills.map(describe))).catch((e) => { setSkills([]); addToast(e.message, 'error'); }), [addToast]);

  useEffect(() => { if (user?.isAdmin) load(); }, [user?.isAdmin, load]);
  // while edits are on their way to the PC, refresh so the amber dots clear when the PC has saved them
  const pending = useMemo(() => (skills || []).filter((s) => s.pending), [skills]);
  useEffect(() => {
    if (!pending.length || !pcReady) return undefined;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [pending.length, pcReady, load]);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const map = new Map();
    for (const s of skills || []) {
      if (q && !s.path.toLowerCase().includes(q)) continue;
      if (!map.has(s.source)) map.set(s.source, []);
      map.get(s.source).push(s);
    }
    for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return [...map.entries()].sort(([a], [b]) => (a === MINE ? -1 : b === MINE ? 1 : a.localeCompare(b)));
  }, [skills, search]);

  const importFromPc = async () => {
    startProcessing('Reading skills from your PC…', 'PC Link reads every SKILL.md in .claude/skills and .claude/plugins/cache.');
    try {
      const r = await json(await api.post('/api/skills/import-from-pc', {}), 'Import failed.');
      addToast(`Loaded ${r.imported} skill${r.imported === 1 ? '' : 's'} from your PC.${r.kept ? ` Kept ${r.kept} edited in Vault and not yet on the PC.` : ''}`, 'success');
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
      setCurrent(s); setContent(full.content); setSaved(full.content);
    } catch (e) { addToast(e.message, 'error'); }
  };

  const save = async () => {
    setSaving(true);
    try {
      const r = await json(await api.put(`/api/skills/${current.id}`, { content }), 'Save failed.');
      setSaved(content);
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
            <Tooltip text="Filter by skill name, plugin or path.">
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${skills.length} skills`} aria-label="Search skills" className="w-full text-sm px-2 py-1.5 rounded-md border mb-2" style={FIELD} />
            </Tooltip>
            {!groups.length && <p className="text-sm p-2" style={{ color: 'var(--color-muted)' }}>No skills match.</p>}
            {groups.map(([source, list]) => (
              <div key={source} className="mb-3">
                <div className="text-[11px] uppercase tracking-wide px-2 mb-1 flex items-center gap-1" style={{ color: 'var(--color-muted)' }}>
                  {source}
                  {list[0].plugin && <Tooltip text="Plugin skill: edits are replaced when the plugin updates."><span style={{ color: '#f59e0b' }}>{getIcon('info', { size: 11 })}</span></Tooltip>}
                </div>
                {list.map((s) => (
                  <Tooltip key={s.id} text={s.pending ? `${s.path} (edited, not yet saved on your PC)` : s.path}>
                    <button type="button" onClick={() => open(s)} className="w-full text-left text-sm px-2 py-1 rounded hover:opacity-70 transition-opacity duration-200 truncate"
                      style={{ color: 'var(--color-text)', background: current?.id === s.id ? 'var(--color-bg)' : 'transparent', fontWeight: current?.id === s.id ? 600 : 400 }}>
                      {s.name}{s.pending && <span style={{ color: '#f59e0b' }}> •</span>}
                    </button>
                  </Tooltip>
                ))}
              </div>
            ))}
          </div>

          <div className="rounded-lg border p-3 flex flex-col min-h-[60vh]" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
            {!current ? (
              <EmptyState icon="file-text" title="Pick a skill" body="Choose a skill on the left to edit it. An amber dot means it was edited in Vault and is not saved on your PC yet." />
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate" style={{ color: 'var(--color-text)' }}>{current.name}{dirty ? ' (unsaved)' : ''}</div>
                    <div className="text-xs truncate" style={{ color: 'var(--color-muted)' }}>.claude/{current.path}</div>
                    {current.plugin && <div className="text-xs" style={{ color: '#f59e0b' }}>Plugin skill: your edits are replaced when this plugin updates.</div>}
                  </div>
                  <div className="flex gap-2">
                    <Tooltip text="Undo every change since the last save.">
                      <button type="button" onClick={() => setContent(saved)} disabled={!dirty} className={BTN} style={PLAIN}>Revert</button>
                    </Tooltip>
                    <Tooltip text="Save in Vault and send to your PC (Ctrl+S). If the PC is off it is saved there when it is next on.">
                      <button type="button" onClick={save} disabled={!dirty || saving} className={BTN} style={PRIMARY}>{saving ? 'Saving…' : 'Save'}</button>
                    </Tooltip>
                  </div>
                </div>
                <textarea value={content} onChange={(e) => setContent(e.target.value)} spellCheck={false} aria-label={`Contents of ${current.path}`}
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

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
import { supported, storedFolder, pickFolder, allowWrite, readSkills, writeSkill } from './skills/pcFolder';

// Skills (admin): the owner's Claude Code SKILL.md files. Vault's database holds the master copy (edit from anywhere); the browser reads
// and writes the PC copy in the .claude folder (skills/pcFolder.js, Chrome/Edge). Server: routes/skills.js. Docs: docs/skills.md.

const FIELD = { background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text)' };
const BTN = 'text-sm px-3 py-1.5 rounded-md border hover:opacity-70 transition-opacity duration-200 disabled:opacity-40';
const MINE = 'Your skills';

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
  const [folder, setFolder] = useState(null);
  const [search, setSearch] = useState('');
  const [current, setCurrent] = useState(null);
  const [content, setContent] = useState('');
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const dirty = content !== saved;

  const load = useCallback(() => api.get('/api/skills').then((r) => json(r, 'Could not load skills.'))
    .then((d) => setSkills(d.skills.map(describe))).catch((e) => { setSkills([]); addToast(e.message, 'error'); }), [addToast]);

  useEffect(() => { if (user?.isAdmin) { load(); storedFolder().then(setFolder); } }, [user?.isAdmin, load]);

  const pending = useMemo(() => (skills || []).filter((s) => s.pending), [skills]);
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

  // The .claude folder with write access, asking for it when needed (call from a click)
  const getFolder = async (choose = false) => {
    let dir = choose ? null : folder;
    if (!dir) { dir = await pickFolder(); setFolder(dir); }
    if (!(await allowWrite(dir))) throw new Error('The browser was not allowed to use the .claude folder.');
    return dir;
  };

  // Every step says where it stopped, so a browser refusal is never silent
  const importFromPc = async (choose = false) => {
    let step = 'opening the folder';
    try {
      const dir = await getFolder(choose);
      step = 'reading the skill files';
      startProcessing('Reading skills from your PC…', 'Every SKILL.md in .claude/skills and .claude/plugins/cache.');
      const files = await readSkills(dir);
      if (!files.length) throw new Error(`No SKILL.md files found in "${dir.name}". Pick the .claude folder itself.`);
      step = `uploading ${files.length} skills to Vault`;
      const r = await json(await api.post('/api/skills/import', { files }), 'Import failed.');
      addToast(`Loaded ${r.imported} skill${r.imported === 1 ? '' : 's'} from your PC.${r.kept ? ` Kept ${r.kept} edited in Vault and not yet saved to the PC.` : ''}`, 'success');
      await load();
    } catch (e) {
      addToast(e.name === 'AbortError'
        ? 'No folder was opened. If the browser refused the folder, say what its message said.'
        : `Import stopped while ${step}: ${e.message}`, 'error', 15000);
    } finally { stopProcessing(); }
  };

  const saveAllToPc = async () => {
    try {
      const dir = await getFolder();
      startProcessing(`Saving ${pending.length} skill${pending.length === 1 ? '' : 's'} to your PC…`);
      const done = [];
      for (const s of pending) {
        const full = await json(await api.get(`/api/skills/${s.id}`), 'Could not read a skill.');
        await writeSkill(dir, s.path, full.content);
        done.push(s.id);
      }
      await api.post('/api/skills/saved-to-pc', { ids: done });
      addToast(`Saved ${done.length} skill${done.length === 1 ? '' : 's'} to your PC. Claude Code reads them in its next session.`, 'success');
      await load();
    } catch (e) {
      addToast(e.name === 'AbortError' ? 'No folder was opened, so nothing was saved to the PC.' : `Save to PC stopped: ${e.message}`, 'error', 15000);
    } finally { stopProcessing(); }
  };

  const open = async (s) => {
    if (dirty && !window.confirm('Discard your unsaved changes?')) return;
    try {
      const full = await json(await api.get(`/api/skills/${s.id}`), 'Could not open that skill.');
      setCurrent(s); setContent(full.content); setSaved(full.content);
    } catch (e) { addToast(e.message, 'error'); }
  };

  // Saves to Vault, then to the PC when this browser has the folder; otherwise it waits for "Save to PC"
  const save = async () => {
    setSaving(true);
    try {
      await json(await api.put(`/api/skills/${current.id}`, { content }), 'Save failed.');
      setSaved(content);
      let onPc = false;
      if (folder) {
        try {
          if (await allowWrite(folder)) {
            await writeSkill(folder, current.path, content);
            await api.post('/api/skills/saved-to-pc', { ids: [current.id] });
            onPc = true;
          }
        } catch { /* stays pending; Save to PC retries */ }
      }
      addToast(onPc ? 'Saved in Vault and on your PC.' : 'Saved in Vault. Use Save to PC on your computer to copy it there.', 'success');
      await load();
    } catch (e) { addToast(e.message, 'error'); } finally { setSaving(false); }
  };

  if (!user?.isAdmin) return <Navigate to="/" replace />;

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
          <p className="text-xs mt-0.5" style={{ color: 'var(--color-muted)' }}>
            Your Claude Code SKILL.md files, kept in Vault. Edit from anywhere; copy them to your PC from Chrome or Edge on that computer.
          </p>
        </div>
        {supported ? (
          <div className="flex flex-wrap items-center gap-2">
            <Tooltip text="Read every SKILL.md from your .claude folder into Vault. Skills you edited here and have not saved to the PC yet are kept.">
              <button type="button" onClick={() => importFromPc(false)} className={BTN} style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}>Import from PC</button>
            </Tooltip>
            <Tooltip text={pending.length ? 'Write every skill edited in Vault into your .claude folder.' : 'Nothing waiting: every skill matches your PC.'}>
              <button type="button" onClick={saveAllToPc} disabled={!pending.length} className={BTN} style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', borderColor: 'var(--color-primary)' }}>
                Save to PC{pending.length ? ` (${pending.length})` : ''}
              </button>
            </Tooltip>
            {folder && (
              <Tooltip text="Pick a different .claude folder (for example on another computer).">
                <button type="button" onClick={() => importFromPc(true)} className="text-xs hover:opacity-70 transition-opacity duration-200 underline" style={{ color: 'var(--color-muted)' }}>Change folder</button>
              </Tooltip>
            )}
          </div>
        ) : (
          <p className="text-xs max-w-xs" style={{ color: '#f59e0b' }}>This browser cannot open folders. Edit here, then open this page in Chrome or Edge on your PC to copy the changes there.</p>
        )}
      </div>

      {info.show && (
        <ToolInfoModal title="How Skills Works" onClose={info.close}>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>Vault keeps a copy of your Claude Code skills, so you can edit them on the live site from any device. Claude Code itself still reads the files on your PC, in the <strong>.claude</strong> folder.</p>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}><strong>Import from PC</strong> reads your own skills (<strong>.claude/skills</strong>) and installed plugins (<strong>.claude/plugins/cache</strong>) into Vault. The first time, the browser asks you to pick the .claude folder (C:\Users\you\.claude) and to allow editing.</p>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}><strong>Save</strong> stores your edit in Vault, and also writes it to the PC when this browser has the folder. Edits made elsewhere (a phone, another browser) wait until you press <strong>Save to PC</strong> on your computer; the number shows how many.</p>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>Edits to a <strong>plugin</strong> skill are replaced when that plugin updates. Claude Code reads a changed skill in its next session.</p>
        </ToolInfoModal>
      )}

      {!skills && <Skeleton lines={6} />}
      {skills && !skills.length && (
        <EmptyState icon="wand" title="No skills in Vault yet"
          body={supported ? 'Import them from your .claude folder to start.' : 'Open this page in Chrome or Edge on your PC and import them from your .claude folder.'}
          action={supported && <button type="button" onClick={() => importFromPc(false)} className={BTN} style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', borderColor: 'var(--color-primary)' }}>Import from PC</button>} />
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
                  <Tooltip key={s.id} text={s.pending ? `${s.path} (edited, not yet on your PC)` : s.path}>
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
              <EmptyState icon="file-text" title="Pick a skill" body="Choose a skill on the left to edit it. An amber dot means it was edited in Vault and is not on your PC yet." />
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
                      <button type="button" onClick={() => setContent(saved)} disabled={!dirty} className={BTN} style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}>Revert</button>
                    </Tooltip>
                    <Tooltip text={folder ? 'Save in Vault and write it to your PC (Ctrl+S).' : 'Save in Vault (Ctrl+S). Use Save to PC on your computer to copy it there.'}>
                      <button type="button" onClick={save} disabled={!dirty || saving} className={BTN} style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', borderColor: 'var(--color-primary)' }}>{saving ? 'Saving…' : 'Save'}</button>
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

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import api from '../utils/apiClient';
import useAuthStore from '../store/authStore';
import useToastStore from '../store/toastStore';
import { useIcon } from '../providers/IconProvider';
import Tooltip from '../components/Tooltip';
import EmptyState from '../components/EmptyState';
import Skeleton from '../components/Skeleton';
import ToolInfoModal, { useToolInfoModal } from '../components/ToolInfoModal';

// Skills (admin): list and edit the SKILL.md files in ~/.claude on the machine Vault runs on. Works only when Vault runs locally
// (npm run dev); on Railway the server says available: false. Server: routes/skills.js. Docs: docs/skills.md.

const FIELD = { background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text)' };

export default function SkillsPage() {
  const user = useAuthStore((s) => s.user);
  const addToast = useToastStore((s) => s.addToast);
  const getIcon = useIcon();
  const info = useToolInfoModal('vault_skills_info_seen');
  const [data, setData] = useState(null);
  const [search, setSearch] = useState('');
  const [current, setCurrent] = useState(null);
  const [content, setContent] = useState('');
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const dirty = content !== saved;

  useEffect(() => {
    if (!user?.isAdmin) return;
    api.get('/api/skills').then((r) => r.json()).then(setData).catch(() => setData({ available: false, skills: [] }));
  }, [user?.isAdmin]);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const map = new Map();
    for (const s of data?.skills || []) {
      if (q && !s.path.toLowerCase().includes(q)) continue;
      if (!map.has(s.source)) map.set(s.source, []);
      map.get(s.source).push(s);
    }
    for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return [...map.entries()].sort(([a], [b]) => (a === 'Your skills' ? -1 : b === 'Your skills' ? 1 : a.localeCompare(b)));
  }, [data, search]);

  const open = useCallback(async (s) => {
    if (dirty && !window.confirm('Discard your unsaved changes?')) return;
    const res = await api.get(`/api/skills/file?path=${encodeURIComponent(s.path)}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return addToast(body.error || 'Could not open that file.', 'error');
    setCurrent(s); setContent(body.content); setSaved(body.content);
  }, [dirty, addToast]);

  const save = async () => {
    setSaving(true);
    try {
      const res = await api.put('/api/skills/file', { path: current.path, content });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Save failed.');
      setSaved(content);
      addToast('Saved. Claude Code picks it up in its next session.', 'success');
    } catch (e) { addToast(e.message, 'error'); } finally { setSaving(false); }
  };

  if (!user?.isAdmin) return <Navigate to="/" replace />;

  return (
    <div className="p-4 sm:p-6 max-w-[1700px] mx-auto">
      <div className="mb-4">
        <h1 className="text-xl font-semibold flex items-center gap-1.5" style={{ color: 'var(--color-text)' }}>
          Skills
          <Tooltip text="What this page edits and when edits are lost.">
            <button type="button" onClick={info.open} aria-label="How Skills works" className="hover:opacity-70 transition-opacity duration-200" style={{ color: 'var(--color-muted)', lineHeight: 1, background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}>
              {getIcon('info', { size: 14 })}
            </button>
          </Tooltip>
        </h1>
        <p className="text-xs mt-0.5" style={{ color: 'var(--color-muted)' }}>Edit the SKILL.md files Claude Code uses on this computer{data?.root ? ` (${data.root})` : ''}.</p>
      </div>

      {info.show && (
        <ToolInfoModal title="How Skills Works" onClose={info.close}>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>This page reads and saves the SKILL.md files in your Claude Code folder: your own skills (<strong>.claude/skills</strong>) and the installed plugins (<strong>.claude/plugins/cache</strong>).</p>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>It only works when Vault runs on your own computer (npm run dev). The live site on Railway cannot see your files.</p>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>Edits to a <strong>plugin</strong> skill are replaced when that plugin updates. Edits to your own skills stay. Claude Code reads a changed skill in its next session.</p>
        </ToolInfoModal>
      )}

      {!data && <Skeleton lines={6} />}
      {data && !data.available && (
        <EmptyState icon="wand" title="Run Vault locally to edit skills" body="Your SKILL.md files live on your computer, which the live site cannot reach. Start Vault with npm run dev and open this page there." />
      )}
      {data?.available && (
        <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-4">
          <div className="rounded-lg border p-2 lg:max-h-[calc(100dvh-180px)] overflow-y-auto" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
            <Tooltip text="Filter by skill name, plugin or path.">
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${data.skills.length} skills`} aria-label="Search skills" className="w-full text-sm px-2 py-1.5 rounded-md border mb-2" style={FIELD} />
            </Tooltip>
            {!groups.length && <p className="text-sm p-2" style={{ color: 'var(--color-muted)' }}>No skills match.</p>}
            {groups.map(([source, list]) => (
              <div key={source} className="mb-3">
                <div className="text-[11px] uppercase tracking-wide px-2 mb-1 flex items-center gap-1" style={{ color: 'var(--color-muted)' }}>
                  {source}
                  {list[0].plugin && <Tooltip text="Plugin skill: edits are replaced when the plugin updates."><span style={{ color: '#f59e0b' }}>{getIcon('info', { size: 11 })}</span></Tooltip>}
                </div>
                {list.map((s) => (
                  <Tooltip key={s.path} text={s.path}>
                    <button type="button" onClick={() => open(s)} className="w-full text-left text-sm px-2 py-1 rounded hover:opacity-70 transition-opacity duration-200 truncate"
                      style={{ color: 'var(--color-text)', background: current?.path === s.path ? 'var(--color-bg)' : 'transparent', fontWeight: current?.path === s.path ? 600 : 400 }}>
                      {s.name}
                    </button>
                  </Tooltip>
                ))}
              </div>
            ))}
          </div>

          <div className="rounded-lg border p-3 flex flex-col min-h-[60vh]" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
            {!current ? (
              <EmptyState icon="file-text" title="Pick a skill" body="Choose a SKILL.md on the left to edit it." />
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate" style={{ color: 'var(--color-text)' }}>{current.name}{dirty ? ' •' : ''}</div>
                    <div className="text-xs truncate" style={{ color: 'var(--color-muted)' }}>{current.path}</div>
                    {current.plugin && <div className="text-xs" style={{ color: '#f59e0b' }}>Plugin skill: your edits are replaced when this plugin updates.</div>}
                  </div>
                  <div className="flex gap-2">
                    <Tooltip text="Undo every change since the last save.">
                      <button type="button" onClick={() => setContent(saved)} disabled={!dirty} className="text-sm px-3 py-1.5 rounded-md border hover:opacity-70 transition-opacity duration-200 disabled:opacity-40" style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}>Revert</button>
                    </Tooltip>
                    <Tooltip text="Write this file back to disk.">
                      <button type="button" onClick={save} disabled={!dirty || saving} className="text-sm px-3 py-1.5 rounded-md hover:opacity-70 transition-opacity duration-200 disabled:opacity-40" style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)' }}>{saving ? 'Saving…' : 'Save'}</button>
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

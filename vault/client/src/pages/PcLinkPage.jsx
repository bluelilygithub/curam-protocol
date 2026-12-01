import React, { useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import api from '../utils/apiClient';
import useAuthStore from '../store/authStore';
import useToastStore from '../store/toastStore';
import { useIcon } from '../providers/IconProvider';
import Tooltip from '../components/Tooltip';
import Skeleton from '../components/Skeleton';
import ToolInfoModal, { useToolInfoModal } from '../components/ToolInfoModal';

// PC Link (admin): set up and watch the one connection between Vault and the owner's PC that every app uses (Skills first).
// Server: routes/pcLink.js + services/pcLink. PC program: server/assets/pc-link/vault-pc-link.js. Docs: docs/pc-link.md.

const BTN = 'text-sm px-3 py-1.5 rounded-md border hover:opacity-70 transition-opacity duration-200 disabled:opacity-40';
const CARD = { borderColor: 'var(--color-border)', background: 'var(--color-surface)' };
const PRIMARY = { background: 'var(--color-primary)', color: 'var(--color-on-primary, #fff)', borderColor: 'var(--color-primary)' };
const PLAIN = { borderColor: 'var(--color-border)', color: 'var(--color-text)' };
const STATUS_COLOR = { done: '#16a34a', failed: '#ef4444', expired: '#f59e0b', queued: 'var(--color-muted)', running: 'var(--color-primary)' };
// Tool groups the current PC program offers; keep in step with TOOLS in vault-pc-link.js
const GROUPS = [{ id: 'skills', label: 'Skills', about: 'Read and save SKILL.md files under .claude/skills and .claude/plugins/cache.' }];
const when = (v) => (v ? new Date(v).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '');

function CommandBox({ text, tip }) {
  const addToast = useToastStore((s) => s.addToast);
  const copy = () => navigator.clipboard.writeText(text).then(() => addToast('Copied.', 'success')).catch(() => addToast('Could not copy; select it and copy by hand.', 'error'));
  return (
    <div className="flex items-start gap-2">
      <pre className="flex-1 text-xs font-mono p-2 rounded-md border whitespace-pre-wrap break-all" style={{ ...PLAIN, background: 'var(--color-bg)' }}>{text}</pre>
      <Tooltip text={tip || 'Copy this command.'}><button type="button" onClick={copy} className={BTN} style={PLAIN}>Copy</button></Tooltip>
    </div>
  );
}

export default function PcLinkPage() {
  const user = useAuthStore((s) => s.user);
  const addToast = useToastStore((s) => s.addToast);
  const getIcon = useIcon();
  const info = useToolInfoModal('vault_pc_link_info_seen');
  const [status, setStatus] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [key, setKey] = useState(null);
  const [allow, setAllow] = useState(['skills']);
  const [busy, setBusy] = useState('');
  const [confirmOff, setConfirmOff] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, j] = await Promise.all([api.get('/api/pc-link/status').then((r) => r.json()), api.get('/api/pc-link/jobs').then((r) => r.json())]);
      setStatus(s); setJobs(j.jobs || []);
    } catch { addToast('Could not load PC Link.', 'error'); }
  }, [addToast]);
  useEffect(() => { if (!user?.isAdmin) return undefined; load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, [user?.isAdmin, load]);

  const download = () => api.download('/api/pc-link/program', 'vault-pc-link.js').catch(() => addToast('Download failed.', 'error'));
  const makeKey = async () => {
    setBusy('key');
    try { const d = await (await api.post('/api/pc-link/key', {})).json(); setKey(d.token); await load(); } catch { addToast('Could not make a key.', 'error'); } finally { setBusy(''); }
  };
  const test = async () => {
    setBusy('test');
    try {
      const res = await api.post('/api/pc-link/test', {});
      const d = await res.json();
      if (!res.ok) throw new Error(d.error);
      addToast(`Your PC answered in ${d.ms} ms (${d.result?.hostname || 'PC'}, version ${d.result?.version}).`, 'success');
    } catch (e) { addToast(e.message || 'Test failed.', 'error', 12000); } finally { setBusy(''); load(); }
  };
  const disconnect = async () => {
    setConfirmOff(false);
    await api.delete('/api/pc-link/device');
    setKey(null); addToast('PC disconnected. Its key no longer works.', 'success'); load();
  };

  if (!user?.isAdmin) return <Navigate to="/" replace />;
  const d = status?.device;
  const outdated = d?.agentVersion && status.latestVersion && d.agentVersion !== status.latestVersion;
  const server = window.location.origin;
  const allowArg = allow.length ? ` --allow ${allow.join(',')}` : '';
  const setupCmd = `node "%USERPROFILE%\\Downloads\\vault-pc-link.js" setup --server ${server} --key ${key || '<key>'}${allowArg}`;
  const installed = '"%USERPROFILE%\\.vault-pc-link\\vault-pc-link.js"';

  return (
    <div className="p-4 sm:p-6 max-w-[1700px] mx-auto">
      <div className="mb-4">
        <h1 className="text-xl font-semibold flex items-center gap-1.5" style={{ color: 'var(--color-text)' }}>
          PC Link
          <Tooltip text="What PC Link is, what it can do on your PC, and how to stop it.">
            <button type="button" onClick={info.open} aria-label="How PC Link works" className="hover:opacity-70 transition-opacity duration-200" style={{ color: 'var(--color-muted)', lineHeight: 1, background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}>
              {getIcon('info', { size: 14 })}
            </button>
          </Tooltip>
        </h1>
        <p className="text-xs mt-0.5" style={{ color: 'var(--color-muted)' }}>The one connection between Vault and your PC. Apps such as Skills use it to read and save files on your computer.</p>
      </div>

      {info.show && (
        <ToolInfoModal title="How PC Link Works" onClose={info.close}>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>Vault runs on Railway and cannot see your computer. PC Link is a small program on your PC that keeps asking Vault "anything for me?". When an app needs something (for example, save a skill), Vault answers with that job, the program does it and sends the result back.</p>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>It only connects <strong>out</strong> to your Vault, so nothing on the internet can connect in. It can only do the named jobs written into it, and only the groups you allow (for example <strong>skills</strong>). It cannot run commands or open other files.</p>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>It starts by itself when you log in to Windows, with no window. Jobs sent while the PC is off wait and run when it is back. <strong>Disconnect</strong> below stops it working at once; <code>node {installed} uninstall</code> removes it from the PC.</p>
        </ToolInfoModal>
      )}

      {!status ? <Skeleton lines={6} /> : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="space-y-4">
            <section className="rounded-lg border p-4" style={CARD}>
              <h2 className="text-sm font-semibold mb-2" style={{ color: 'var(--color-text)' }}>Your PC</h2>
              {!d ? <p className="text-sm" style={{ color: 'var(--color-muted)' }}>Not set up yet. Follow the steps on this page.</p> : (
                <div className="text-sm space-y-1" style={{ color: 'var(--color-text)' }}>
                  <div className="flex items-center gap-2">
                    <span aria-hidden="true" className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: d.online ? '#16a34a' : d.lastSeenAt ? '#f59e0b' : '#ef4444' }} />
                    <strong>{d.online ? 'Connected' : d.lastSeenAt ? 'Offline' : 'Waiting for the program to connect'}</strong>
                    {d.hostname && <span style={{ color: 'var(--color-muted)' }}>{d.hostname}</span>}
                  </div>
                  {d.lastSeenAt && <div style={{ color: 'var(--color-muted)' }}>Last seen {when(d.lastSeenAt)}</div>}
                  <div style={{ color: 'var(--color-muted)' }}>Program version {d.agentVersion || 'unknown'}{outdated && <span style={{ color: '#f59e0b' }}> (version {status.latestVersion} is available)</span>}</div>
                  <div style={{ color: 'var(--color-muted)' }}>Allowed: {d.tools.length ? d.tools.join(', ') : 'nothing yet'}</div>
                  {status.waiting > 0 && <div style={{ color: '#f59e0b' }}>{status.waiting} job{status.waiting === 1 ? '' : 's'} waiting for the PC</div>}
                  <div className="flex flex-wrap gap-2 pt-2">
                    <Tooltip text="Send a test to your PC and time the answer.">
                      <button type="button" onClick={test} disabled={busy === 'test'} className={BTN} style={PRIMARY}>{busy === 'test' ? 'Testing…' : 'Test connection'}</button>
                    </Tooltip>
                    {!confirmOff ? (
                      <Tooltip text="Stop this PC's key working at once. You can set it up again with a new key.">
                        <button type="button" onClick={() => setConfirmOff(true)} className={BTN} style={PLAIN}>Disconnect</button>
                      </Tooltip>
                    ) : (
                      <span className="text-sm flex items-center gap-2" style={{ color: 'var(--color-text)' }}>Disconnect?
                        <button type="button" onClick={disconnect} className={BTN} style={{ borderColor: '#ef4444', color: '#ef4444' }}>Yes</button>
                        <button type="button" onClick={() => setConfirmOff(false)} className={BTN} style={PLAIN}>No</button>
                      </span>
                    )}
                  </div>
                </div>
              )}
              {outdated && (
                <div className="mt-3 text-sm space-y-1">
                  <p style={{ color: 'var(--color-text)' }}>To update, run this in <strong>Command Prompt</strong>:</p>
                  <CommandBox text={`node ${installed} update`} tip="Copy the update command." />
                </div>
              )}
            </section>

            <section className="rounded-lg border p-4 text-sm space-y-3" style={CARD}>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>{d ? 'Set up again or on a new PC' : 'Set up (about 2 minutes, once)'}</h2>
              <p style={{ color: 'var(--color-muted)' }}>Needs Node.js on the PC (you have it if you run Vault or Claude Code). No admin rights needed.</p>
              <ol className="list-decimal pl-5 space-y-3" style={{ color: 'var(--color-text)' }}>
                <li>
                  <Tooltip text="Download the PC Link program (one file) to your Downloads folder.">
                    <button type="button" onClick={download} className={BTN} style={PLAIN}>Download vault-pc-link.js</button>
                  </Tooltip>
                </li>
                <li>
                  <div className="mb-1">Choose what your PC may do:</div>
                  {GROUPS.map((g) => (
                    <label key={g.id} className="flex items-start gap-2">
                      <input type="checkbox" checked={allow.includes(g.id)} onChange={(e) => setAllow((a) => (e.target.checked ? [...a, g.id] : a.filter((x) => x !== g.id)))} className="mt-1" />
                      <span><strong>{g.label}</strong> <span style={{ color: 'var(--color-muted)' }}>{g.about}</span></span>
                    </label>
                  ))}
                </li>
                <li>
                  <Tooltip text={d ? 'A new key replaces the old one: the PC stops working until you run setup with the new key.' : 'Make the key this PC will use. It is shown once.'}>
                    <button type="button" onClick={makeKey} disabled={busy === 'key'} className={BTN} style={PRIMARY}>{d ? 'Make a new key' : 'Make the key'}</button>
                  </Tooltip>
                  {key && <p className="text-xs mt-1" style={{ color: '#f59e0b' }}>The key is in the command below and is shown only once. Run the command now.</p>}
                </li>
                <li>
                  Open <strong>Command Prompt</strong> (Start, type cmd, Enter), paste this and press Enter:
                  <div className="mt-1"><CommandBox text={setupCmd} tip="Copy the setup command (it includes your key)." /></div>
                  <p className="text-xs mt-1" style={{ color: 'var(--color-muted)' }}>It checks the key, installs itself in %USERPROFILE%\.vault-pc-link, starts now and at every login. Within a few seconds this page shows Connected.</p>
                </li>
              </ol>
              <details style={{ color: 'var(--color-text)' }}>
                <summary className="cursor-pointer hover:opacity-70 transition-opacity duration-200">Other commands and if something goes wrong</summary>
                <div className="mt-2 space-y-2 text-xs">
                  <p>Check it: <code>node {installed} status</code> (shows whether it is running, connected and the last log lines).</p>
                  <p>Change what it may do: <code>node {installed} allow skills</code></p>
                  <p>Remove it: <code>node {installed} uninstall</code></p>
                  <p>"Vault rejected this PC Link key": a newer key was made. Make a new key here and run setup again.</p>
                  <p>"node is not recognized": install Node.js LTS from nodejs.org, open a new Command Prompt and try again.</p>
                  <p>Offline after a restart: run status; if "Running: no", run setup again.</p>
                </div>
              </details>
            </section>
          </div>

          <section className="rounded-lg border p-4" style={CARD}>
            <h2 className="text-sm font-semibold mb-2" style={{ color: 'var(--color-text)' }}>Recent jobs</h2>
            {!jobs.length ? <p className="text-sm" style={{ color: 'var(--color-muted)' }}>Nothing sent to the PC yet.</p> : (
              <ul className="text-sm divide-y" style={{ borderColor: 'var(--color-border)' }}>
                {jobs.map((j) => (
                  <li key={j.id} className="py-1.5 flex flex-wrap items-baseline gap-x-3" style={{ borderColor: 'var(--color-border)' }}>
                    <span className="font-mono text-xs" style={{ color: 'var(--color-muted)' }}>{when(j.createdAt)}</span>
                    <span style={{ color: STATUS_COLOR[j.status] }}>{j.status}</span>
                    <span style={{ color: 'var(--color-text)' }}>{j.summary || j.tool}</span>
                    {j.source && <span className="text-xs" style={{ color: 'var(--color-muted)' }}>{j.source}</span>}
                    {j.error && <span className="text-xs w-full" style={{ color: '#ef4444' }}>{j.error}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

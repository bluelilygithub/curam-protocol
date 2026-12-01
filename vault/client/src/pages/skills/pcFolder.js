// The PC copy of the skills: the .claude folder, opened with the browser's File System Access API (Chrome and Edge on a computer).
// The folder handle is kept in IndexedDB so the owner picks it once; the browser may ask again to allow editing. See docs/skills.md.

const DB = 'vault-skills';
const STORE = 'handles';
const KEY = 'claude';
const SKIP = new Set(['node_modules', '.git', '.venv', '__pycache__']);
const ROOTS = [['skills'], ['plugins', 'cache']];

export const supported = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
    };
  });
}

export async function storedFolder() {
  if (!supported) return null;
  // gives up after 3 s so a stuck IndexedDB never leaves the page waiting
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 3000));
  try { return (await Promise.race([idb('readonly', (s) => s.get(KEY)), timeout])) || null; } catch { return null; }
}

export async function pickFolder() {
  const dir = await window.showDirectoryPicker({ id: 'claude', mode: 'readwrite' });
  let ok = false;
  for await (const [name, entry] of dir.entries()) if (entry.kind === 'directory' && (name === 'skills' || name === 'plugins')) ok = true;
  if (!ok) throw new Error('That folder has no skills or plugins folder inside. Pick your .claude folder (C:\\Users\\<you>\\.claude).');
  idb('readwrite', (s) => s.put(dir, KEY)).catch(() => { /* not remembered; asked again next time */ }); // never blocks the import
  return dir;
}

// true when the page may write to the folder; asks the browser when needed (must run from a click)
export async function allowWrite(dir) {
  const opts = { mode: 'readwrite' };
  if ((await dir.queryPermission(opts)) === 'granted') return true;
  return (await dir.requestPermission(opts)) === 'granted';
}

async function walk(dir, prefix, out, depth) {
  if (depth > 8) return;
  for await (const [name, entry] of dir.entries()) {
    if (entry.kind === 'directory') { if (!SKIP.has(name)) await walk(entry, `${prefix}/${name}`, out, depth + 1); }
    else if (/^skill\.md$/i.test(name)) out.push({ path: `${prefix}/${name}`, content: await (await entry.getFile()).text() });
  }
}

// Every SKILL.md under .claude/skills and .claude/plugins/cache, as { path (relative to .claude, with /), content }
export async function readSkills(dir) {
  const out = [];
  for (const root of ROOTS) {
    let d = dir;
    try { for (const p of root) d = await d.getDirectoryHandle(p); } catch { continue; }
    await walk(d, root.join('/'), out, 0);
  }
  return out;
}

// Write one skill, creating its folders when this PC does not have it yet
export async function writeSkill(dir, path, content) {
  const parts = path.split('/');
  const name = parts.pop();
  let d = dir;
  for (const p of parts) d = await d.getDirectoryHandle(p, { create: true });
  const w = await (await d.getFileHandle(name, { create: true })).createWritable();
  await w.write(content);
  await w.close();
}

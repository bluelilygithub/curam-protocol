#!/usr/bin/env node
'use strict';

// Vault PC Link: the program on your own PC that lets Vault apps do a few named things on it (for example read and save your Claude Code
// skills). It only ever connects OUT to your Vault; nothing on the internet can connect in. It runs only the tools listed in TOOLS below,
// and only the groups you allowed with --allow. Needs Node.js 18 or newer and nothing else. Full guide: docs/pc-link.md in Vault.
//
//   node vault-pc-link.js setup --server https://your-vault --key <key> --allow skills   install, start now and at every login
//   node vault-pc-link.js status                                                         is it installed, running and connected?
//   node vault-pc-link.js allow skills,other                                             change which tool groups may run
//   node vault-pc-link.js update                                                         get the newest program from your Vault
//   node vault-pc-link.js uninstall                                                      stop it and remove it
//   node vault-pc-link.js run                                                            run in this window (what login starts)

const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const AGENT_VERSION = '1.2.0';
const HOME_DIR = process.env.VAULT_PC_LINK_DIR || path.join(os.homedir(), '.vault-pc-link');
const CONFIG_FILE = path.join(HOME_DIR, 'config.json');
const LOG_FILE = path.join(HOME_DIR, 'pc-link.log');
const LOCK_FILE = path.join(HOME_DIR, 'running.pid');
const INSTALLED = path.join(HOME_DIR, 'vault-pc-link.js');
// Started at login from the user's own Startup folder: no admin rights needed (a logon scheduled task needs them)
const STARTUP_FILE = process.env.VAULT_PC_LINK_STARTUP
  || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Vault PC Link.vbs');
const HELLO_EVERY_MS = 5 * 60 * 1000;
const MAX_RESULT_BYTES = 20 * 1024 * 1024;

// ── tools ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// One entry per thing Vault may ask for. name = '<group>.<action>'. Each run() checks its own arguments and touches only its own folder.
// To add one for a new app: add it here, bump AGENT_VERSION, and follow "Adding a PC tool" in docs/pc-link.md.

const CLAUDE_DIR = process.env.VAULT_PC_LINK_CLAUDE_DIR || path.join(os.homedir(), '.claude');
const SKILL_ROOTS = [['skills'], ['plugins', 'cache']];
const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', '__pycache__']);
const IS_SKILL = /^skill\.md$/i;
const IS_MD = /\.md$/i;
const MAX_FILE = 2 * 1024 * 1024;

// A .md file under skills/** or plugins/cache/**, relative to .claude, with / separators and no . or .. parts (same rule as Vault)
function validSkillPath(p) {
  if (typeof p !== 'string' || p.length > 500) return false;
  const parts = p.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..' || /[\\:*?"<>|]/.test(s))) return false;
  if (!IS_MD.test(parts[parts.length - 1])) return false;
  return (parts[0] === 'skills' && parts.length >= 3) || (parts[0] === 'plugins' && parts[1] === 'cache' && parts.length >= 4);
}

function skillFile(p) {
  if (!validSkillPath(p)) throw new Error(`Refused: "${p}" is not a .md file in a skill under .claude/skills or .claude/plugins/cache.`);
  const full = path.resolve(CLAUDE_DIR, ...p.split('/'));
  if (!full.startsWith(path.resolve(CLAUDE_DIR) + path.sep)) throw new Error('Refused: outside the .claude folder.');
  return full;
}

const hasSkillFile = (dir) => { try { return fs.readdirSync(dir).some((n) => IS_SKILL.test(n)); } catch { return false; } };

// The folder of the skill a file belongs to: the nearest folder above it, inside its root, that holds a SKILL.md (null if none)
function skillDirOf(full) {
  const root = SKILL_ROOTS.map((r) => path.resolve(CLAUDE_DIR, ...r)).find((r) => full.startsWith(r + path.sep));
  if (!root) return null;
  for (let d = path.dirname(full); d.startsWith(root + path.sep); d = path.dirname(d)) if (hasSkillFile(d)) return d;
  return null;
}

// Every .md file inside a skill folder (a folder holding a SKILL.md, and everything below it), as { path, content }
async function walkSkills(dir, rel, out, depth, inSkill = false) {
  if (depth > 8) return;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  const here = inSkill || entries.some((e) => e.isFile() && IS_SKILL.test(e.name));
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) await walkSkills(full, `${rel}/${e.name}`, out, depth + 1, here); }
    else if (here && e.isFile() && IS_MD.test(e.name)) {
      try { if ((await fsp.stat(full)).size <= MAX_FILE) out.push({ path: `${rel}/${e.name}`, content: await fsp.readFile(full, 'utf8') }); } catch { /* gone or locked */ }
    }
  }
}

// Copy a skill folder, files and subfolders, never following links; stops at 3,000 files or 100 MB
async function copyTree(src, dest, count = { files: 0, bytes: 0 }) {
  await fsp.mkdir(dest, { recursive: true });
  for (const e of await fsp.readdir(src, { withFileTypes: true })) {
    if (e.isSymbolicLink() || e.name === '.git') continue;
    const a = path.join(src, e.name);
    const b = path.join(dest, e.name);
    if (e.isDirectory()) await copyTree(a, b, count);
    else if (e.isFile()) {
      count.files += 1;
      count.bytes += (await fsp.stat(a)).size;
      if (count.files > 3000 || count.bytes > 100 * 1024 * 1024) throw new Error('Refused: that skill folder is over 3,000 files or 100 MB.');
      await fsp.copyFile(a, b);
    }
  }
  return count;
}

let kickWatchers = () => {}; // set by startWatchers, so a tool can ask for its changes to be sent at once

const TOOLS = {
  'pc.ping': {
    group: 'pc', // always allowed: lets Vault test the connection; reads nothing
    about: 'Answer a connection test.',
    run: async () => ({ pong: true, hostname: os.hostname(), version: AGENT_VERSION, at: new Date().toISOString() }),
  },
  'skills.list': {
    group: 'skills',
    about: 'Read every .md file in every skill folder under .claude/skills and .claude/plugins/cache.',
    run: async () => {
      const out = [];
      for (const root of SKILL_ROOTS) await walkSkills(path.join(CLAUDE_DIR, ...root), root.join('/'), out, 0);
      return { skills: out };
    },
  },
  'skills.write': {
    group: 'skills',
    about: 'Save one .md file of a skill under .claude (keeps the previous text in .vault-pc-link/backups).',
    run: async ({ path: p, content } = {}) => {
      if (typeof content !== 'string' || content.length > MAX_FILE) throw new Error('Refused: no text, or over 2 MB.');
      const full = skillFile(p);
      if (!IS_SKILL.test(path.basename(full)) && !skillDirOf(full)) throw new Error(`Refused: "${p}" is not inside a skill folder on this PC.`);
      let old = null;
      try { old = await fsp.readFile(full, 'utf8'); } catch { /* new on this PC */ }
      if (old === content) return { path: p, unchanged: true };
      if (old !== null) {
        const backup = path.join(HOME_DIR, 'backups', ...p.split('/')) + `.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`;
        await fsp.mkdir(path.dirname(backup), { recursive: true });
        await fsp.writeFile(backup, old, 'utf8');
      }
      await fsp.mkdir(path.dirname(full), { recursive: true });
      const tmp = `${full}.vault-pc-link.tmp`;
      await fsp.writeFile(tmp, content, 'utf8');
      await fsp.rename(tmp, full);
      rememberSkill(p, content); // Vault already has this text, so the watcher must not send it back
      return { path: p, bytes: Buffer.byteLength(content), backedUp: old !== null };
    },
  },
  'skills.copy': {
    group: 'skills',
    about: 'Copy a whole skill folder (scripts and all) to .claude/skills/<new name> as your own skill, with the new name in its SKILL.md.',
    run: async ({ from, name } = {}) => {
      if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(String(name || ''))) throw new Error('Refused: the new name must be 2 to 60 lowercase letters, digits or hyphens.');
      const srcFile = skillFile(`${from}/SKILL.md`);
      const src = path.dirname(srcFile);
      if (!hasSkillFile(src)) throw new Error(`Refused: there is no SKILL.md in "${from}" on this PC.`);
      const dest = path.join(CLAUDE_DIR, 'skills', name);
      if (fs.existsSync(dest)) throw new Error(`Refused: you already have a skill folder called "${name}".`);
      let count;
      try { count = await copyTree(src, dest); } catch (err) { await fsp.rm(dest, { recursive: true, force: true }); throw err; }
      const skillMd = fs.readdirSync(dest).find((n) => IS_SKILL.test(n));
      const text = await fsp.readFile(path.join(dest, skillMd), 'utf8');
      // a second skill with the same name would clash in Claude Code, so the copy gets its new name
      await fsp.writeFile(path.join(dest, skillMd), text.replace(/^(\uFEFF?---\r?\n[\s\S]*?^name:[ \t]*).*$/m, `$1${name}`), 'utf8');
      kickWatchers();
      return { path: `skills/${name}/${skillMd}`, files: count.files };
    },
  },
};

// ── watchers: changes the PC reports by itself ────────────────────────────────────────────────────────────────────────────
// One entry per group. changes() compares the folder with what Vault was last told (a hash per file in state-<group>.json) and returns
// [{ path, content }] (content null = deleted); commit(batch) records that Vault has taken them. Started only for allowed groups.
// The first run has no state, so it sends everything once: that is the automatic first import.

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const statePath = (group) => path.join(HOME_DIR, `state-${group}.json`);
const states = {};
function loadState(group) {
  if (!states[group]) { try { states[group] = JSON.parse(fs.readFileSync(statePath(group), 'utf8')); } catch { states[group] = {}; } }
  return states[group];
}
function saveState(group) {
  fs.mkdirSync(HOME_DIR, { recursive: true });
  fs.writeFileSync(statePath(group), JSON.stringify(states[group] || {}));
}
function rememberSkill(p, content) {
  if (!fs.existsSync(statePath('skills')) && !states.skills) return; // the watcher has not run yet; its first pass sends it
  loadState('skills')[p] = sha(content);
  saveState('skills');
}

const WATCHERS = {
  skills: {
    event: 'skills.changed',
    roots: () => SKILL_ROOTS.map((r) => ({ rel: r.join('/'), dir: path.join(CLAUDE_DIR, ...r) })),
    async changes() {
      const state = loadState('skills');
      const out = [];
      const seen = new Set();
      const readRoots = [];
      for (const { rel, dir } of this.roots()) {
        if (!fs.existsSync(dir)) continue; // a missing folder is not "every skill deleted"
        readRoots.push(`${rel}/`);
        const files = [];
        await walkSkills(dir, rel, files, 0);
        for (const f of files) {
          seen.add(f.path);
          if (state[f.path] !== sha(f.content)) out.push({ path: f.path, content: f.content });
        }
      }
      for (const p of Object.keys(state)) {
        if (!seen.has(p) && readRoots.some((r) => p.startsWith(r))) out.push({ path: p, content: null });
      }
      return out;
    },
    commit(batch) {
      const state = loadState('skills');
      for (const c of batch) { if (c.content === null) delete state[c.path]; else state[c.path] = sha(c.content); }
      saveState('skills');
    },
  },
};

// Send every watcher's changes in batches (25 files or ~5 MB). A batch Vault did not take is sent again on the next pass.
async function syncWatchers(cfg) {
  for (const [group, w] of Object.entries(WATCHERS)) {
    if (!(cfg.allow || []).includes(group)) continue;
    const changes = await w.changes();
    let i = 0;
    while (i < changes.length) {
      const batch = [];
      let bytes = 0;
      while (i < changes.length && batch.length < 25 && (batch.length === 0 || bytes < 5 * 1024 * 1024)) {
        bytes += Buffer.byteLength(changes[i].content || '');
        batch.push(changes[i++]);
      }
      const r = await call(cfg, 'POST', '/events', { type: w.event, data: { changes: batch } }, 120000);
      if (!r.ok) { log(`Vault did not take ${w.event}: ${r.error}`); break; }
      w.commit(batch);
      log(`sent ${batch.length} ${group} change(s) to Vault${r.summary ? `: ${r.summary}` : ''}`);
    }
  }
}

// Watch the folders (a change is sent ~2 s after the last write), check everything on start and every 10 minutes in case a change
// was missed (the program was off, or the folder watcher dropped an event).
function startWatchers(cfg) {
  const groups = Object.keys(WATCHERS).filter((g) => (cfg.allow || []).includes(g));
  if (!groups.length) return;
  let timer = null;
  let running = false;
  let again = false;
  const kick = (delay = 2000) => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (running) { again = true; return; }
      running = true;
      try { await syncWatchers(cfg); } catch (err) { log(`could not send changes: ${err.message}`); kick(60000); }
      finally { running = false; if (again) { again = false; kick(); } }
    }, delay);
  };
  for (const g of groups) {
    for (const { dir } of WATCHERS[g].roots()) {
      try { fs.watch(dir, { recursive: true }, () => kick()); } catch { /* not there yet; the 10-minute check covers it */ }
    }
  }
  kickWatchers = () => kick(500);
  setInterval(() => kick(0), 10 * 60 * 1000);
  kick(0);
  log(`watching for changes: ${groups.join(', ')}`);
}

// ── config, log, helpers ───────────────────────────────────────────────────────────────────────────────────────────────────

function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return null; }
}
function writeConfig(cfg) {
  fs.mkdirSync(HOME_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
}
function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.join(' ')}\n`;
  try {
    fs.mkdirSync(HOME_DIR, { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1024 * 1024) fs.renameSync(LOG_FILE, `${LOG_FILE}.old`);
    fs.appendFileSync(LOG_FILE, line);
  } catch { /* logging must never stop the program */ }
  if (process.stdout.isTTY) process.stdout.write(line);
}
const allowedTools = (cfg) => Object.keys(TOOLS).filter((t) => TOOLS[t].group === 'pc' || (cfg.allow || []).includes(TOOLS[t].group));
const groups = () => [...new Set(Object.values(TOOLS).map((t) => t.group))].filter((g) => g !== 'pc');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else out._.push(argv[i]);
  }
  return out;
}

function parseAllow(v) {
  const list = String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
  const bad = list.filter((g) => !groups().includes(g));
  if (bad.length) throw new Error(`Unknown tool group(s): ${bad.join(', ')}. Known: ${groups().join(', ')}.`);
  return list;
}

async function call(cfg, method, route, body, timeoutMs = 30000) {
  const res = await fetch(`${cfg.server}/api/pc-link-agent${route}`, {
    method,
    headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json', 'User-Agent': `vault-pc-link/${AGENT_VERSION}` },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 401) { const e = new Error('Vault rejected this PC Link key. Make a new key on the PC Link page and run setup again.'); e.auth = true; throw e; }
  if (!res.ok) throw new Error(`Vault answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return route === '/program' ? res.text() : res.json();
}

const hello = (cfg) => call(cfg, 'POST', '/hello', { hostname: os.hostname(), version: AGENT_VERSION, tools: allowedTools(cfg) });

// ── the loop ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

function takeLock() {
  fs.mkdirSync(HOME_DIR, { recursive: true });
  try {
    const pid = Number(fs.readFileSync(LOCK_FILE, 'utf8'));
    if (pid && pid !== process.pid) { process.kill(pid, 0); return false; } // still running
  } catch { /* no lock, or that process is gone */ }
  fs.writeFileSync(LOCK_FILE, String(process.pid));
  const release = () => { try { if (Number(fs.readFileSync(LOCK_FILE, 'utf8')) === process.pid) fs.unlinkSync(LOCK_FILE); } catch { /* gone */ } };
  process.on('exit', release);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
  return true;
}

async function runJob(cfg, job) {
  const tool = TOOLS[job.tool];
  const started = Date.now();
  let payload;
  if (!tool || !allowedTools(cfg).includes(job.tool)) {
    payload = { ok: false, error: `This PC does not allow "${job.tool}".` };
  } else {
    try {
      const result = await tool.run(job.args || {});
      payload = Buffer.byteLength(JSON.stringify(result)) > MAX_RESULT_BYTES ? { ok: false, error: 'The answer is over 20 MB.' } : { ok: true, result };
    } catch (err) { payload = { ok: false, error: String(err.message || err).slice(0, 500) }; }
  }
  log(`job ${job.id} ${job.tool} ${payload.ok ? 'done' : `failed: ${payload.error}`} (${Date.now() - started} ms)`);
  await call(cfg, 'POST', `/jobs/${job.id}/result`, payload, 120000);
}

async function run() {
  const cfg = readConfig();
  if (!cfg) { console.error('Not set up. Run: node vault-pc-link.js setup --server <url> --key <key> --allow skills'); process.exit(1); }
  if (!takeLock()) { log('Another copy is already running; this one stops.'); return; }
  log(`PC Link ${AGENT_VERSION} started for ${cfg.server}; allowed: ${allowedTools(cfg).join(', ')}`);
  startWatchers(cfg);
  let backoff = 2000;
  let lastHello = 0;
  for (;;) {
    try {
      if (Date.now() - lastHello > HELLO_EVERY_MS) {
        const h = await hello(cfg);
        lastHello = Date.now();
        if (h.latestVersion && h.latestVersion !== AGENT_VERSION) log(`A newer PC Link (${h.latestVersion}) is available: node "${INSTALLED}" update`);
      }
      const { job } = await call(cfg, 'POST', '/next', {}, 40000);
      if (job) await runJob(cfg, job);
      backoff = 2000;
    } catch (err) {
      log(`connection problem: ${err.message}`);
      lastHello = 0;
      await sleep(err.auth ? 5 * 60 * 1000 : backoff);
      backoff = Math.min(backoff * 2, 60000);
    }
  }
}

// ── commands ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

const isWindows = process.platform === 'win32';
const startsAtLogin = () => fs.existsSync(STARTUP_FILE);

// Start the installed copy now, with no window, and leave it running after this command ends
function startNow() {
  const child = isWindows
    ? spawn('wscript.exe', [STARTUP_FILE], { detached: true, stdio: 'ignore', windowsHide: true })
    : spawn(process.execPath, [INSTALLED, 'run'], { detached: true, stdio: 'ignore' });
  child.unref();
}

function installStartup() {
  fs.copyFileSync(__filename, INSTALLED);
  if (!isWindows) { console.log(`Installed to ${INSTALLED}. To start it at login, add this to your system's startup items: node "${INSTALLED}" run`); stopRunning(); startNow(); return; }
  // wscript runs node with no window; the file in Startup runs at every login, as you
  const vbs = `' Vault PC Link: starts the PC Link program with no window. Remove with: node "${INSTALLED}" uninstall
CreateObject("WScript.Shell").Run """${process.execPath}"" ""${INSTALLED}"" run", 0, False
`;
  fs.mkdirSync(path.dirname(STARTUP_FILE), { recursive: true });
  fs.writeFileSync(STARTUP_FILE, vbs);
  stopRunning();
  startNow();
}

// Stop the running copy and wait (up to 5 s) until it has gone, so the next start does not see it and step aside
function stopRunning() {
  let pid;
  try { pid = Number(fs.readFileSync(LOCK_FILE, 'utf8')); } catch { return; }
  if (!pid || pid === process.pid) return;
  try { process.kill(pid); } catch { return; }
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; i < 50; i++) {
    try { process.kill(pid, 0); } catch { return; }
    Atomics.wait(wait, 0, 0, 100);
  }
}

async function setup(a) {
  const server = String(a.server || '').replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/.test(server)) throw new Error('--server must be your Vault address, e.g. https://curam-vault.up.railway.app');
  if (!/^[0-9a-f]{64}$/.test(String(a.key || ''))) throw new Error('--key must be the 64-character key from the PC Link page.');
  const cfg = { server, key: a.key, allow: a.allow ? parseAllow(a.allow) : (readConfig()?.allow || []) };
  console.log('Checking the key with Vault...');
  await hello(cfg);
  writeConfig(cfg);
  installStartup();
  console.log(`\nDone. PC Link is running and will start by itself every time you log in.\nAllowed: ${allowedTools(cfg).join(', ')}\nFiles and log: ${HOME_DIR}`);
}

async function status() {
  const cfg = readConfig();
  if (!cfg) return console.log('Not set up.');
  let running = false;
  try { const pid = Number(fs.readFileSync(LOCK_FILE, 'utf8')); process.kill(pid, 0); running = true; } catch { /* not running */ }
  console.log(`Version:   ${AGENT_VERSION}\nVault:     ${cfg.server}\nAllowed:   ${allowedTools(cfg).join(', ')}\nRunning:   ${running ? 'yes' : 'no'}`);
  console.log(`At login:  ${startsAtLogin() ? 'yes' : 'no'}`);
  try { const h = await hello(cfg); console.log(`Connected: yes${h.latestVersion !== AGENT_VERSION ? ` (newer version ${h.latestVersion} available: run update)` : ''}`); }
  catch (err) { console.log(`Connected: no (${err.message})`); }
  try { console.log(`\nLast log lines:\n${fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').slice(-8).join('\n')}`); } catch { /* no log yet */ }
}

async function allow(list) {
  const cfg = readConfig();
  if (!cfg) throw new Error('Not set up yet.');
  cfg.allow = parseAllow(list);
  writeConfig(cfg);
  await hello(cfg);
  stopRunning();
  if (startsAtLogin() || !isWindows) startNow();
  console.log(`Allowed now: ${allowedTools(cfg).join(', ')}`);
}

async function update() {
  const cfg = readConfig();
  if (!cfg) throw new Error('Not set up yet.');
  const code = await call(cfg, 'GET', '/program');
  const m = code.match(/const AGENT_VERSION = '([^']+)'/);
  if (!m || !code.includes('vault-pc-link')) throw new Error('What Vault sent does not look like PC Link; nothing changed.');
  if (m[1] === AGENT_VERSION && __filename === INSTALLED) return console.log(`Already up to date (${AGENT_VERSION}).`);
  fs.writeFileSync(INSTALLED, code);
  stopRunning();
  if (startsAtLogin() || !isWindows) startNow();
  console.log(`Updated to ${m[1]} and restarted.`);
}

function uninstall() {
  stopRunning();
  for (const f of [STARTUP_FILE, INSTALLED, CONFIG_FILE, LOCK_FILE]) { try { fs.unlinkSync(f); } catch { /* not there */ } }
  console.log(`PC Link stopped and removed. Its log and backups are still in ${HOME_DIR}; delete that folder if you do not want them.`);
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const cmd = a._[0];
  if (cmd === 'run') return run();
  if (cmd === 'setup') return setup(a);
  if (cmd === 'status') return status();
  if (cmd === 'allow') return allow(a._[1]);
  if (cmd === 'update') return update();
  if (cmd === 'uninstall') return uninstall();
  console.log(`Vault PC Link ${AGENT_VERSION}\nCommands: setup, status, allow <groups>, update, uninstall, run\nTool groups: ${groups().join(', ')}`);
}

if (require.main === module) {
  main().catch((err) => { console.error(`\nPC Link: ${err.message}`); process.exit(1); });
}

module.exports = { TOOLS, WATCHERS, validSkillPath, skillFile, allowedTools, parseAllow, AGENT_VERSION };

# PC Link

`/pc-link` · nav: **Admin → PC Link** (admin only) · tables `pc_link_devices`, `pc_link_jobs` · no feature flag (mounted behind `requireAdmin`)

**The one connection between Vault and the owner's own PC.** Vault runs on Railway and cannot see a PC. Any app that needs to read or change something on the owner's computer goes through PC Link: one program installed once on the PC, one key, one allow-list, one log. Do not build a per-app helper, a browser folder picker or a "run Vault locally" mode for this; the Code Map rule **PC Link** flags those (built 2026-12-02 after Skills tried both and they failed for the owner).

First app on it: **Skills** (`docs/skills.md`). **PC Health** still has its own PowerShell helper (`docs/pc-health.md`) and is due to move onto PC Link; Code Map shows it amber until then.

## How it works

```
 Vault app (server)                  Vault (Railway)                          Owner's PC
 pcLink.runOnPc / queueOnPc  ─►  pc_link_jobs (queued)  ◄── POST /api/pc-link-agent/next (long-poll, outbound HTTPS)
                                                         ──► { job: { id, tool, args } }
                                 pc_link_jobs (done)    ◄── POST /api/pc-link-agent/jobs/:id/result   ◄─ runs TOOLS[tool]
```

1. The **PC program** (`server/assets/pc-link/vault-pc-link.js`, one file, Node 18+, no packages) runs hidden in the background. It keeps a request open to Vault (`POST /next`, held up to 25 s, then asked again at once). It only ever connects **out**; nothing on the internet can connect to the PC.
2. An app calls the **service** (`server/services/pcLink/index.js`): `runOnPc` (wait for the answer) or `queueOnPc` (fire and forget; runs now or when the PC is next on). That inserts a `pc_link_jobs` row.
3. The waiting `/next` request sees the row within ~0.4 s, marks it `running` and hands it to the PC. The PC checks the tool is one it has **and** one the owner allowed, runs it and posts the result. `runOnPc` returns that result; `onResult` handlers run for queued jobs.

A job round trip is under a second when the PC is on (connection test: ~0.6 s locally).

**The other direction: the PC reports changes by itself (watchers, added 2026-12-02 in program 1.1.0).** For an allowed group with a watcher (Skills), the program watches its folders (`fs.watch`, recursive) and, about 2 s after the last change, sends what changed to `POST /api/pc-link-agent/events` as `{ type: '<group>.changed', data: { changes: [{ path, content | null }] } }` (null = deleted), in batches of 25 files or about 5 MB. It also checks everything when it starts and every 10 minutes, so changes made while it was off, or missed by the folder watcher, still arrive. It knows what Vault already has from a hash per file in `state-<group>.json`; a batch Vault did not take is sent again on the next pass. The very first pass has no state and sends everything: that is the automatic first import. A file written by a Vault job (e.g. `skills.write`) is recorded as already known, so it is not sent back. Vault refuses an event whose group the PC does not allow, and logs every accepted one as a `pc_link_jobs` row with `source = 'pc'` (shown in Recent jobs).

## Security model

- **Only named tools.** The PC program can do exactly what is written in its `TOOLS` table, nothing else: no shell, no arbitrary file access. Each tool checks its own arguments and touches only its own folder (Skills: `SKILL.md` files under `.claude/skills` and `.claude/plugins/cache`, resolved paths checked to stay inside `.claude`). A test fails if the program gains an exec-style call or a shell (`vault-pc-link.test.js`).
- **Allowed on the PC, not in Vault.** The owner chooses tool groups at setup (`--allow skills`) or later (`allow`). The PC refuses anything else even if Vault asks for it, so a compromised Vault still cannot widen what the PC does. `pc.ping` (connection test, reads nothing) is always allowed. The PC reports its allowed tools on every hello; Vault refuses to queue a tool the PC did not report (`PcLinkError` `not_allowed`), so apps get a clear message instead of a job that sits there.
- **Key.** 32 random bytes, shown once on the page, stored only as a SHA-256 hash (`pc_link_devices."tokenHash"`). One PC per person: a new key replaces the old one, and the old program is rejected at once (it logs "Vault rejected this PC Link key" and waits 5 minutes between tries). **Disconnect** deletes the device row and expires queued jobs.
- **Agent routes** (`/api/pc-link-agent/*`) are mounted **before** `requireAuth` (the program has no login) and accept only that key. They are `public` in `server/testing/routeManifest.json` for that reason, like `/api/pc-helper`.
- **Every job is logged** (`pc_link_jobs`: tool, summary, source app, status, error, times) and shown on the page. `args` and `result` (which can hold whole files) are emptied an hour after the job ends; rows are kept 30 days.
- **Backups on the PC.** A tool that overwrites a file keeps the old text first (Skills: `%USERPROFILE%\.vault-pc-link\backups\...`).

## On the PC

Everything lives in `%USERPROFILE%\.vault-pc-link\`: `vault-pc-link.js` (the installed copy), `config.json` (server, key, allowed groups), `pc-link.log` (rolls over at 1 MB), `running.pid`, `backups\`.

**Starts at login from the Startup folder**: `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Vault PC Link.vbs` runs node through `wscript` with no window. **Not a scheduled task:** Windows refuses an ON LOGON task to a normal user ("Access is denied", found while testing on 2026-12-02), and the Startup folder needs no admin rights. Only one copy runs (`running.pid`); `stopRunning` waits until the old copy has gone before a new one starts.

Commands (`node "%USERPROFILE%\.vault-pc-link\vault-pc-link.js" <command>`):

| Command | Does |
|---|---|
| `setup --server <url> --key <key> --allow skills` | Checks the key with Vault, installs, starts now and at every login |
| `status` | Version, server, allowed tools, running, starts at login, connected, last log lines |
| `allow skills,<other>` | Changes the allowed groups and restarts |
| `update` | Downloads the newest program from Vault (`GET /api/pc-link-agent/program`, with its key), checks it looks like PC Link, replaces the installed copy, restarts |
| `uninstall` | Stops it, removes the Startup entry, program and config (log and backups stay) |
| `run` | Runs in the current window (what the Startup entry starts) |

Updates are **not automatic** on purpose: new tools are code that runs on the PC, so the owner runs `update`. The page shows "version X is available" when the PC's version is older than the file Vault hands out (`AGENT_VERSION`).

Robustness: requests time out (40 s for `/next`); network errors back off 2 s → 60 s; sleep, Wi-Fi drops and Vault deploys just look like a short outage. A job the PC took but never answered (killed mid-job) is put back in the queue on the next hello, so **every tool must be safe to run twice**. One stuck for 10 minutes is marked failed.

## Using it from an app (server)

```js
const pcLink = require('../services/pcLink');

// wait for the answer (PC must be on). Throws pcLink.PcLinkError with .code and a plain .message, .status 400/409
const result = await pcLink.runOnPc(userId, 'skills.list', {}, { source: 'skills', summary: 'Read all skills', timeoutMs: 90000 });

// send without waiting: runs now, or when the PC is next on (default: within 30 days). Returns { id, online }
await pcLink.queueOnPc(userId, 'skills.write', { path, content, skillId }, { source: 'skills', summary: `Save ${path}` });

// react when a queued job has finished on the PC (job: { id, userId, tool, args, result, createdAt })
pcLink.onResult('skills.write', async (job) => { /* mark it saved */ });

// changes the PC reports by itself (its watcher). Return a short summary for the log; throw to have the PC send them again later
pcLink.onEvent('skills.changed', async (userId, data) => `${n} skills changed`);

await pcLink.getDevice(userId);   // { hostname, agentVersion, tools, lastSeenAt, online } or null
await pcLink.isOnline(userId);
```

Error codes: `not_set_up`, `not_allowed`, `bad_tool` (400 for the last two), `offline`, `timeout`, `failed` (409). Pass the message to the person; it says what to do. Route pattern: catch `PcLinkError` and answer `res.status(err.status).json({ error: err.message, code: err.code })` (see `server/routes/skills.js` `wrap`).

`runOnPc` refuses at once when the PC is offline (it never queues a job that could run much later by surprise) and expires its job if the PC does not pick it up in time. Use `queueOnPc` for changes that should still happen later (saves); use `runOnPc` for reads and anything the person is waiting on.

**On the page:** `client/src/components/PcLinkStatus.jsx` is the shared "PC connected / offline / not set up / needs permission" light (links to `/pc-link`), with `usePcLink(tools)` for disabling buttons:

```jsx
<PcLinkStatus tools={['skills.list', 'skills.write']} onChange={setPc} />   // pc: { setUp, online, allowed, missing, hostname, waiting }
```

## Adding a PC tool (for a new app)

1. **Add the tool** to `TOOLS` in `server/assets/pc-link/vault-pc-link.js`: name `<group>.<action>` (lower case, e.g. `notes.export`), `group` (the allow-list unit; a new group for a new app), `about` (one line), `run(args)` that **checks every argument**, touches only its own fixed folder (resolve the path and check it stays inside), never runs a command, keeps a backup before overwriting, returns plain JSON, and is **safe to run twice**.
2. **Bump `AGENT_VERSION`** in the same file. Vault reads it from the file to tell the owner an update is available.
3. **Add the group** to `GROUPS` in `client/src/pages/PcLinkPage.jsx` (label and one line on what it can do), so setup can tick it.
4. **Call it** from the app's server code with `runOnPc` / `queueOnPc`; validate what comes back before storing it (the PC is trusted to be the owner's, not to be bug-free).
5. **Tests**: add the tool's refusals and a happy path to `server/assets/pc-link/vault-pc-link.test.js` (it runs against a throwaway folder via `VAULT_PC_LINK_CLAUDE_DIR` / `VAULT_PC_LINK_DIR`; add a similar env override for your folder). `pcLink.test.js` checks every tool name passes Vault's check.
6. **If Vault should hear about changes on the PC by itself**, add a watcher for the group to `WATCHERS` in the program: `event` ('<group>.changed'), `roots()` (the folders to watch), `changes()` (what differs from `state-<group>.json`; never report "deleted" for a folder that is missing as a whole) and `commit(batch)`. Have the group's write tool record what it wrote (like `rememberSkill`) so Vault's own writes are not echoed back. In Vault, `pcLink.onEvent('<group>.changed', fn)`; validate every path and size, and decide what wins when Vault has an edit that has not reached the PC yet (Skills: Vault wins and the PC's text goes into the history).
7. **Tell the owner** (in the changelog entry and the reply) to run `update` and then `allow <group>` on the PC; until then Vault answers `not_allowed` with that instruction.
8. Document the tool in the app's doc and in the tables below.

| Tool | Group | What it does | Used by |
|---|---|---|---|
| `pc.ping` | pc (always) | Answers a connection test; reads nothing | PC Link page (Test connection) |
| `skills.list` | skills | Reads every `.md` file in every skill folder (a folder holding a `SKILL.md`, and everything below it) under `.claude/skills` and `.claude/plugins/cache`; files over 2 MB, `node_modules`, `.git` and links skipped; max depth 8. Scripts and other files are never read (program 1.2.0; 1.0/1.1 read `SKILL.md` only) | Skills: Import from PC |
| `skills.write` | skills | Saves one `.md` file of a skill there (atomic write, backup of the old text, creates folders); a file other than `SKILL.md` only inside a folder that already holds a `SKILL.md` on the PC | Skills: Save, Send to PC |
| `skills.copy` | skills | Copies a whole skill folder (scripts and all, never following links, `.git` skipped, at most 3,000 files / 100 MB) to `.claude/skills/<new name>`, refuses an existing folder, and writes the new name into the copy's `SKILL.md` frontmatter so the two do not clash in Claude Code (1.2.0) | Skills: Make my own copy |

| Watcher event | Group | What it sends | Used by |
|---|---|---|---|
| `skills.changed` | skills | Every skill `.md` file (1.2.0: every `.md` in a skill folder) created, changed or deleted under `.claude/skills` and `.claude/plugins/cache` (by Claude Code, a plugin update or by hand) | Skills: changes on the PC appear in Vault with history |

## Server pieces

| Piece | Where |
|---|---|
| Service (the API apps use) | `server/services/pcLink/index.js` |
| Routes | `server/routes/pcLink.js`: `router` at `/api/pc-link` (`requireAdmin`: status, jobs, key, `DELETE /device`, test, program download) and `agentRouter` at `/api/pc-link-agent` (key auth, before `requireAuth`: hello, next, `jobs/:id/result`, events, program) |
| PC program | `server/assets/pc-link/vault-pc-link.js` (served as a download; never run on the server) |
| Page | `client/src/pages/PcLinkPage.jsx`; shared light `client/src/components/PcLinkStatus.jsx` |
| Tables | `pc_link_devices` (one per user: key hash, hostname, version, allowed tools, last seen), `pc_link_jobs` (queue and log) in `server/db.js` |
| Tests | `node server/services/pcLink/pcLink.test.js`, `node server/assets/pc-link/vault-pc-link.test.js` |
| Code Map | rule `pcLink` in `server/services/codeMap/rules.js`; mount `pc-link-agent` owned by `pcLink` (`ownership.js`) |

**Disconnect** is a `router.delete` without the recycle bin on purpose: the device row is a credential, not content; restoring it would bring back a revoked key.

## Tested (2026-12-02)

- Unit: the PC program's path and allow-list locks, refusals, backup, listing (throwaway folder); Vault's refusals and that Vault and the PC agree on tool names and the Skills path rule.
- End to end on the local database with the real routes and the real program as a separate process: not set up → set up → online; ping; import; save while online (file written, backup kept, marked saved); PC off (save waits, import refused as offline); PC back (queued save written and marked saved); import does not overwrite a newer Vault edit; a path-escape job refused on the PC; a new key cuts the old program off. Found and fixed: Node's `req 'close'` fires after the body is read, not when the PC drops, so a killed program left a job stuck; now `res 'close'` and the socket are watched and the next hello puts lost jobs back.
- Windows install for real (temporary folders): bad key refused; setup installs, writes the Startup entry and starts a hidden copy that connects; status; `allow` restarts with exactly one copy; uninstall removes the entry and stops it.
- Watcher (program 1.1.0), same end-to-end run: a skill made on the PC appears in Vault by itself; an edit on the PC arrives with history; a Vault save is not echoed back; a Vault edit waiting while the PC changed the same file wins on both sides with the PC's text in history; a delete on the PC marks the skill removed and a Vault save puts it back. Unit: first pass sends everything, then only changes; a missing plugins folder does not delete every plugin skill.
- **Not yet tested:** a real Windows logout/login starting it from the Startup folder; the live Railway deploy (long-poll through Railway's proxy).

## Not built

More than one PC per person; jobs from Vault's AI chat (MCP); automatic program updates; PC Health on PC Link; a Windows service (runs only while the owner is logged in).

# Skills

`/skills` · nav: **Admin → Skills** (admin only) · table `skills` · no feature flag (mounted behind `requireAdmin`)

The owner's Claude Code `SKILL.md` files, kept in Vault so they can be edited on the live site from any device. Claude Code still reads the files on the PC (`%USERPROFILE%\.claude`), so the PC copy is read and written through **PC Link** (`docs/pc-link.md`), the one connection between Vault and the owner's PC.

History: the first version (e167efeb) read `~/.claude` on the server's own disk and only worked under `npm run dev`; the second (118ad5b0) used the browser's folder picker, which Chrome cancelled on the owner's PC. Both were replaced by PC Link on 2026-12-02.

## How it works

- **Import from PC** (`POST /api/skills/import-from-pc`): `pcLink.runOnPc(userId, 'skills.list')` returns every `SKILL.md` under `.claude/skills` and `.claude/plugins/cache` (the installed plugin copies Claude Code loads; `plugins/marketplaces` is skipped, it is the marketplace clones and would duplicate every skill). Each path is checked with `validPath` and applied with the same `applyFromPc` as watcher changes (source `import`, recorded in the history). **Import never overwrites an edit still on its way to the PC**; the toast reports how many were new or changed, the same, or kept. Needs the PC online (otherwise a plain "your PC is not connected" message).
- **Save** (`PUT /api/skills/:id`) stores in Vault, then `queueOnPc('skills.write', { path, content, skillId })`: written at once if the PC is on, otherwise when it next connects. The answer's `pc` is `sent`, `waiting` or the reason it could not be sent (not set up / not allowed). `pcLink.onResult('skills.write')` sets `"savedToPcAt"` when the PC confirms, unless the skill was edited again after that write was sent.
- **Changes made on the PC come in by themselves** (PC Link watcher, event `skills.changed`, program 1.1.0+): a skill Claude Code (or a plugin update, or the owner) creates, changes or deletes under `.claude/skills` or `.claude/plugins/cache` reaches Vault about 2 s later while the PC is on, and on the program's next start or 10-minute check otherwise. `applyFromPc` per path, in one transaction per batch: new → inserted; changed → updated, `"changedOnPcAt"` set (coloured dot for a day); deleted → `"deletedOnPcAt"` set (shown under "Removed from your PC"; the row and history stay; Save puts the file back); **a Vault edit still waiting for the PC wins** (its queued write overwrites the PC file, which the PC backs up) and the PC's text is stored in the history with a note. The first watcher pass sends everything, so a fresh setup imports by itself; **Import from PC** remains for a manual full read.
- **History** (`skill_versions`, 50 per skill): every version with its source (`pc`, `vault`, `import`) and a note; a deletion is a version with no text. The page's **History** button lists them; View shows one; Use this version puts it in the editor (saved only on Save). `GET /api/skills/:id/history`, `GET /api/skills/:id/history/:versionId`.
- The page refreshes every 15 s while the PC is connected (5 s while saves are pending). If the open skill changes on the PC: with no unsaved typing it reloads; with unsaved typing it says so and offers "Load the PC version".
- **Pending** (amber dot): `"savedToPcAt" IS NULL OR "updatedAt" > "savedToPcAt"`. The page refreshes every 5 s while some are pending and the PC is connected. **Send N to PC** (`POST /api/skills/send-pending`) queues all of them again (after setting up PC Link, or after a new key expired the queue).
- The PC keeps the old text before each write in `%USERPROFILE%\.vault-pc-link\backups\skills\...`.
- The status light is the shared `PcLinkStatus` (needs `skills.list` and `skills.write`).
- Grouping is by path: `skills/**` is "Your skills" (includes `skills/synced/...`, which claude.ai sync may overwrite); `plugins/cache/<marketplace>/<plugin>/<version>/**` is "Plugin: <plugin> <version>", flagged amber because a plugin update replaces those files.

## Server (`server/routes/skills.js`)

`GET /` list (no content), `GET /:id`, `PUT /:id`, `GET /:id/history`, `GET /:id/history/:versionId`, `POST /import-from-pc`, `POST /send-pending`, and the PC Link event handler `skills.changed`. Every query filters by `"userId"`. `validPath` accepts only a path relative to `.claude` under `skills/` or `plugins/cache/`, ending in `SKILL.md` (any case), with no empty, `.` or `..` segments or backslashes; the PC program checks the same rule again (`validSkillPath`) and `pcLink.test.js` fails if the two disagree. Test: `node server/routes/skills.test.js`.

## Not built

No delete in Vault (a skill deleted on the PC is kept under "Removed from your PC"), no new-skill button, no markdown preview, no side-by-side diff in History. Skills in project folders (`<repo>/.claude/skills`) are not watched, only `%USERPROFILE%\.claude`. No guide chat or tour (admin page).

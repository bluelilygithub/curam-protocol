# Skills

`/skills` · nav: **Admin → Skills** (admin only) · table `skills` · no feature flag (mounted behind `requireAdmin`)

The owner's Claude Code `SKILL.md` files, kept in Vault so they can be edited on the live site from any device. Claude Code still reads the files on the PC (`%USERPROFILE%\.claude`), so the PC copy is read and written through **PC Link** (`docs/pc-link.md`), the one connection between Vault and the owner's PC.

History: the first version (e167efeb) read `~/.claude` on the server's own disk and only worked under `npm run dev`; the second (118ad5b0) used the browser's folder picker, which Chrome cancelled on the owner's PC. Both were replaced by PC Link on 2026-12-02.

## How it works

- **Import from PC** (`POST /api/skills/import-from-pc`): `pcLink.runOnPc(userId, 'skills.list')` returns every `SKILL.md` under `.claude/skills` and `.claude/plugins/cache` (the installed plugin copies Claude Code loads; `plugins/marketplaces` is skipped, it is the marketplace clones and would duplicate every skill). Each path is checked with `validPath` and upserted. **Import never overwrites an unsaved edit:** the upsert only replaces a row whose edit already reached the PC (`"updatedAt" <= "savedToPcAt"`); the toast reports how many were kept. Needs the PC online (otherwise a plain "your PC is not connected" message).
- **Save** (`PUT /api/skills/:id`) stores in Vault, then `queueOnPc('skills.write', { path, content, skillId })`: written at once if the PC is on, otherwise when it next connects. The answer's `pc` is `sent`, `waiting` or the reason it could not be sent (not set up / not allowed). `pcLink.onResult('skills.write')` sets `"savedToPcAt"` when the PC confirms, unless the skill was edited again after that write was sent.
- **Pending** (amber dot): `"savedToPcAt" IS NULL OR "updatedAt" > "savedToPcAt"`. The page refreshes every 5 s while some are pending and the PC is connected. **Send N to PC** (`POST /api/skills/send-pending`) queues all of them again (after setting up PC Link, or after a new key expired the queue).
- The PC keeps the old text before each write in `%USERPROFILE%\.vault-pc-link\backups\skills\...`.
- The status light is the shared `PcLinkStatus` (needs `skills.list` and `skills.write`).
- Grouping is by path: `skills/**` is "Your skills" (includes `skills/synced/...`, which claude.ai sync may overwrite); `plugins/cache/<marketplace>/<plugin>/<version>/**` is "Plugin: <plugin> <version>", flagged amber because a plugin update replaces those files.

## Server (`server/routes/skills.js`)

`GET /` list (no content), `GET /:id`, `PUT /:id`, `POST /import-from-pc`, `POST /send-pending`. Every query filters by `"userId"`. `validPath` accepts only a path relative to `.claude` under `skills/` or `plugins/cache/`, ending in `SKILL.md` (any case), with no empty, `.` or `..` segments or backslashes; the PC program checks the same rule again (`validSkillPath`) and `pcLink.test.js` fails if the two disagree. Test: `node server/routes/skills.test.js`.

## Not built

No delete (a skill removed on the PC stays in Vault), no new-skill button, no markdown preview, no history in Vault (the PC keeps backups), no check that the PC file changed since import (a save overwrites it, after backing it up). No guide chat or tour (admin page).

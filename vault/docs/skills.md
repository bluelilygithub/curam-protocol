# Skills

`/skills` · nav: **Admin → Skills** (admin only) · table `skills` · no feature flag (mounted behind `requireAdmin`)

The owner's Claude Code `SKILL.md` files, kept in Vault so they can be edited on the live site from any device. Claude Code still reads the files on the PC (`C:\Users\<you>\.claude`), so the PC copy is written **by the browser**, not the server: Railway cannot see the PC. Decided 2026-12-02 (the first version read `~/.claude` on the server's own disk and only worked under `npm run dev`; the PC Health helper was the other option, not built).

## How it works

- **Import from PC** (client `pages/skills/pcFolder.js`): `showDirectoryPicker` on the `.claude` folder (checked to contain `skills` or `plugins`), handle kept in IndexedDB (`vault-skills` / `handles` / `claude`) so it is picked once. Reads every `SKILL.md` under `.claude/skills` and `.claude/plugins/cache` (the installed plugin copies Claude Code loads; `plugins/marketplaces` is skipped, it is the marketplace clones and would duplicate every skill) and sends `{ path, content }` to `POST /api/skills/import`.
- **Import never overwrites an unsaved edit:** the upsert only replaces a row whose edit already reached the PC (`"updatedAt" <= "savedToPcAt"`); the toast reports how many were kept.
- **Save** (`PUT /api/skills/:id`) stores in Vault, then, when this browser has the folder and permission, writes the file to the PC and calls `POST /api/skills/saved-to-pc`. Otherwise the skill is **pending** (amber dot; `"savedToPcAt" IS NULL OR "updatedAt" > "savedToPcAt"`) and **Save to PC (n)** writes all pending ones. Writing creates missing folders, so a skill also lands on a second PC.
- Only **Chrome and Edge on a computer** support the folder API. Elsewhere (phone, Firefox, Safari) the page edits in Vault only and says so. The browser may ask again to allow editing the folder (permission is per site and can lapse).
- Grouping is by path: `skills/**` is "Your skills" (includes `skills/synced/...`, which claude.ai sync may overwrite); `plugins/cache/<marketplace>/<plugin>/<version>/**` is "Plugin: <plugin> <version>", flagged amber because a plugin update replaces those files.

## Server (`server/routes/skills.js`)

`GET /` list (no content), `GET /:id`, `PUT /:id`, `POST /import`, `POST /saved-to-pc`. Every query filters by `"userId"`. `validPath` accepts only a path relative to `.claude` under `skills/` or `plugins/cache/`, ending in `SKILL.md` (any case), with no empty, `.` or `..` segments or backslashes. Test: `node server/routes/skills.test.js`.

## Not built

No delete (a skill removed on the PC stays in Vault), no new-skill button, no markdown preview, no history of earlier text, no check that the PC file changed since import (Save to PC overwrites it). No guide chat or tour (admin page).

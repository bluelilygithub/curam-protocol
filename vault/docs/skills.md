# Skills

`/skills` · nav: **Admin → Skills** (admin only) · no table · no feature flag (mounted behind `requireAdmin`)

Lists and edits the Claude Code `SKILL.md` files on the computer Vault runs on. **Local only:** it reads `~/.claude` on the server's own disk, so it works under `npm run dev` on the owner's PC. On Railway there is no `~/.claude`, `GET /api/skills` answers `available: false` and the page says to run Vault locally (decided 2026-12-02; storing skills in the database and syncing was the alternative, not built).

## What it shows

- `~/.claude/skills/**/SKILL.md` as "Your skills" (includes `skills/synced/...`, which claude.ai sync may overwrite).
- `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/**/SKILL.md` as "Plugin: <plugin> <version>": the installed copies Claude Code loads. Flagged in amber: a plugin update replaces them, so edits there are lost.
- `~/.claude/plugins/marketplaces` is skipped on purpose: those are the marketplace clones, not what runs, and they would duplicate every installed skill.

## Server (`server/routes/skills.js`)

`GET /` lists, `GET /file?path=` reads, `PUT /file { path, content }` saves. `resolveSkill` only allows a file named `SKILL.md` (any case) inside the two roots after resolving `..`; saving only overwrites an existing file (no creating, no deleting, so no recycle bin). No backup is kept of the previous text. Test: `node server/routes/skills.test.js`.

## Not built

No guide chat or tour (admin page). No new-skill or delete button, no markdown preview, no conflict check if the file changed on disk while open.

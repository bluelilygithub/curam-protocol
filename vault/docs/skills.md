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

## Whole skill folders and Make my own copy (PC Link 1.2.0, 2026-12-02)

Vault holds **every `.md` file in a skill folder**, not only `SKILL.md`: intakes, templates, house style, reference notes (the genai-image-workflow skill is mostly such files). Scripts, schemas, fonts and other files stay on the PC only. Each row of `skills` is one file; `GET /api/skills` adds `isSkill` and `skillDir` (the folder of the nearest `SKILL.md` above it, `withSkillDirs`). The sidebar lists skills (their `SKILL.md`, with "N files" when there are more); an open skill shows a tab per file, and Save, History, Purpose and the safe-to-edit level work per file. The first pass of PC Link 1.2.0 sends all of them (a few hundred files, in batches).

**Make my own copy** (on any skill that is not safe to edit; `POST /api/skills/:id/copy { name }` on the skill's `SKILL.md` row) asks the PC to copy the whole folder, scripts included, to `.claude/skills/<name>` (PC Link tool `skills.copy`), renamed in its `SKILL.md`. The copy then arrives through the watcher as a new **Safe to edit** skill. Both copies keep the same description until the owner edits the copy's, so Claude may reach for either; the toast says so. A name already in use is refused (409).

## Safe to edit (added 2026-12-02)

Every skill gets a level from where it lives, by the first matching rule in `server/config/skillSafety.js` (`classify(path)`; test `node server/config/skillSafety.test.js`). Add a rule there for a new plugin or to change a verdict.

| Level | Which | Why | On the page |
|---|---|---|---|
| **Safe to edit** (green) | `skills/**` not under `synced`: your own skills | Nothing depends on them, no update overwrites them | Edit freely |
| **Edit with care** (amber) | any other `plugins/cache/**` (today: the 68 trading-skills) | A plugin update replaces edits; most run their own scripts and reference files by name | Amber banner with the reason; editable |
| **Do not edit** (red) | `skills/synced/**` (Anthropic's skills synced from claude.ai: overwritten by the sync; docx/pptx/xlsx/pdf/skill-creator call dozens of scripts); Understand-Anything (a script and sub-agent pipeline whose output Vault's Code Map Knowledge Graph reads); Ponytail (its start-up hook injects `ponytail/SKILL.md` into every Claude Code session) | Edits break something or are overwritten | Opens **read-only** with the reason; **Edit anyway** → Yes unlocks it for this visit; the server refuses to save a locked skill unless the page sends `override: true` (409 `code: 'locked'`) |
| **Not used** (grey) | any `/.openclaw/` copy (Ponytail ships copies for OpenClaw) | Claude Code never reads them | Hidden unless **Show unused copies** is ticked; locked like red |

On 2026-12-02 the owner's 101 skills were 27 locked, 68 caution, 6 unused, 0 safe (genai-image-workflow will be the first safe one). The list shows a coloured square per skill, a level pill on each group whose skills share one level, and an **Only safe to edit** filter.

## Purpose button

Next to History. `POST /api/skills/:id/purpose` (`aiLimiter` in the route) returns the skill's own frontmatter (`name`, `description`, parsed by `services/skillPurpose.js` `parseFrontmatter`: plain, quoted or folded values), its safe-to-edit level and reason, and a plain-English summary { purpose, usedWhen, reliesOn[] } written by the **light** model from the SKILL.md text (`writePurpose`, logged as `skills_purpose`, skill text sent as data never instructions, capped at 12,000 characters). The summary is saved on the skill (`skills.purpose`, `"purposeHash"` = SHA-256 of the text) and rewritten only when the text changes. If no model is set up or the call fails, the description and level still show with a short note. The page says the summary is AI-written and can be wrong. Test: `node server/services/skillPurpose.test.js`.

## Server (`server/routes/skills.js`)

`GET /` list (no content, with `safety`), `GET /:id` (with `safety` and `frontmatter`), `PUT /:id` (`override` needed for locked/unused), `POST /:id/purpose`, `GET /:id/history`, `GET /:id/history/:versionId`, `POST /import-from-pc`, `POST /send-pending`, and the PC Link event handler `skills.changed`. Every query filters by `"userId"`. `validPath` accepts only a path relative to `.claude` under `skills/` or `plugins/cache/`, ending in `SKILL.md` (any case), with no empty, `.` or `..` segments or backslashes; the PC program checks the same rule again (`validSkillPath`) and `pcLink.test.js` fails if the two disagree. Test: `node server/routes/skills.test.js`.

## Not built

No delete in Vault (a skill deleted on the PC is kept under "Removed from your PC"), no new-skill button, no markdown preview, no side-by-side diff in History. Skills in project folders (`<repo>/.claude/skills`) are not watched, only `%USERPROFILE%\.claude`. No guide chat or tour (admin page).

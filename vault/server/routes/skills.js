'use strict';

// Skills (admin): the owner's Claude Code SKILL.md files. Vault's skills table is the master copy, edited on the live site; the PC copy in
// .claude is read and written through PC Link (tools skills.list / skills.write, services/pcLink). A skill whose "updatedAt" is after
// "savedToPcAt" has an edit that has not reached the PC yet; its write is queued and runs when the PC is next connected. Changes made on the
// PC (Claude Code, plugin updates, by hand) arrive by themselves through PC Link's skills watcher (event skills.changed). Every version is
// kept in skill_versions (50 per skill). See docs/skills.md.

const express = require('express');
const { pool } = require('../db');
const pcLink = require('../services/pcLink');
const { classify } = require('../config/skillSafety');
const skillPurpose = require('../services/skillPurpose');
const { aiLimiter } = require('../middleware/aiRateLimit');

const router = express.Router();
// Express 4 does not catch async errors; PC Link refusals carry their own status and a plain message
const wrap = (fn) => (req, res) => fn(req, res).catch((err) => {
  if (err instanceof pcLink.PcLinkError) return res.status(err.status).json({ error: err.message, code: err.code });
  res.status(500).json({ error: err.message || 'Something went wrong.' });
});
const idOk = (req, res, next) => (/^\d+$/.test(req.params.id) ? next() : res.status(404).json({ error: 'Skill not found.' }));

// A path relative to .claude: a .md file under skills/** or plugins/cache/** (SKILL.md and the skill's other .md files: intakes, templates,
// references), with no empty, . or .. segments. The PC program checks the same rule again, and that the file is inside a folder holding
// a SKILL.md, before it touches a file (assets/pc-link/vault-pc-link.js validSkillPath / skillDirOf).
function validPath(p) {
  if (typeof p !== 'string' || p.length > 500) return false;
  const parts = p.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..' || s.includes('\\'))) return false;
  if (!/\.md$/i.test(parts[parts.length - 1])) return false;
  return (parts[0] === 'skills' && parts.length >= 3) || (parts[0] === 'plugins' && parts[1] === 'cache' && parts.length >= 4);
}

const LIST_COLS = `id, path, "updatedAt", "savedToPcAt", "changedOnPcAt", "deletedOnPcAt", ("savedToPcAt" IS NULL OR "updatedAt" > "savedToPcAt") AS pending`;
const KEEP_VERSIONS = 50;
const IS_SKILL = /\/skill\.md$/i;

// Each file's skill: the folder of the nearest SKILL.md above it (skillDir), or null for a file whose SKILL.md is not in Vault
function withSkillDirs(rows) {
  const dirs = rows.filter((r) => IS_SKILL.test(r.path)).map((r) => r.path.slice(0, r.path.lastIndexOf('/'))).sort((a, b) => b.length - a.length);
  return rows.map((r) => ({ ...r, isSkill: IS_SKILL.test(r.path), skillDir: dirs.find((d) => r.path.startsWith(`${d}/`)) || null }));
}

async function addVersion(db, userId, skillId, content, source, note) {
  await db.query(`INSERT INTO skill_versions ("userId", "skillId", content, source, note) VALUES ($1, $2, $3, $4, $5)`, [userId, skillId, content, source, note]);
  await db.query(`DELETE FROM skill_versions WHERE "skillId" = $1 AND id NOT IN (SELECT id FROM skill_versions WHERE "skillId" = $1 ORDER BY id DESC LIMIT ${KEEP_VERSIONS})`, [skillId]);
}

// What the PC has for one path (content null = deleted there). source: pc (watcher) or import. Returns new | updated | restored |
// deleted | same | kept. "kept" = Vault has an edit still on its way to the PC: Vault wins (the PC keeps a backup when it is written),
// and the PC's text goes into the history so nothing is lost.
async function applyFromPc(db, userId, p, content, source) {
  const { rows } = await db.query(
    `SELECT id, content, "deletedOnPcAt", ("savedToPcAt" IS NULL OR "updatedAt" > "savedToPcAt") AS pending FROM skills WHERE "userId" = $1 AND path = $2 FOR UPDATE`, [userId, p]);
  const s = rows[0];
  const fromPc = source === 'pc';
  if (content === null) {
    if (!s || s.deletedOnPcAt) return 'same';
    if (s.pending) return 'kept'; // its queued write puts the file back
    await db.query(`UPDATE skills SET "deletedOnPcAt" = NOW() WHERE id = $1`, [s.id]);
    await addVersion(db, userId, s.id, null, source, 'Deleted on the PC');
    return 'deleted';
  }
  if (!s) {
    const { rows: n } = await db.query(
      `INSERT INTO skills ("userId", path, content, "updatedAt", "savedToPcAt", "changedOnPcAt") VALUES ($1, $2, $3, NOW(), NOW(), $4) RETURNING id`,
      [userId, p, content, fromPc ? new Date() : null]);
    await addVersion(db, userId, n[0].id, content, source, fromPc ? 'New on the PC' : 'Imported');
    return 'new';
  }
  if (s.content === content && !s.deletedOnPcAt) return 'same';
  if (s.pending) {
    if (s.content !== content) await addVersion(db, userId, s.id, content, source, 'Changed on the PC while your Vault edit was waiting; your Vault edit was kept');
    return 'kept';
  }
  await db.query(
    `UPDATE skills SET content = $2, "updatedAt" = NOW(), "savedToPcAt" = NOW(), "deletedOnPcAt" = NULL, "changedOnPcAt" = CASE WHEN $3 THEN NOW() ELSE "changedOnPcAt" END WHERE id = $1`,
    [s.id, content, fromPc]);
  await addVersion(db, userId, s.id, content, source, s.deletedOnPcAt ? 'Back on the PC' : fromPc ? 'Changed on the PC' : 'Imported');
  return s.deletedOnPcAt ? 'restored' : 'updated';
}

async function applyMany(userId, files, source) {
  const counts = { new: 0, updated: 0, restored: 0, deleted: 0, same: 0, kept: 0 };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const f of files) counts[await applyFromPc(client, userId, f.path, f.content, source)]++;
    await client.query('COMMIT');
  } catch (err) { await client.query('ROLLBACK'); throw err; } finally { client.release(); }
  return counts;
}

const describeCounts = (c) => [[c.new, 'new'], [c.updated + c.restored, 'changed'], [c.deleted, 'deleted'], [c.kept, 'kept (your Vault edit is waiting)']]
  .filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(', ') || 'no differences';

// When the PC has written a skill, mark it saved, unless it was edited again after that write was sent
pcLink.onResult('skills.write', async (job) => {
  const args = typeof job.args === 'string' ? JSON.parse(job.args) : job.args;
  if (!args?.skillId) return;
  await pool.query(`UPDATE skills SET "savedToPcAt" = NOW() WHERE id = $1 AND "userId" = $2 AND "updatedAt" <= $3`, [args.skillId, job.userId, job.createdAt]);
});

// Changes the PC noticed by itself: { changes: [{ path, content|null }] }. Throwing makes the PC send them again later.
pcLink.onEvent('skills.changed', async (userId, data) => {
  const changes = (Array.isArray(data?.changes) ? data.changes : []).slice(0, 200)
    .filter((c) => validPath(c?.path) && (c.content === null || (typeof c.content === 'string' && c.content.length <= 2 * 1024 * 1024)));
  if (!changes.length) return 'no usable changes';
  return `Skills from the PC: ${describeCounts(await applyMany(userId, changes, 'pc'))}`;
});

async function sendToPc(userId, skill) {
  return pcLink.queueOnPc(userId, 'skills.write', { path: skill.path, content: skill.content, skillId: skill.id },
    { source: 'skills', summary: `Save ${skill.path}` });
}

router.get('/', wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT ${LIST_COLS} FROM skills WHERE "userId" = $1 ORDER BY path`, [req.user.id]);
  res.json({ skills: withSkillDirs(rows).map((r) => ({ ...r, safety: classify(r.path) })) });
}));

// Read every SKILL.md from the PC. A skill edited in Vault and not yet on the PC keeps the Vault text (reported as kept).
router.post('/import-from-pc', wrap(async (req, res) => {
  const userId = req.user.id;
  const result = await pcLink.runOnPc(userId, 'skills.list', {}, { source: 'skills', summary: 'Read all skills', timeoutMs: 90000 });
  const files = Array.isArray(result?.skills) ? result.skills : [];
  const good = files.filter((f) => validPath(f?.path) && typeof f.content === 'string');
  if (!good.length) return res.status(400).json({ error: 'Your PC found no SKILL.md files in .claude/skills or .claude/plugins/cache.' });
  const c = await applyMany(userId, good, 'import');
  res.json({ imported: c.new + c.updated + c.restored, unchanged: c.same, kept: c.kept, skipped: files.length - good.length });
}));

// Queue every skill still waiting for the PC (for example after PC Link was set up, or after a key change cancelled the queue)
router.post('/send-pending', wrap(async (req, res) => {
  const userId = req.user.id;
  const { rows } = await pool.query(
    `SELECT id, path, content FROM skills WHERE "userId" = $1 AND ("savedToPcAt" IS NULL OR "updatedAt" > "savedToPcAt")`, [userId]);
  let online = false;
  for (const s of rows) online = (await sendToPc(userId, s)).online;
  res.json({ queued: rows.length, online });
}));

// Purpose button: the skill's own description plus a plain-English summary from the light model, written once per version of the text
router.post('/:id/purpose', idOk, aiLimiter, wrap(async (req, res) => {
  const userId = req.user.id;
  const { rows } = await pool.query(`SELECT id, path, content, purpose, "purposeHash" FROM skills WHERE id = $1 AND "userId" = $2`, [req.params.id, userId]);
  if (!rows.length) return res.status(404).json({ error: 'Skill not found.' });
  const s = rows[0];
  const safety = classify(s.path);
  const base = { frontmatter: skillPurpose.parseFrontmatter(s.content), safety, path: s.path };
  const hash = skillPurpose.sha(s.content);
  if (s.purpose && s.purposeHash === hash) return res.json({ ...base, summary: typeof s.purpose === 'string' ? JSON.parse(s.purpose) : s.purpose, cached: true });
  try {
    const summary = await skillPurpose.writePurpose(userId, { path: s.path, safety, content: s.content });
    await pool.query(`UPDATE skills SET purpose = $1, "purposeHash" = $2 WHERE id = $3 AND "userId" = $4`, [JSON.stringify(summary), hash, s.id, userId]);
    res.json({ ...base, summary, cached: false });
  } catch (err) {
    if (!err.status) throw err;
    res.json({ ...base, summary: null, summaryError: err.message }); // the description and safety still show
  }
}));

// Make my own copy: the PC copies the whole skill folder (scripts and all) to .claude/skills/<name>, renamed in its SKILL.md; its files then
// arrive through the watcher as a new, safe-to-edit skill
router.post('/:id/copy', idOk, wrap(async (req, res) => {
  const userId = req.user.id;
  const name = String(req.body?.name || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(name)) return res.status(400).json({ error: 'The new name must be 2 to 60 lowercase letters, digits or hyphens.' });
  const { rows } = await pool.query(`SELECT path FROM skills WHERE id = $1 AND "userId" = $2`, [req.params.id, userId]);
  if (!rows.length || !IS_SKILL.test(rows[0].path)) return res.status(404).json({ error: 'Skill not found.' });
  const { rows: taken } = await pool.query(`SELECT 1 FROM skills WHERE "userId" = $1 AND path ILIKE $2 LIMIT 1`, [userId, `skills/${name}/%`]);
  if (taken.length) return res.status(409).json({ error: `You already have a skill called "${name}".` });
  const from = rows[0].path.slice(0, rows[0].path.lastIndexOf('/'));
  const out = await pcLink.runOnPc(userId, 'skills.copy', { from, name }, { source: 'skills', summary: `Copy ${from} to skills/${name}`, timeoutMs: 120000 });
  res.json({ path: out.path, files: out.files });
}));

router.get('/:id/history', idOk, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, source, note, "createdAt", content IS NULL AS deleted, LENGTH(content) AS chars FROM skill_versions WHERE "skillId" = $1 AND "userId" = $2 ORDER BY id DESC`,
    [req.params.id, req.user.id]);
  res.json({ versions: rows });
}));

router.get('/:id/history/:versionId', idOk, wrap(async (req, res) => {
  if (!/^\d+$/.test(req.params.versionId)) return res.status(404).json({ error: 'Version not found.' });
  const { rows } = await pool.query(`SELECT id, source, note, "createdAt", content FROM skill_versions WHERE id = $1 AND "skillId" = $2 AND "userId" = $3`,
    [req.params.versionId, req.params.id, req.user.id]);
  if (!rows.length) return res.status(404).json({ error: 'Version not found.' });
  res.json(rows[0]);
}));

router.get('/:id', idOk, wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT ${LIST_COLS}, content FROM skills WHERE id = $1 AND "userId" = $2`, [req.params.id, req.user.id]);
  if (!rows.length) return res.status(404).json({ error: 'Skill not found.' });
  res.json({ ...rows[0], safety: classify(rows[0].path), frontmatter: skillPurpose.parseFrontmatter(rows[0].content) });
}));

// Save in Vault, then send to the PC (now if it is on, otherwise when it next connects). pc: 'sent' | 'waiting' | a reason it cannot go.
router.put('/:id', idOk, wrap(async (req, res) => {
  if (typeof req.body?.content !== 'string') return res.status(400).json({ error: 'No content.' });
  const userId = req.user.id;
  // a locked or unused skill is saved only when the person chose "Edit anyway" on the page
  const { rows: cur } = await pool.query(`SELECT path FROM skills WHERE id = $1 AND "userId" = $2`, [req.params.id, userId]);
  if (!cur.length) return res.status(404).json({ error: 'Skill not found.' });
  const safety = classify(cur[0].path);
  if ((safety.level === 'locked' || safety.level === 'unused') && req.body.override !== true) {
    return res.status(409).json({ error: `Not saved: this skill is marked "${safety.label}". ${safety.reason}`, code: 'locked' });
  }
  const { rows } = await pool.query(`UPDATE skills SET content = $1, "updatedAt" = NOW(), "deletedOnPcAt" = NULL WHERE id = $2 AND "userId" = $3 RETURNING ${LIST_COLS}`,
    [req.body.content, req.params.id, userId]);
  if (!rows.length) return res.status(404).json({ error: 'Skill not found.' });
  await addVersion(pool, userId, rows[0].id, req.body.content, 'vault', 'Edited in Vault');
  let pc;
  try { pc = (await sendToPc(userId, { ...rows[0], content: req.body.content })).online ? 'sent' : 'waiting'; }
  catch (err) { if (!(err instanceof pcLink.PcLinkError)) throw err; pc = err.message; }
  res.json({ ...rows[0], safety, pc });
}));

module.exports = router;
module.exports.validPath = validPath;

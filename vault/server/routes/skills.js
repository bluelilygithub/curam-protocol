'use strict';

// Skills (admin): the owner's Claude Code SKILL.md files. Vault's skills table is the master copy, edited on the live site; the PC copy in
// .claude is read and written through PC Link (tools skills.list / skills.write, services/pcLink). A skill whose "updatedAt" is after
// "savedToPcAt" has an edit that has not reached the PC yet; its write is queued and runs when the PC is next connected. See docs/skills.md.

const express = require('express');
const { pool } = require('../db');
const pcLink = require('../services/pcLink');

const router = express.Router();
// Express 4 does not catch async errors; PC Link refusals carry their own status and a plain message
const wrap = (fn) => (req, res) => fn(req, res).catch((err) => {
  if (err instanceof pcLink.PcLinkError) return res.status(err.status).json({ error: err.message, code: err.code });
  res.status(500).json({ error: err.message || 'Something went wrong.' });
});
const idOk = (req, res, next) => (/^\d+$/.test(req.params.id) ? next() : res.status(404).json({ error: 'Skill not found.' }));

// A path relative to .claude: skills/** or plugins/cache/** ending in SKILL.md (any case), with no empty, . or .. segments.
// The PC program checks the same rule again before it touches a file (assets/pc-link/vault-pc-link.js validSkillPath).
function validPath(p) {
  if (typeof p !== 'string' || p.length > 500) return false;
  const parts = p.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..' || s.includes('\\'))) return false;
  if (!/^skill\.md$/i.test(parts[parts.length - 1])) return false;
  return (parts[0] === 'skills' && parts.length >= 3) || (parts[0] === 'plugins' && parts[1] === 'cache' && parts.length >= 4);
}

const LIST_COLS = `id, path, "updatedAt", "savedToPcAt", ("savedToPcAt" IS NULL OR "updatedAt" > "savedToPcAt") AS pending`;

// When the PC has written a skill, mark it saved, unless it was edited again after that write was sent
pcLink.onResult('skills.write', async (job) => {
  const args = typeof job.args === 'string' ? JSON.parse(job.args) : job.args;
  if (!args?.skillId) return;
  await pool.query(`UPDATE skills SET "savedToPcAt" = NOW() WHERE id = $1 AND "userId" = $2 AND "updatedAt" <= $3`, [args.skillId, job.userId, job.createdAt]);
});

async function sendToPc(userId, skill) {
  return pcLink.queueOnPc(userId, 'skills.write', { path: skill.path, content: skill.content, skillId: skill.id },
    { source: 'skills', summary: `Save ${skill.path}` });
}

router.get('/', wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT ${LIST_COLS} FROM skills WHERE "userId" = $1 ORDER BY path`, [req.user.id]);
  res.json({ skills: rows });
}));

// Read every SKILL.md from the PC. A skill edited in Vault and not yet on the PC keeps the Vault text (reported as kept).
router.post('/import-from-pc', wrap(async (req, res) => {
  const userId = req.user.id;
  const result = await pcLink.runOnPc(userId, 'skills.list', {}, { source: 'skills', summary: 'Read all skills', timeoutMs: 90000 });
  const files = Array.isArray(result?.skills) ? result.skills : [];
  const good = files.filter((f) => validPath(f?.path) && typeof f.content === 'string');
  if (!good.length) return res.status(400).json({ error: 'Your PC found no SKILL.md files in .claude/skills or .claude/plugins/cache.' });
  const { rows } = await pool.query(`
    INSERT INTO skills ("userId", path, content, "updatedAt", "savedToPcAt")
    SELECT $1, f.path, f.content, NOW(), NOW() FROM jsonb_to_recordset($2::jsonb) AS f(path TEXT, content TEXT)
    ON CONFLICT ("userId", path) DO UPDATE SET content = EXCLUDED.content, "updatedAt" = NOW(), "savedToPcAt" = NOW()
      WHERE skills."savedToPcAt" IS NOT NULL AND skills."updatedAt" <= skills."savedToPcAt"
    RETURNING path`, [userId, JSON.stringify(good.map(({ path, content }) => ({ path, content })))]);
  res.json({ imported: rows.length, kept: good.length - rows.length, skipped: files.length - good.length });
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

router.get('/:id', idOk, wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT ${LIST_COLS}, content FROM skills WHERE id = $1 AND "userId" = $2`, [req.params.id, req.user.id]);
  if (!rows.length) return res.status(404).json({ error: 'Skill not found.' });
  res.json(rows[0]);
}));

// Save in Vault, then send to the PC (now if it is on, otherwise when it next connects). pc: 'sent' | 'waiting' | a reason it cannot go.
router.put('/:id', idOk, wrap(async (req, res) => {
  if (typeof req.body?.content !== 'string') return res.status(400).json({ error: 'No content.' });
  const userId = req.user.id;
  const { rows } = await pool.query(`UPDATE skills SET content = $1, "updatedAt" = NOW() WHERE id = $2 AND "userId" = $3 RETURNING ${LIST_COLS}`,
    [req.body.content, req.params.id, userId]);
  if (!rows.length) return res.status(404).json({ error: 'Skill not found.' });
  let pc;
  try { pc = (await sendToPc(userId, { ...rows[0], content: req.body.content })).online ? 'sent' : 'waiting'; }
  catch (err) { if (!(err instanceof pcLink.PcLinkError)) throw err; pc = err.message; }
  res.json({ ...rows[0], pc });
}));

module.exports = router;
module.exports.validPath = validPath;

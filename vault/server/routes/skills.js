'use strict';

// Skills (admin): the owner's Claude Code SKILL.md files, stored in Vault (table skills) so they can be edited on the live site. The PC copy
// is read and written by the browser (File System Access API on the .claude folder, client/src/pages/SkillsPage.jsx); the server never
// touches a disk. A skill whose "updatedAt" is after "savedToPcAt" has an edit not yet on the PC. See docs/skills.md.

const express = require('express');
const { pool } = require('../db');

const router = express.Router();
// Express 4 does not catch async errors
const wrap = (fn) => (req, res) => fn(req, res).catch((err) => res.status(500).json({ error: err.message || 'Something went wrong.' }));
const idOk = (req, res, next) => (/^\d+$/.test(req.params.id) ? next() : res.status(404).json({ error: 'Skill not found.' }));

// A path relative to .claude: skills/** or plugins/cache/** ending in SKILL.md (any case), with no empty, . or .. segments
function validPath(p) {
  if (typeof p !== 'string' || p.length > 500) return false;
  const parts = p.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..' || s.includes('\\'))) return false;
  if (!/^skill\.md$/i.test(parts[parts.length - 1])) return false;
  return (parts[0] === 'skills' && parts.length >= 3) || (parts[0] === 'plugins' && parts[1] === 'cache' && parts.length >= 4);
}

const LIST_COLS = `id, path, "updatedAt", "savedToPcAt", ("savedToPcAt" IS NULL OR "updatedAt" > "savedToPcAt") AS pending`;

router.get('/', wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT ${LIST_COLS} FROM skills WHERE "userId" = $1 ORDER BY path`, [req.user.id]);
  res.json({ skills: rows });
}));

// Load from the PC. A skill edited in Vault and not yet saved to the PC keeps the Vault text (reported as kept).
router.post('/import', wrap(async (req, res) => {
  const files = Array.isArray(req.body?.files) ? req.body.files : [];
  const good = files.filter((f) => validPath(f?.path) && typeof f.content === 'string');
  if (!good.length) return res.status(400).json({ error: 'No SKILL.md files found in that folder.' });
  const { rows } = await pool.query(`
    INSERT INTO skills ("userId", path, content, "updatedAt", "savedToPcAt")
    SELECT $1, f.path, f.content, NOW(), NOW() FROM jsonb_to_recordset($2::jsonb) AS f(path TEXT, content TEXT)
    ON CONFLICT ("userId", path) DO UPDATE SET content = EXCLUDED.content, "updatedAt" = NOW(), "savedToPcAt" = NOW()
      WHERE skills."savedToPcAt" IS NOT NULL AND skills."updatedAt" <= skills."savedToPcAt"
    RETURNING path`, [req.user.id, JSON.stringify(good.map(({ path, content }) => ({ path, content })))]);
  res.json({ imported: rows.length, kept: good.length - rows.length, skipped: files.length - good.length });
}));

// Mark skills as written to the PC (the browser has just written them)
router.post('/saved-to-pc', wrap(async (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger);
  await pool.query(`UPDATE skills SET "savedToPcAt" = NOW() WHERE "userId" = $1 AND id = ANY($2::int[])`, [req.user.id, ids]);
  res.json({ ok: true });
}));

router.get('/:id', idOk, wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT ${LIST_COLS}, content FROM skills WHERE id = $1 AND "userId" = $2`, [req.params.id, req.user.id]);
  if (!rows.length) return res.status(404).json({ error: 'Skill not found.' });
  res.json(rows[0]);
}));

router.put('/:id', idOk, wrap(async (req, res) => {
  if (typeof req.body?.content !== 'string') return res.status(400).json({ error: 'No content.' });
  const { rows } = await pool.query(`UPDATE skills SET content = $1, "updatedAt" = NOW() WHERE id = $2 AND "userId" = $3 RETURNING ${LIST_COLS}`,
    [req.body.content, req.params.id, req.user.id]);
  if (!rows.length) return res.status(404).json({ error: 'Skill not found.' });
  res.json(rows[0]);
}));

module.exports = router;
module.exports.validPath = validPath;

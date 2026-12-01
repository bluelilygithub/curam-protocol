'use strict';

// Skills (admin): list and edit the SKILL.md files in ~/.claude on the machine Vault runs on. Only useful when Vault runs locally;
// on Railway there is no ~/.claude, so GET / answers available: false. Reads and writes are limited to files named SKILL.md under
// ~/.claude/skills and ~/.claude/plugins/cache (the installed plugin copies Claude Code loads). See docs/skills.md.

const express = require('express');
const fs = require('fs/promises');
const path = require('path');
const os = require('os');

const router = express.Router();
const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const ROOTS = [path.join(CLAUDE_DIR, 'skills'), path.join(CLAUDE_DIR, 'plugins', 'cache')];
const SKIP = new Set(['node_modules', '.git', '.venv', '__pycache__']);
const IS_SKILL = /^skill\.md$/i;

async function walk(dir, out, depth = 0) {
  if (depth > 8) return;
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory() && !SKIP.has(e.name)) await walk(full, out, depth + 1);
    else if (e.isFile() && IS_SKILL.test(e.name)) out.push(full);
  }
}

// "Your skills" or "Plugin: <plugin> <version>"; plugin copies are replaced when the plugin updates
function describe(full) {
  const rel = path.relative(CLAUDE_DIR, full).split(path.sep);
  const plugin = rel[0] === 'plugins';
  const source = plugin ? `Plugin: ${rel[3]} ${rel[4]}` : 'Your skills';
  return { path: rel.join('/'), name: rel[rel.length - 2], source, plugin };
}

// Only a SKILL.md inside one of the roots, after resolving .. and the like
function resolveSkill(rel) {
  if (typeof rel !== 'string' || !rel) return null;
  const full = path.resolve(CLAUDE_DIR, rel);
  if (!IS_SKILL.test(path.basename(full))) return null;
  return ROOTS.some((r) => full.startsWith(r + path.sep)) ? full : null;
}

router.get('/', async (req, res) => {
  try { await fs.access(CLAUDE_DIR); } catch { return res.json({ available: false, skills: [] }); }
  const files = [];
  for (const r of ROOTS) await walk(r, files);
  res.json({ available: true, root: CLAUDE_DIR, skills: files.map(describe) });
});

router.get('/file', async (req, res) => {
  const full = resolveSkill(req.query.path);
  if (!full) return res.status(400).json({ error: 'Not a SKILL.md file Vault may open.' });
  try { res.json({ content: await fs.readFile(full, 'utf8') }); } catch { res.status(404).json({ error: 'File not found.' }); }
});

router.put('/file', async (req, res) => {
  const full = resolveSkill(req.body?.path);
  if (!full) return res.status(400).json({ error: 'Not a SKILL.md file Vault may save.' });
  if (typeof req.body.content !== 'string') return res.status(400).json({ error: 'No content.' });
  try { await fs.access(full); } catch { return res.status(404).json({ error: 'File not found.' }); }
  await fs.writeFile(full, req.body.content, 'utf8');
  res.json({ ok: true });
});

module.exports = router;
module.exports.resolveSkill = resolveSkill;

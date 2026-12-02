'use strict';

// Image workflow: how Vault's AI image features follow the owner's genai-image-workflow skill (docs/image-workflow.md).
// The skill lives on the owner's PC (.claude/skills/genai-image-workflow) and reaches Vault through PC Link into the skills table, so
// editing the skill (on the PC or in the Skills app) changes how Vault makes images. If Vault has no synced copy, the snapshot in
// ./skill-copy (taken 2026-12-02) is used and the answer says so.
//
//   loadSkill(userId)            -> { files: { 'SKILL.md': ..., 'intakes/blog-banner.md': ... }, source, sourceLabel }
//   resolveStyle(userId)         -> { sourceLabel, text, palette, banned, placeholders, words }   (SKILL.md step 1)
//   applyStyle(userId, prompt)   -> prompt with the style's filled-in words added (non-interactive callers: Recipes, Presentations,
//                                   Graphics Generate); unchanged while the house style is still placeholders and there is no Brand Kit
//   checklist(files) / template(files, item) / preserveClause(files)                                 (review-checklist, edit-templates)

const fs = require('fs');
const path = require('path');
const { pool } = require('../../db');

const SKILL_PREFIX = 'skills/genai-image-workflow/';
const COPY_DIR = path.join(__dirname, 'skill-copy');
const DEFAULT_PRESERVE = 'Keep everything else the same: subject, composition, lighting, colours.';
const CACHE_MS = 60 * 1000;
const cache = new Map();

function readCopy() {
  const files = {};
  (function walk(dir, rel) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (/\.md$/i.test(e.name)) files[r] = fs.readFileSync(path.join(dir, e.name), 'utf8');
    }
  })(COPY_DIR, '');
  return files;
}

async function syncedFiles(userId) {
  const { rows } = await pool.query(
    `SELECT path, content FROM skills WHERE "userId" = $1 AND path ILIKE $2 AND "deletedOnPcAt" IS NULL`, [userId, `${SKILL_PREFIX}%`]);
  const files = {};
  for (const r of rows) files[r.path.slice(SKILL_PREFIX.length)] = r.content;
  return Object.keys(files).some((k) => /^skill\.md$/i.test(k)) ? files : null;
}

/** The skill's files: this person's synced copy, else the first admin's (the owner's), else the copy shipped with Vault. */
async function loadSkill(userId) {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  let value = null;
  const own = userId ? await syncedFiles(userId) : null;
  if (own) value = { files: own, source: 'synced', sourceLabel: 'your genai-image-workflow skill (synced from your PC)' };
  if (!value) {
    const { rows } = await pool.query(`SELECT id FROM users WHERE "isAdmin" = TRUE ORDER BY id LIMIT 1`);
    const owner = rows[0] && rows[0].id !== userId ? await syncedFiles(rows[0].id) : null;
    if (owner) value = { files: owner, source: 'owner', sourceLabel: "the workspace owner's genai-image-workflow skill" };
  }
  if (!value) value = { files: readCopy(), source: 'copy', sourceLabel: 'the copy of genai-image-workflow shipped with Vault (no synced copy found)' };
  cache.set(userId, { at: Date.now(), value });
  return value;
}

// ── reading the skill's markdown ──

/** The text under a "## <title>" heading (up to the next ## heading), or ''. */
function section(md, title) {
  const lines = String(md || '').split(/\r?\n/);
  const want = title.toLowerCase();
  const start = lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, '').trim().toLowerCase() === want);
  if (start < 0) return '';
  const out = [];
  for (let i = start + 1; i < lines.length && !/^##\s+/.test(lines[i]); i++) out.push(lines[i]);
  return out.join('\n').trim();
}

const filled = (t) => !!t && !/\[FILL IN/i.test(t);

/** Banned clichés: the bullet list under "Banned clichés", placeholders dropped. */
function bannedList(houseStyle) {
  return section(houseStyle, 'Banned clichés').split(/\r?\n/).map((l) => l.match(/^\s*[-*]\s+(.+)/)?.[1]?.trim()).filter((x) => x && filled(x));
}

/** Hex colours from the house style's palette table (rows that are filled in). */
function paletteHex(houseStyle) {
  return [...section(houseStyle, 'Palette').matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0].toLowerCase());
}

/** Checklist items from review-checklist.md ("- [ ] Subject wrong (…)" -> "Subject wrong"). */
function checklist(files) {
  return String(files['review-checklist.md'] || '').split(/\r?\n/).map((l) => l.match(/^\s*-\s*\[\s?\]\s*(.+)$/)?.[1])
    .filter(Boolean).map((t) => ({ item: t.replace(/\s*\(.*\)\s*$/, '').trim(), hint: (t.match(/\((.*)\)/) || [])[1] || '' }));
}

/** The edit template for a checklist item from edit-templates.md (the quoted instruction plus any note), or ''. */
function template(files, item) {
  return section(files['edit-templates.md'], item);
}

function preserveClause(files) {
  const m = section(files['edit-templates.md'], 'Preserve clause (for any other edit)').match(/"([^"]+)"/);
  return m ? m[1] : DEFAULT_PRESERVE;
}

// ── the style source (SKILL.md step 1). In Vault the project's own style is the person's Graphics Brand Kit (its colours); the skill's
// default-house-style.md fills in everything else and is the whole style when there is no Brand Kit ──

async function brandKit(userId) {
  try { return await require('../graphicsBrandKit').loadKit(pool, userId); } catch { return {}; }
}

async function resolveStyle(userId, skill) {
  const sk = skill || await loadSkill(userId);
  const house = sk.files['default-house-style.md'] || '';
  const kit = userId ? await brandKit(userId) : {};
  const kitColours = [...new Set([...(kit.palette || []), ...(kit.colors || [])].filter((c) => /^#[0-9a-f]{6}$/i.test(c)).map((c) => c.toLowerCase()))].slice(0, 6);
  const parts = {
    medium: section(house, 'Medium and style'),
    lighting: section(house, 'Lighting'),
    texture: section(house, 'Texture and finish'),
  };
  const houseWords = Object.values(parts).filter(filled).map((t) => t.replace(/\s+/g, ' ').replace(/^["']|["']$/g, ''));
  const palette = kitColours.length ? kitColours : paletteHex(house);
  const placeholders = (house.match(/\[FILL IN/gi) || []).length;
  const sourceLabel = kitColours.length
    ? 'your Brand Kit colours (project style) plus the house style in the skill'
    : `the house style in the skill (default-house-style.md${placeholders ? `, ${placeholders} parts still to fill in` : ''})`;
  const words = [...houseWords, palette.length ? `colour palette ${palette.join(', ')}` : ''].filter(Boolean).join('; ');
  return {
    sourceLabel,
    skillSource: sk.sourceLabel,
    text: [kitColours.length ? `Project style (Brand Kit): colours ${kitColours.join(', ')}${kit.fontFamily ? `; heading font ${kit.fontFamily}` : ''}.` : '', `House style:\n${house}`].filter(Boolean).join('\n\n'),
    palette,
    banned: bannedList(house),
    placeholders,
    words,
  };
}

/** For callers with nobody to ask (SKILL.md "Non-interactive mode"): the prompt plus the style's filled-in words. */
async function applyStyle(userId, prompt) {
  try {
    const st = await resolveStyle(userId);
    return st.words ? `${prompt}. Style: ${st.words}` : prompt;
  } catch { return prompt; } // a style lookup must never stop an image being made
}

function clearCache() { cache.clear(); }

module.exports = { loadSkill, resolveStyle, applyStyle, checklist, template, preserveClause, section, bannedList, paletteHex, clearCache, SKILL_PREFIX, DEFAULT_PRESERVE };

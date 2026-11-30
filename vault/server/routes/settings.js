'use strict';

const express = require('express');
const { KEY: HOME_TILES_KEY, cleanHomeTiles } = require('../utils/homeTiles');
const router = express.Router();
const { pool } = require('../db');
const { FEATURE_ACCESS_KEYS, flagsFromSettingRows, applyUserOverrides, accountantFlags } = require('../config/featureAccess');
const { getVaultModelsConfigForUser, validateVaultModelsCatalog } = require('../services/modelResolver');
const {
  SLOT_KEYS: DOC_REDACTION_SLOT_KEYS,
  assertLocalSlotAllowed,
  assertFrontierSlotAllowed,
  getDocumentRedactionAgentCardConfig,
} = require('../services/documentRedactionModelResolver');
const { getTranslateAgentCardConfig } = require('../services/translateModelResolver');
const { getContractReviewAgentCardConfig } = require('../services/contractReviewModelResolver');
const { resolveEmbeddingConfig, getGeminiEmbeddingOptions } = require('../services/embeddingResolver');
const { getPublicRuntimeConfig } = require('../config/runtime');
const {
  DEFAULT_WELLBEING_INVITE_SUBJECT,
  DEFAULT_WELLBEING_INVITE_BODY,
  sanitizeWellbeingInviteBody,
} = require('../services/wellbeingInviteTemplate');
const {
  scanToolMaintenance,
} = require('../services/toolMaintenance');

const CONTENT_RESTRICTIONS_KEY = 'graphics_content_restrictions';
const WELLBEING_INVITE_SUBJECT_KEY = 'wellbeing_invite_subject';
const WELLBEING_INVITE_BODY_KEY = 'wellbeing_invite_body';
const MOBILE_SETTING_KEYS = ['mobile_dashboard_tiles', 'mobile_nav_items'];

function normalizeContentRestrictions(value) {
  const source = Array.isArray(value) ? value : [];
  const seen = new Set();
  return source
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .map((item) => item.slice(0, 200))
    .filter((item) => {
      const key = item.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 50);
}

// GET /api/settings/embedding-config — current embedding provider for memory/RAG
router.get('/embedding-config', async (req, res) => {
  try {
    const config = await resolveEmbeddingConfig(req.user.id);
    res.json({
      ...config,
      options: getGeminiEmbeddingOptions(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/settings/effective-models — vault_models + default_model (user or admin fallback)
router.get('/effective-models', async (req, res) => {
  try {
    const config = await getVaultModelsConfigForUser(req.user.id);
    const documentRedactionAgent = await getDocumentRedactionAgentCardConfig(req.user.id);
    const translateAgent = await getTranslateAgentCardConfig(req.user.id);
    const contractReviewAgent = await getContractReviewAgentCardConfig(req.user.id);
    res.json({
      ...config,
      documentRedactionAgent,
      translateAgent,
      contractReviewAgent,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/settings/document-redaction-agent — agent card + resolved slot choices
router.get('/document-redaction-agent', async (req, res) => {
  try {
    const card = await getDocumentRedactionAgentCardConfig(req.user.id);
    res.json(card);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// GET /api/settings/translate-agent — translate + review model slots
router.get('/translate-agent', async (req, res) => {
  try {
    const card = await getTranslateAgentCardConfig(req.user.id);
    res.json(card);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// GET /api/settings/runtime — environment-derived runtime status for admins.
router.get('/runtime', (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  res.json(getPublicRuntimeConfig());
});

// GET /api/settings/environment — just the environment identity, for the
// staging banner (Layout.jsx). Not admin-gated like /runtime above (which
// also exposes safeDatabaseUrl and provider config) — appEnv alone isn't
// sensitive, and anyone testing against a staging deploy should see it.
router.get('/environment', (req, res) => {
  const { appEnv, isStaging, isProduction, isLocal } = getPublicRuntimeConfig();
  res.json({ appEnv, isStaging, isProduction, isLocal });
});

// GET /api/settings/tool-maintenance/scan — admin-only preview of local tool updates.
router.get('/tool-maintenance/scan', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  try {
    res.json(await scanToolMaintenance());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/settings/tool-maintenance/execute — disabled; maintenance is report-only.
router.post('/tool-maintenance/execute', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  res.status(410).json({
    error: 'Tool maintenance execution has been disabled. Use the scan report to review updates and run any commands manually.',
  });
});

// GET /api/settings
router.get('/', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT key, value FROM settings WHERE "userId"=$1', [req.user.id]);
    const result = {};
    rows.forEach((r) => { result[r.key] = r.value; });

    const resolved = await getVaultModelsConfigForUser(req.user.id);
    if (resolved.models.length > 0) {
      if (!result.vault_models) {
        result.vault_models = JSON.stringify(resolved.models);
      }
      if (!result.default_model && resolved.defaultModel) {
        result.default_model = resolved.defaultModel;
      }
    }

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/settings  — body: { key, value }
// Set value to '' or null to delete the key
router.post('/', async (req, res) => {
  const { key, value } = req.body;
  if (!key) return res.status(400).json({ error: 'key required' });
  try {
    if (value === null || value === undefined || value === '') {
      await pool.query('DELETE FROM settings WHERE "userId"=$1 AND key=$2', [req.user.id, key]);
      return res.json({ ok: true });
    }

    if (key === 'vault_models') {
      let parsed;
      try {
        parsed = JSON.parse(String(value));
      } catch {
        return res.status(400).json({ error: 'vault_models must be valid JSON' });
      }
      const validation = validateVaultModelsCatalog(parsed);
      if (!validation.ok) {
        return res.status(400).json({
          error: validation.error,
          invalid: validation.invalid,
        });
      }
    }

    if (key === DOC_REDACTION_SLOT_KEYS.local) {
      try {
        await assertLocalSlotAllowed(req.user.id, value);
      } catch (err) {
        return res.status(err.status || 400).json({
          error: err.message,
        });
      }
    }

    if (key === DOC_REDACTION_SLOT_KEYS.frontier) {
      try {
        await assertFrontierSlotAllowed(req.user.id, value);
      } catch (err) {
        return res.status(err.status || 400).json({ error: err.message });
      }
    }

    await pool.query(
      'INSERT INTO settings ("userId", key, value) VALUES ($1, $2, $3) ON CONFLICT ("userId", key) DO UPDATE SET value=EXCLUDED.value',
      [req.user.id, key, String(value)]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/settings/feature-access — workspace defaults narrowed by this user's overrides.
router.get('/feature-access', async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT key, value FROM workspace_settings WHERE key LIKE 'feature_%'"
    );
    let flags = flagsFromSettingRows(rows);

    if (!req.user?.isAdmin) {
      const { rows: userRows } = await pool.query(
        'SELECT "featureOverrides", "accountantOfUserId" FROM users WHERE id=$1', [req.user.id]
      );
      // an accountant login is not a workspace member: Finance always, Shares only if the owner ticked it (see accountantFlags)
      flags = userRows[0]?.accountantOfUserId
        ? accountantFlags(userRows[0].featureOverrides)
        : applyUserOverrides(flags, userRows[0]?.featureOverrides);
    }

    res.json({ flags });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/settings/feature-access  — body: { flags: { finance: true, ... } }
router.post('/feature-access', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  const flags = req.body?.flags;
  if (!flags || typeof flags !== 'object') return res.status(400).json({ error: 'flags object required' });

  try {
    for (const key of FEATURE_ACCESS_KEYS) {
      if (typeof flags[key] !== 'boolean') continue;
      await pool.query(
        `INSERT INTO workspace_settings (key, value, "updatedAt")
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = NOW()`,
        [`feature_${key}`, flags[key] ? 'true' : 'false']
      );
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/settings/mobile — workspace mobile visibility config for all users.
router.get('/mobile', async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT key, value FROM workspace_settings WHERE key = ANY($1)',
      [MOBILE_SETTING_KEYS]
    );
    const result = Object.fromEntries(rows.map((r) => [r.key, r.value]));

    // Backwards-compatible fallback for configs saved before mobile became workspace-wide.
    if (!result.mobile_dashboard_tiles || !result.mobile_nav_items) {
      const { rows: userRows } = await pool.query(
        'SELECT key, value FROM settings WHERE "userId"=$1 AND key = ANY($2)',
        [req.user.id, MOBILE_SETTING_KEYS]
      );
      userRows.forEach((r) => {
        if (!result[r.key]) result[r.key] = r.value;
      });
    }

    res.json({
      mobile_dashboard_tiles: result.mobile_dashboard_tiles || null,
      mobile_nav_items: result.mobile_nav_items || null,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/settings/mobile — admin workspace mobile visibility config.
router.post('/mobile', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  try {
    const updates = {
      mobile_dashboard_tiles: req.body?.mobile_dashboard_tiles,
      mobile_nav_items: req.body?.mobile_nav_items,
    };

    for (const [key, value] of Object.entries(updates)) {
      if (value === undefined) continue;
      const storedValue = typeof value === 'string' ? value : JSON.stringify(value);
      await pool.query(
        `INSERT INTO workspace_settings (key, value, "updatedAt")
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = NOW()`,
        [key, storedValue]
      );
    }

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/settings/plan-templates — admin: is the Plan templates switch on, and how many templates are saved (all people).
// POST { enabled } turns it on or off. Off hides every template feature for everyone; saved templates are kept. See docs/plans.md.
router.get('/plan-templates', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  try {
    const t = require('../services/planTemplatesSetting');
    const [enabled, count] = await Promise.all([t.templatesOn(pool), t.countTemplates(pool)]);
    res.json({ enabled, count });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
router.post('/plan-templates', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'Say whether templates are on or off.' });
  try {
    const t = require('../services/planTemplatesSetting');
    await t.setTemplatesOn(pool, req.body.enabled);
    res.json({ enabled: req.body.enabled, count: await t.countTemplates(pool) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/settings/nav-layout — workspace-wide header nav split (up to five dropdown
// "sets", each with its own groups) — see client/src/config/appNavigation.js.
// null means unconfigured: the client falls back to the single "Apps" dropdown.
router.get('/nav-layout', async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT value FROM workspace_settings WHERE key='nav_layout' LIMIT 1"
    );
    if (!rows[0]) return res.json({ navLayout: null });
    let parsed = null;
    try { parsed = JSON.parse(rows[0].value); } catch { parsed = null; }
    res.json({ navLayout: parsed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/settings/nav-layout — body: { navLayout: {...} | null }
router.post('/nav-layout', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  const { navLayout } = req.body || {};
  try {
    if (navLayout === null || navLayout === undefined) {
      await pool.query("DELETE FROM workspace_settings WHERE key='nav_layout'");
      return res.json({ ok: true });
    }
    // 2-3 sets = layouts saved before the fourth and fifth dropdowns existed; 5 = current
    if (!Array.isArray(navLayout.sets) || navLayout.sets.length < 2 || navLayout.sets.length > 5) {
      return res.status(400).json({ error: 'navLayout.sets must be an array of 2 to 5 sets' });
    }
    await pool.query(
      `INSERT INTO workspace_settings (key, value, "updatedAt")
       VALUES ('nav_layout', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = NOW()`,
      [JSON.stringify(navLayout)]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/settings/home-tiles — the Home page tiles and groups (server/utils/homeTiles.js); null when not set up.
router.get('/home-tiles', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT value FROM workspace_settings WHERE key=$1 LIMIT 1', [HOME_TILES_KEY]);
    let parsed = null;
    try { parsed = rows[0] ? cleanHomeTiles(JSON.parse(rows[0].value)) : null; } catch { parsed = null; }
    res.json({ homeTiles: parsed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/settings/home-tiles — body: { homeTiles: {...} | null } (admin; null removes them)
router.post('/home-tiles', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  const { homeTiles } = req.body || {};
  try {
    if (homeTiles === null || homeTiles === undefined) {
      await pool.query('DELETE FROM workspace_settings WHERE key=$1', [HOME_TILES_KEY]);
      return res.json({ ok: true, homeTiles: null });
    }
    const clean = cleanHomeTiles(homeTiles);
    if (!clean) return res.status(400).json({ error: 'That is not a valid tile layout' });
    await pool.query(
      `INSERT INTO workspace_settings (key, value, "updatedAt") VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = NOW()`,
      [HOME_TILES_KEY, JSON.stringify(clean)]
    );
    res.json({ ok: true, homeTiles: clean });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/settings/content-restrictions — workspace graphics safety rules
router.get('/content-restrictions', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  try {
    const { rows } = await pool.query(
      'SELECT value FROM workspace_settings WHERE key=$1 LIMIT 1',
      [CONTENT_RESTRICTIONS_KEY]
    );
    let restrictions = [];
    if (rows[0]?.value) {
      try {
        restrictions = normalizeContentRestrictions(JSON.parse(rows[0].value));
      } catch {
        restrictions = [];
      }
    }
    res.json({ restrictions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/settings/content-restrictions — body: { restrictions: string[] }
router.post('/content-restrictions', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  const restrictions = normalizeContentRestrictions(req.body?.restrictions);
  try {
    await pool.query(
      `INSERT INTO workspace_settings (key, value, "updatedAt")
       VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = NOW()`,
      [CONTENT_RESTRICTIONS_KEY, JSON.stringify(restrictions)]
    );
    res.json({ ok: true, restrictions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/settings/wellbeing-invite-template — admin template for wellbeing invites
router.get('/wellbeing-invite-template', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  try {
    const { rows } = await pool.query(
      'SELECT key, value FROM workspace_settings WHERE key = ANY($1)',
      [[WELLBEING_INVITE_SUBJECT_KEY, WELLBEING_INVITE_BODY_KEY]]
    );
    const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    res.json({
      subject: values[WELLBEING_INVITE_SUBJECT_KEY] || DEFAULT_WELLBEING_INVITE_SUBJECT,
      body: sanitizeWellbeingInviteBody(values[WELLBEING_INVITE_BODY_KEY] || DEFAULT_WELLBEING_INVITE_BODY),
      placeholders: ['{{link}}', '{{email}}'],
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/settings/wellbeing-invite-template — body: { subject, body }
router.post('/wellbeing-invite-template', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin access required' });
  const subject = String(req.body?.subject || '').trim().slice(0, 180) || DEFAULT_WELLBEING_INVITE_SUBJECT;
  const body = sanitizeWellbeingInviteBody(String(req.body?.body || '').trim().slice(0, 12000) || DEFAULT_WELLBEING_INVITE_BODY);
  try {
    for (const [key, value] of [
      [WELLBEING_INVITE_SUBJECT_KEY, subject],
      [WELLBEING_INVITE_BODY_KEY, body],
    ]) {
      await pool.query(
        `INSERT INTO workspace_settings (key, value, "updatedAt")
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = NOW()`,
        [key, value]
      );
    }
    res.json({ ok: true, subject, body });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/settings/workspace-timezone — returns the admin user's timezone (system default)
router.get('/workspace-timezone', async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT s.value FROM settings s
       JOIN users u ON u.id = s."userId"
       WHERE s.key = 'user_timezone' AND u."isAdmin" = TRUE
       ORDER BY u.id ASC LIMIT 1`
    );
    res.json({ timezone: rows[0]?.value?.trim() || 'Australia/Sydney' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/settings/translate-language-order — admin-chosen display order for the Translate
// agent's target-language dropdown, same "first admin's settings row wins" pattern as
// workspace-timezone above, so non-admin members see the same order without needing their own copy.
router.get('/translate-language-order', async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT s.value FROM settings s
       JOIN users u ON u.id = s."userId"
       WHERE s.key = 'translate_language_order' AND u."isAdmin" = TRUE
       ORDER BY u.id ASC LIMIT 1`
    );
    let order = [];
    try { order = rows[0]?.value ? JSON.parse(rows[0].value) : []; } catch { order = []; }
    res.json({ order: Array.isArray(order) ? order : [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;

'use strict';

// The admin's "Plan templates" switch (Settings, Feature Access; docs/plans.md "Templates switch"). Off unless an admin turned it on.
// Off: every template control, view, guide and tour mention is hidden for everyone and the template routes answer 404; saved
// templates are kept, not deleted, and come back when it is turned on again.

const KEY = 'plans_templates_enabled';

async function templatesOn(db) {
  const { rows } = await db.query('SELECT value FROM workspace_settings WHERE key = $1 LIMIT 1', [KEY]);
  return rows[0]?.value === 'true';
}

async function setTemplatesOn(db, on) {
  await db.query(
    `INSERT INTO workspace_settings (key, value, "updatedAt") VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = NOW()`, [KEY, on ? 'true' : 'false']);
}

/** Every saved template in the workspace (all people), for the admin's turn-off message. */
async function countTemplates(db) {
  const { rows } = await db.query('SELECT COUNT(*) AS n FROM plans WHERE "isTemplate"');
  return Number(rows[0].n);
}

module.exports = { KEY, templatesOn, setTemplatesOn, countTemplates };

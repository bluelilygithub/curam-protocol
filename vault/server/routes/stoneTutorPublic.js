'use strict';

// The guide chat on the public Stone Visualiser page (/stone-visualiser/), which has no sign-in. It answers from exactly the same
// catalogue as the admin guide (it sees no code, no files and no document), is IP rate-limited, and its usage is logged under the first
// admin so the owner sees the cost. Mounted before requireAuth. docs/stone-visualiser.md.

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { askStoneTutor } = require('../services/stoneTutor');
const { pool } = require('../db');
const { getLogger } = require('../middleware/requestContext');

const router = express.Router();

router.use(rateLimit({
  windowMs: 60 * 60 * 1000, max: 15, keyGenerator: (req) => req.ip, standardHeaders: true, legacyHeaders: false,
  message: { error: 'The guide is being used a lot right now. Try again in a little while.' },
}));

let adminId = null;
async function firstAdminId() {
  if (adminId) return adminId;
  const { rows } = await pool.query('SELECT id FROM users WHERE "isAdmin" = TRUE ORDER BY id ASC LIMIT 1');
  adminId = rows[0]?.id || null;
  return adminId;
}

router.post('/', async (req, res) => {
  try {
    const { messages, currentTool } = req.body || {};
    const userId = await firstAdminId();
    const reply = await askStoneTutor(userId, {
      messages: Array.isArray(messages) ? messages : [],
      currentTool: typeof currentTool === 'string' ? currentTool : '',
    });
    res.json(reply);
  } catch (err) {
    getLogger().error({ err }, '[stone/tutor-public]');
    res.status(err.status || 500).json({ error: 'The guide could not answer just now. Try again in a moment.' });
  }
});

module.exports = router;

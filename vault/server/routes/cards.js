'use strict';

// Visual cards from any tool (docs/cards.md): POST /api/cards/action runs a card's button for the signed-in person. Mounted behind
// requireFeature('chatVisualCards') (shown as "Visual cards"); the card, its kind, the button and its context are all checked in
// services/cards before anything changes. No user content is logged.

const express = require('express');
const { pool } = require('../db');
const { getLogger } = require('../middleware/requestContext');
const cards = require('../services/cards');

const router = express.Router();

router.post('/action', async (req, res) => {
  try {
    res.json(await cards.act(pool, req.user.id, req.body));
  } catch (err) {
    if (err instanceof cards.CardError) return res.status(err.status).json({ error: err.message });
    getLogger().error({ err: err.message }, '[cards] action failed');
    res.status(500).json({ error: 'Could not complete the action' });
  }
});

module.exports = router;

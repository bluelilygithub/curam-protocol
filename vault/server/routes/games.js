'use strict';

// Games: load and save each person's progress and stats (docs/games.md). Mounted at /api/games behind the Games feature switch.
// Every query is filtered by the caller's id. There is no delete route: a new game simply overwrites the save.

const express = require('express');
const { pool } = require('../db');
const { getLogger } = require('../middleware/requestContext');
const { cleanSave } = require('../services/games');

const router = express.Router();

const fail = (res, err, tag) => {
  getLogger().error({ err }, `[games] ${tag}`);
  res.status(500).json({ error: 'Something went wrong. Try again in a moment.' });
};

// GET /api/games -> { games: { "<game>": { state, stats } } } for every game the caller has played
router.get('/', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT game, state, stats FROM game_saves WHERE "userId"=$1', [req.user.id]);
    const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
    res.json({ games: Object.fromEntries(rows.map((r) => [r.game, { state: parse(r.state), stats: parse(r.stats) }])) });
  } catch (err) { fail(res, err, 'load'); }
});

// PUT /api/games/:game { state, stats } -> replaces that game's save
router.put('/:game', async (req, res) => {
  const clean = cleanSave(req.params.game, req.body);
  if (clean.error) return res.status(400).json({ error: clean.error });
  try {
    await pool.query(
      `INSERT INTO game_saves ("userId", game, state, stats, "updatedAt") VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT ("userId", game) DO UPDATE SET state=EXCLUDED.state, stats=EXCLUDED.stats, "updatedAt"=NOW()`,
      [req.user.id, req.params.game, JSON.stringify(clean.state), JSON.stringify(clean.stats)]);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'save'); }
});

module.exports = router;

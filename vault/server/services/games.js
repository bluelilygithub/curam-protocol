'use strict';

// Games (docs/games.md): each person's saved progress and stats per game, kept in their account so a game started on the phone carries on
// on the PC. The games themselves run in the browser; the server only stores what they hand it, after these checks.

const GAME_IDS = ['five-letters', 'letter-grid', 'four-in-a-row', 'groups', 'word-hive', '2048', 'dots-and-boxes'];
const MAX_BYTES = 64 * 1024; // a game's whole save; the biggest (Word Hive with its answer list) is a few KB

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Checks a save sent by the browser. Returns { state, stats } or { error }. */
function cleanSave(game, body) {
  if (!GAME_IDS.includes(game)) return { error: 'Unknown game.' };
  if (!isPlainObject(body)) return { error: 'Send { state, stats }.' };
  const state = body.state ?? {};
  const stats = body.stats ?? {};
  if (!isPlainObject(state) || !isPlainObject(stats)) return { error: 'state and stats must be objects.' };
  for (const [k, v] of Object.entries(stats)) {
    if (!['played', 'wins', 'streak', 'maxStreak', 'best'].includes(k)) return { error: `Unknown stat "${k}".` };
    if (v !== null && (!Number.isFinite(v) || v < 0)) return { error: `Stat "${k}" must be a number.` };
  }
  if (Buffer.byteLength(JSON.stringify({ state, stats })) > MAX_BYTES) return { error: 'This save is too large.' };
  return { state, stats };
}

module.exports = { GAME_IDS, MAX_BYTES, cleanSave };

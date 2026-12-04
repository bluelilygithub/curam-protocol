'use strict';

// node server/services/games.test.js   No database needed.

const assert = require('assert');
const { cleanSave, GAME_IDS, MAX_BYTES } = require('./games');

assert.deepStrictEqual(cleanSave('2048', { state: { game: { score: 4 } }, stats: { played: 1, wins: 0, streak: 0, maxStreak: 0, best: 4 } }),
  { state: { game: { score: 4 } }, stats: { played: 1, wins: 0, streak: 0, maxStreak: 0, best: 4 } });
assert.deepStrictEqual(cleanSave('groups', {}), { state: {}, stats: {} }, 'missing parts default to empty');
assert.deepStrictEqual(cleanSave('groups', { stats: { best: null } }), { state: {}, stats: { best: null } }, 'no best yet is allowed');
assert.ok(cleanSave('chess', {}).error, 'unknown game refused');
assert.ok(cleanSave('2048', []).error, 'array body refused');
assert.ok(cleanSave('2048', { state: [] }).error, 'array state refused');
assert.ok(cleanSave('2048', { stats: { coins: 5 } }).error, 'unknown stat refused');
assert.ok(cleanSave('2048', { stats: { played: -1 } }).error, 'negative stat refused');
assert.ok(cleanSave('2048', { stats: { played: '3' } }).error, 'text stat refused');
assert.ok(cleanSave('2048', { state: { big: 'x'.repeat(MAX_BYTES) } }).error, 'oversized save refused');
assert.strictEqual(GAME_IDS.length, 7);

// the client's game list and this one must match, or a game could never be saved
const fs = require('fs');
const path = require('path');
const tools = fs.readFileSync(path.join(__dirname, '../../client/src/pages/games/gamesTools.mjs'), 'utf8');
for (const id of GAME_IDS) assert.ok(tools.includes(`id: '${id}'`), `${id} is listed in gamesTools.mjs`);

console.log('games: ok');

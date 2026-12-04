// node client/src/pages/games/wordHive/wordHiveLogic.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { seededRandom } from '../rng.mjs';
import { checkWord, generatePuzzle, isPangram, maxScore, rank, scoreWord } from './wordHiveLogic.mjs';

const common = readFileSync(new URL('../wordLists/common.txt', import.meta.url), 'utf8').split('\n');
const p = { centre: 'a', letters: ['c', 'e', 'h', 'l', 'n', 'p'], answers: ['chapel', 'channel', 'lapel', 'panel', 'peach', 'paneche'] };

describe('scoring', () => {
  it('scores by length with a pangram bonus', () => {
    assert.equal(scoreWord('pale', p), 1);
    assert.equal(scoreWord('lapel', p), 5);
    assert.equal(isPangram('paneche', p), false);
    assert.equal(isPangram('chapleen', p), true);
    assert.equal(scoreWord('chapleen', p), 8 + 7);
  });
  it('ranks by share of the maximum', () => {
    assert.equal(rank(0, 100).name, 'Beginner');
    assert.equal(rank(70, 100).name, 'Genius');
    assert.partialDeepStrictEqual(rank(45, 100), { name: 'Great', next: 50 });
  });
});

describe('checkWord', () => {
  it('explains rejections', () => {
    assert.equal(checkWord('pea', p, []), 'Too short');
    assert.equal(checkWord('hello', p, []), 'Missing centre letter');
    assert.equal(checkWord('paxel', p, []), 'Bad letters');
    assert.equal(checkWord('lapel', p, ['lapel']), 'Already found');
    assert.equal(checkWord('leap', p, []), 'Not in word list');
    assert.equal(checkWord('panel', p, []), null);
  });
});

describe('generatePuzzle', () => {
  it('makes puzzles with 20-60 answers that all use the centre letter and have a pangram', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const puzzle = generatePuzzle(common, seededRandom(seed));
      assert.notEqual(puzzle, null);
      assert.equal((puzzle.letters).length, 6);
      assert.ok(puzzle.answers.length >= 20);
      assert.ok(puzzle.answers.length <= 60);
      const allowed = new Set([puzzle.centre, ...puzzle.letters]);
      assert.equal(puzzle.answers.every((w) => w.includes(puzzle.centre) && [...w].every((l) => allowed.has(l))), true);
      assert.equal(puzzle.answers.some((w) => isPangram(w, puzzle)), true);
      assert.ok(maxScore(puzzle) > 20);
    }
  });
});

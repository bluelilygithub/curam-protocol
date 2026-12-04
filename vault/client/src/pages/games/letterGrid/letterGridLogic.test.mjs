// node client/src/pages/games/letterGrid/letterGridLogic.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { seededRandom } from '../rng.mjs';
import { DICE, findPath, isAdjacent, isValidPath, rollGrid, scoreWord, solve, wordFromPath } from './letterGridLogic.mjs';

// c a t s
// o r e x
// d o g s
// q x x x
const grid = ['c', 'a', 't', 's', 'o', 'r', 'e', 'x', 'd', 'o', 'g', 's', 'qu', 'x', 'x', 'x'];

describe('adjacency', () => {
  it('counts the 8 neighbours including diagonals', () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6].filter((n) => isAdjacent(5, n)), [0, 1, 2, 4, 6]);
    assert.equal(isAdjacent(3, 4), false); // end of one row does not touch the start of the next
    assert.equal(isAdjacent(5, 5), false);
  });
  it('rejects reused tiles and jumps', () => {
    assert.equal(isValidPath([0, 1, 2]), true);
    assert.equal(isValidPath([0, 1, 0]), false);
    assert.equal(isValidPath([0, 2]), false);
  });
});

describe('words', () => {
  it('reads a path as a word, Qu as two letters', () => {
    assert.equal(wordFromPath(grid, [0, 1, 2]), 'cat');
    assert.equal(wordFromPath(grid, [12, 8]), 'qud');
  });
  it('finds a path for traceable words only', () => {
    assert.deepEqual(findPath(grid, 'cart'), [0, 1, 5, 2]);
    assert.deepEqual(findPath(grid, 'dog'), [8, 9, 10]);
    assert.notEqual(findPath(grid, 'cats'), null);
    assert.equal(findPath(grid, 'tact'), null); // would need the t twice
  });
  it('scores by length', () => {
    assert.deepEqual(['cat', 'cats', 'carts', 'carted', 'cartons', 'cartoons'].map(scoreWord), [1, 1, 2, 3, 5, 11]);
  });
  it('solver finds dictionary words on the grid', () => {
    const found = solve(grid, ['art', 'cart', 'cat', 'cats', 'dog', 'dogs', 'tact', 'zebra'].sort());
    assert.deepEqual([...found].sort(), ['art', 'cart', 'cat', 'cats', 'dog', 'dogs']);
  });
});

describe('dice', () => {
  it('uses all 16 dice once with one Qu face', () => {
    assert.equal((DICE).length, 16);
    const g = rollGrid(seededRandom(1));
    assert.equal((g).length, 16);
    assert.equal(g.every((f) => /^([a-p]|[r-z]|qu)$/.test(f)), true);
  });
  it('a real roll has plenty of real words', () => {
    const common = readFileSync(new URL('../wordLists/common.txt', import.meta.url), 'utf8').split('\n');
    assert.ok(solve(rollGrid(seededRandom(7)), common).size > 10);
  });
});

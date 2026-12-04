// node client/src/pages/games/g2048/g2048Logic.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { seededRandom } from '../rng.mjs';
import { canMove, fromGrid, move, newBoard, spawn, toGrid } from './g2048Logic.mjs';

const row = (r, dir = 'left') => {
  const res = move(fromGrid([r, [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]), dir);
  return { row: toGrid(res.tiles)[0], score: res.score, moved: res.moved };
};

describe('merges', () => {
  it('merges pairs once each', () => {
    assert.deepEqual(row([2, 2, 2, 2]).row, [4, 4, 0, 0]);
    assert.deepEqual(row([2, 2, 4, 0]).row, [4, 4, 0, 0]); // the new 4 does not merge again
    assert.deepEqual(row([4, 0, 4, 8]).row, [8, 8, 0, 0]);
    assert.deepEqual(row([2, 4, 2, 4]).row, [2, 4, 2, 4]);
  });
  it('merges towards the direction of the move', () => {
    assert.deepEqual(row([2, 2, 2, 0], 'right').row, [0, 0, 2, 4]);
  });
  it('adds merged values to the score', () => {
    assert.equal(row([2, 2, 4, 4]).score, 12);
  });
  it('knows when nothing moved', () => {
    assert.equal(row([2, 4, 8, 16]).moved, false);
    assert.equal(row([0, 0, 0, 2]).moved, true);
  });
  it('slides columns up and down', () => {
    const g = toGrid(move(fromGrid([[2, 0, 0, 0], [2, 0, 0, 0], [0, 0, 0, 0], [4, 0, 0, 0]]), 'down').tiles);
    assert.deepEqual(g.map((r) => r[0]), [0, 0, 4, 4]);
  });
});

describe('board', () => {
  it('detects game over', () => {
    assert.equal(canMove(fromGrid([[2, 4, 2, 4], [4, 2, 4, 2], [2, 4, 2, 4], [4, 2, 4, 2]])), false);
    assert.equal(canMove(fromGrid([[2, 2, 4, 8], [4, 8, 16, 32], [8, 16, 32, 64], [16, 32, 64, 128]])), true);
  });
  it('starts with two tiles and spawns into empty cells only', () => {
    const b = newBoard(seededRandom(3));
    assert.equal((b).length, 2);
    const full = fromGrid([[2, 4, 2, 4], [4, 2, 4, 2], [2, 4, 2, 4], [4, 2, 4, 0]]);
    const s = spawn(full, seededRandom(1));
    assert.partialDeepStrictEqual(s.at(-1), { r: 3, c: 3 });
    assert.ok(([2, 4]).includes(s.at(-1).value));
  });
});

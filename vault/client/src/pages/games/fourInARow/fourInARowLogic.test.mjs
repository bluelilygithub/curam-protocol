// node client/src/pages/games/fourInARow/fourInARowLogic.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { at, bestMove, drop, emptyBoard, isFull, landingRow, winningLine } from './fourInARowLogic.mjs';

const play = (cols) => cols.reduce((b, c, i) => drop(b, c, i % 2 === 0 ? 1 : 2), emptyBoard());

describe('board', () => {
  it('drops discs to the lowest empty row', () => {
    const b = play([3, 3]);
    assert.equal(b[at(5, 3)], 1);
    assert.equal(b[at(4, 3)], 2);
    assert.equal(landingRow(b, 3), 3);
  });
  it('reports a full column', () => {
    assert.equal(landingRow(play([0, 0, 0, 0, 0, 0]), 0), -1);
  });
  it('is not full at the start', () => assert.equal(isFull(emptyBoard()), false));
});

describe('win detection', () => {
  it('finds horizontal, vertical and both diagonal lines', () => {
    assert.deepEqual(winningLine(play([0, 0, 1, 1, 2, 2, 3])), [at(5, 0), at(5, 1), at(5, 2), at(5, 3)]);
    assert.deepEqual(winningLine(play([0, 1, 0, 1, 0, 1, 0])), [at(2, 0), at(3, 0), at(4, 0), at(5, 0)]);
    // rising diagonal for player 1: (5,0) (4,1) (3,2) (2,3)
    assert.notEqual(winningLine(play([0, 1, 1, 2, 2, 3, 2, 3, 3, 6, 3])), null);
    // falling diagonal for player 1: (2,0) (3,1) (4,2) (5,3)
    assert.notEqual(winningLine(play([3, 2, 2, 1, 1, 0, 1, 0, 0, 6, 0])), null);
  });
  it('has no winner with three in a row', () => {
    assert.equal(winningLine(play([0, 0, 1, 1, 2, 2])), null);
  });
});

describe('computer', () => {
  it('takes a winning move', () => {
    const b = play([0, 6, 1, 6, 2]); // player 1 has three on the bottom row; player 2 plays elsewhere
    assert.equal(bestMove(drop(b, 5, 2), 1, 4), 3);
  });
  it('blocks the opponent', () => {
    const b = play([0, 6, 1, 6, 2]); // player 1 threatens column 3, player 2 to move
    assert.equal(bestMove(b, 2, 4), 3);
  });
  it('opens in the centre', () => assert.equal(bestMove(emptyBoard(), 1, 6), 3));
});

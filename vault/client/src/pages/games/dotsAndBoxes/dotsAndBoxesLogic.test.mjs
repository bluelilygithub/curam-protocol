// node client/src/pages/games/dotsAndBoxes/dotsAndBoxesLogic.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { seededRandom } from '../rng.mjs';
import { boxesOfLine, boxSides, computerMove, hLine, isOver, lineCount, nearestLine, newGame, play, score, vLine } from './dotsAndBoxesLogic.mjs';

describe('board geometry', () => {
  it('counts lines and boxes', () => {
    const g = newGame(5);
    assert.equal(lineCount(5), 40);
    assert.equal((g.boxes).length, 16);
  });
  it('maps lines to their boxes', () => {
    assert.deepEqual(boxesOfLine(3, hLine(3, 0, 0)), [0]); // top edge
    assert.deepEqual(boxesOfLine(3, hLine(3, 1, 1)), [1, 3]); // middle horizontal
    assert.deepEqual(boxesOfLine(3, vLine(3, 0, 1)), [0, 1]); // middle vertical
    assert.deepEqual(boxesOfLine(3, vLine(3, 1, 2)), [3]); // right edge
  });
});

describe('play', () => {
  it('passes the turn when no box is closed', () => {
    assert.equal(play(newGame(3), 0).turn, 2);
  });
  it('closing a box scores it and gives another turn', () => {
    let g = newGame(3);
    const [top, bottom, left, right] = boxSides(3, 0, 0);
    g = play(g, top); g = play(g, bottom); g = play(g, left); // players 1, 2, 1
    assert.equal(g.turn, 2);
    g = play(g, right);
    assert.equal(g.boxes[0], 2);
    assert.equal(g.turn, 2);
    assert.equal(score(g, 2), 1);
  });
  it('ends when every line is drawn', () => {
    let g = newGame(3);
    for (let l = 0; l < lineCount(3); l++) g = play(g, l);
    assert.equal(isOver(g), true);
    assert.equal(score(g, 1) + score(g, 2), 4);
  });
});

describe('computer', () => {
  it('takes a box when it can', () => {
    let g = newGame(3);
    const [top, bottom, left, right] = boxSides(3, 1, 1);
    for (const l of [top, bottom, left]) g = { ...play(g, l), turn: 2 };
    assert.equal(computerMove(g), right);
  });
  it('avoids drawing the third side of a box when a safe line exists', () => {
    let g = newGame(4);
    const [top, , left] = boxSides(4, 0, 0);
    g = play(play(g, top), left); // box 0 now has two sides
    const [, bottom, , right] = boxSides(4, 0, 0);
    for (let i = 0; i < 30; i++) assert.ok(!([bottom, right]).includes(computerMove(g, seededRandom(i))));
  });
});

describe('tapping the board', () => {
  it('picks the nearest side of the box that was tapped', () => {
    const g = newGame(7);
    assert.equal(nearestLine(7, g.lines, 2.5, 3.1), hLine(7, 3, 2)); // just under the middle of a top side
    assert.equal(nearestLine(7, g.lines, 2.5, 3.9), hLine(7, 4, 2)); // near the bottom side
    assert.equal(nearestLine(7, g.lines, 2.1, 3.5), vLine(7, 3, 2)); // near the left side
    assert.equal(nearestLine(7, g.lines, 2.9, 3.5), vLine(7, 3, 3)); // near the right side
  });
  it('skips drawn lines and picks the next nearest', () => {
    let g = newGame(4);
    g = play(g, hLine(4, 1, 1));
    assert.notEqual(nearestLine(4, g.lines, 1.5, 1.1), hLine(4, 1, 1));
  });
  it('ignores a tap far from any free line', () => {
    const g = newGame(4);
    assert.equal(nearestLine(4, g.lines, 9, 9), -1);
  });
  it('gives each side of a box a quarter of the box', () => {
    const g = newGame(7);
    const counts = {};
    for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) {
      // sample points offset so none sits exactly on a diagonal, where two sides are equally near
      const l = nearestLine(7, g.lines, 3 + (i + 0.3) / 20, 3 + (j + 0.6) / 20);
      counts[l] = (counts[l] || 0) + 1;
    }
    const sizes = Object.values(counts);
    assert.equal(sizes.length, 4);
    assert.ok(sizes.every((c) => c >= 90 && c <= 110), `each side gets about a quarter: ${sizes}`);
  });
});

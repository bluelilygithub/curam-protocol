// node client/src/pages/games/dotsAndBoxes/dotsAndBoxesLogic.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { seededRandom } from '../rng.mjs';
import { boxesOfLine, boxSides, computerMove, hLine, isOver, lineCount, newGame, play, score, vLine } from './dotsAndBoxesLogic.mjs';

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

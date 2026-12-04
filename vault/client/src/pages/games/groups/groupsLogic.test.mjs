// node client/src/pages/games/groups/groupsLogic.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const puzzles = JSON.parse(readFileSync(new URL('./puzzles.json', import.meta.url), 'utf8'));
import { checkGuess, sameGuess, validatePuzzle } from './groupsLogic.mjs';

const p = puzzles[0] ;

describe('checkGuess', () => {
  it('matches a full group', () => {
    assert.deepEqual(checkGuess(p, ['GRAPE', 'APPLE', 'CHERRY', 'BANANA']), { group: 0 });
  });
  it('says when a guess is one away', () => {
    assert.deepEqual(checkGuess(p, ['APPLE', 'BANANA', 'CHERRY', 'NAVY']), { oneAway: true });
    assert.deepEqual(checkGuess(p, ['APPLE', 'BANANA', 'NAVY', 'TEAL']), { oneAway: false });
  });
  it('treats the same words in any order as the same guess', () => {
    assert.equal(sameGuess(['A', 'B', 'C', 'D'], ['D', 'C', 'B', 'A']), true);
    assert.equal(sameGuess(['A', 'B', 'C', 'D'], ['A', 'B', 'C', 'E']), false);
  });
});

describe('puzzles.json', () => {
  it('has at least 30 puzzles', () => assert.ok(puzzles.length >= 30));
  it('every puzzle is well formed', () => {
    assert.deepEqual((puzzles ).flatMap(validatePuzzle), []);
  });
  it('ids are unique', () => assert.equal(new Set(puzzles.map((x) => x.id)).size, puzzles.length));
  it('catches a broken puzzle', () => {
    const bad = { id: 99, groups: [p.groups[0], p.groups[0], p.groups[1], p.groups[2]] };
    assert.ok(validatePuzzle(bad).length > 0);
  });
});

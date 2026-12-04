// node client/src/pages/games/fiveLetters/fiveLettersLogic.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dailyAnswer, isValidGuess, keyStates, scoreGuess } from './fiveLettersLogic.mjs';

describe('scoreGuess', () => {
  it('marks right spot, wrong spot and absent letters', () => {
    assert.deepEqual(scoreGuess('crane', 'react'), ['near', 'near', 'good', 'miss', 'near']);
  });
  it('does not over-count repeated letters', () => {
    // answer has one "l", used by the green one, so the first l is grey
    assert.deepEqual(scoreGuess('llama', 'plant'), ['miss', 'good', 'good', 'miss', 'miss']);
    // a green "e" uses up the only e, so the earlier e is grey
    assert.deepEqual(scoreGuess('geese', 'those'), ['miss', 'miss', 'miss', 'good', 'good']);
  });
  it('is all green for the answer', () => {
    assert.equal(scoreGuess('apple', 'apple').every((s) => s === 'good'), true);
  });
});

describe('keyStates', () => {
  it('keeps the best state per letter', () => {
    const s = keyStates(['lever', 'eerie'], 'there');
    assert.equal(s.e, 'good');
    assert.equal(s.l, 'miss');
    assert.equal(s.r, 'near');
  });
});

describe('word lists', () => {
  const answers = readFileSync(new URL('../wordLists/answers5.txt', import.meta.url), 'utf8').split('\n');
  const guesses = new Set(readFileSync(new URL('../wordLists/guesses5.txt', import.meta.url), 'utf8').split('\n'));
  it('accepts real words and rejects junk', () => {
    assert.equal(isValidGuess('crane', guesses), true);
    assert.equal(isValidGuess('xqzzv', guesses), false);
    assert.equal(isValidGuess('cran', guesses), false);
  });
  it('uses Australian spellings', () => {
    assert.equal(guesses.has('colour'), false); // 6 letters, sanity check of the list shape
    assert.equal(guesses.has('odour'), true);
    assert.equal(guesses.has('humor'), false);
  });
  it('every answer is an accepted guess', () => {
    assert.equal(answers.every((a) => guesses.has(a)), true);
  });
  it('gives the same daily word for a date and changes day to day', () => {
    assert.equal(dailyAnswer(answers, '2026-12-04'), dailyAnswer(answers, '2026-12-04'));
    assert.notEqual(dailyAnswer(answers, '2026-12-04'), dailyAnswer(answers, '2026-12-05'));
  });
});

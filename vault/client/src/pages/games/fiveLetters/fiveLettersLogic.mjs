import { dayNumber, seededRandom, shuffle } from '../rng.mjs';

export const WORD_LENGTH = 5;
export const MAX_GUESSES = 6;

/** Colours a guess. Repeated letters only count as many times as they appear in the answer. */
export function scoreGuess(guess, answer) {
  const result = Array(guess.length).fill('miss');
  const left = {};
  for (let i = 0; i < answer.length; i++) {
    if (guess[i] === answer[i]) result[i] = 'good';
    else left[answer[i]] = (left[answer[i]] ?? 0) + 1;
  }
  for (let i = 0; i < guess.length; i++) {
    if (result[i] !== 'good' && left[guess[i]]) {
      result[i] = 'near';
      left[guess[i]]--;
    }
  }
  return result;
}

/** The daily word: the same on every device for a date. Answers are walked in a fixed shuffled order. */
export function dailyAnswer(answers, dateKey) {
  const order = shuffle(answers, seededRandom(20250101));
  const n = dayNumber(dateKey);
  return order[((n % order.length) + order.length) % order.length];
}

/** Best known state of each letter for the on-screen keyboard (green beats yellow beats grey). */
export function keyStates(guesses, answer) {
  const rank = { miss: 0, near: 1, good: 2 };
  const states = {};
  for (const g of guesses) {
    scoreGuess(g, answer).forEach((s, i) => {
      const prev = states[g[i]];
      if (!prev || rank[s] > rank[prev]) states[g[i]] = s;
    });
  }
  return states;
}

export const isValidGuess = (guess, valid) =>
  guess.length === WORD_LENGTH && valid.has(guess);

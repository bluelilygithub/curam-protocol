import { shuffle } from '../rng.mjs';

const mask = (word) => {
  let m = 0;
  for (const ch of word) m |= 1 << (ch.charCodeAt(0) - 97);
  return m;
};
const bits = (m) => { let n = 0; while (m) { m &= m - 1; n++; } return n; };

export const MIN_ANSWERS = 20;
export const MAX_ANSWERS = 60;

/**
 * Builds a puzzle from a common-word list: pick a word with exactly 7 different letters (no S, which would
 * let plurals flood the list), then a centre letter that gives 20-60 answers.
 */
export function generatePuzzle(commonWords, rand = Math.random) {
  const usable = commonWords.filter((w) => w.length >= 4 && !w.includes('s')).map((w) => ({ w, m: mask(w) }))
    .filter((x) => bits(x.m) <= 7);
  const pangrams = shuffle(usable.filter((x) => bits(x.m) === 7), rand);
  for (const p of pangrams.slice(0, 400)) {
    const fits = usable.filter((x) => (x.m & ~p.m) === 0);
    for (const centre of shuffle([...new Set(p.w)], rand)) {
      const c = mask(centre);
      const answers = fits.filter((x) => x.m & c).map((x) => x.w);
      if (answers.length >= MIN_ANSWERS && answers.length <= MAX_ANSWERS) {
        return { centre, letters: [...new Set(p.w)].filter((l) => l !== centre).sort(), answers: answers.sort() };
      }
    }
  }
  return null;
}

export const isPangram = (word, p) => [p.centre, ...p.letters].every((l) => word.includes(l));

/** 4-letter words score 1, longer words score their length, pangrams get 7 extra. */
export const scoreWord = (word, p) =>
  (word.length === 4 ? 1 : word.length) + (isPangram(word, p) ? 7 : 0);

export const maxScore = (p) => p.answers.reduce((s, w) => s + scoreWord(w, p), 0);

export const RANKS = [
  ['Beginner', 0], ['Good start', 0.02], ['Moving up', 0.05], ['Good', 0.08], ['Solid', 0.15],
  ['Nice', 0.25], ['Great', 0.4], ['Amazing', 0.5], ['Genius', 0.7],
];

export function rank(score, max) {
  let i = 0;
  while (i + 1 < RANKS.length && score >= Math.round(RANKS[i + 1][1] * max)) i++;
  return { index: i, name: RANKS[i][0], next: RANKS[i + 1] ? Math.round(RANKS[i + 1][1] * max) : null };
}

/** Why a word is rejected, or null if it is a new valid answer. */
export function checkWord(word, p, found) {
  if (word.length < 4) return 'Too short';
  if (!word.includes(p.centre)) return 'Missing centre letter';
  if ([...word].some((l) => l !== p.centre && !p.letters.includes(l))) return 'Bad letters';
  if (found.includes(word)) return 'Already found';
  if (!p.answers.includes(word)) return 'Not in word list';
  return null;
}

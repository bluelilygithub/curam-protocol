import { shuffle } from '../rng.mjs';

export const SIZE = 4;
export const GAME_SECONDS = 180;

// The classic 16-dice set. "Q" is printed as "Qu" and counts as two letters.
export const DICE = [
  'AAEEGN', 'ABBJOO', 'ACHOPS', 'AFFKPS', 'AOOTTW', 'CIMOTU', 'DEILRX', 'DELRVY',
  'DISTTY', 'EEGHNW', 'EEINSU', 'EHRTVW', 'EIOSST', 'ELRTTY', 'HIMNQU', 'HLNNRZ',
];

/** Rolls the dice into a grid of 16 lowercase faces ("qu" for Q). */
export function rollGrid(rand = Math.random) {
  return shuffle(DICE, rand).map((die) => {
    const face = die[Math.floor(rand() * 6)].toLowerCase();
    return face === 'q' ? 'qu' : face;
  });
}

export function isAdjacent(a, b) {
  const dr = Math.abs(Math.floor(a / SIZE) - Math.floor(b / SIZE));
  const dc = Math.abs((a % SIZE) - (b % SIZE));
  return a !== b && dr <= 1 && dc <= 1;
}

/** A path is valid when no tile repeats and each tile touches the previous one (diagonals count). */
export function isValidPath(path) {
  return new Set(path).size === path.length && path.every((t, i) => i === 0 || isAdjacent(path[i - 1], t));
}

export const wordFromPath = (grid, path) => path.map((i) => grid[i]).join('');

/** Points by word length: 3-4 letters 1, 5 → 2, 6 → 3, 7 → 5, 8+ → 11. */
export function scoreWord(word) {
  const n = word.length;
  return n < 3 ? 0 : n <= 4 ? 1 : n === 5 ? 2 : n === 6 ? 3 : n === 7 ? 5 : 11;
}

/** Finds a way to trace `word` on the grid, or null. Used for typed words and to highlight them. */
export function findPath(grid, word) {
  const walk = (pos, path, rest) => {
    const face = grid[pos];
    if (!rest.startsWith(face)) return null;
    const next = [...path, pos];
    const left = rest.slice(face.length);
    if (!left) return next;
    for (let n = 0; n < grid.length; n++) {
      if (isAdjacent(pos, n) && !next.includes(n)) {
        const found = walk(n, next, left);
        if (found) return found;
      }
    }
    return null;
  };
  for (let i = 0; i < grid.length; i++) {
    const p = walk(i, [], word);
    if (p) return p;
  }
  return null;
}

/** Every word in `sortedWords` (alphabetical) that can be traced on the grid, 3+ letters. */
export function solve(grid, sortedWords) {
  const hasPrefix = (p) => {
    let lo = 0, hi = sortedWords.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sortedWords[mid] < p) lo = mid + 1; else hi = mid; }
    return lo < sortedWords.length && sortedWords[lo].startsWith(p) ? sortedWords[lo] === p ? 2 : 1 : 0;
  };
  const found = new Set();
  const walk = (pos, used, word) => {
    const w = word + grid[pos];
    const hit = hasPrefix(w);
    if (!hit) return;
    if (w.length >= 3 && hit === 2) found.add(w);
    used.add(pos);
    for (let n = 0; n < grid.length; n++) if (!used.has(n) && isAdjacent(pos, n)) walk(n, used, w);
    used.delete(pos);
  };
  for (let i = 0; i < grid.length; i++) walk(i, new Set(), '');
  return found;
}

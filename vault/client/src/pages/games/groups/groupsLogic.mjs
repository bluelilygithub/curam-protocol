export const MAX_MISTAKES = 4;

/** Checks a selection of 4 words. Returns the matching group index, or how close it came. */
export function checkGuess(puzzle, selection) {
  const best = puzzle.groups.map((g) => selection.filter((w) => g.words.includes(w)).length);
  const group = best.indexOf(4);
  return group >= 0 ? { group } : { oneAway: Math.max(...best) === 3 };
}

/** Problems with a puzzle file entry, so new hand-written puzzles can be checked. Empty means OK. */
export function validatePuzzle(p) {
  const errors = [];
  if (p.groups.length !== 4) errors.push(`puzzle ${p.id}: needs 4 groups`);
  const words = p.groups.flatMap((g) => g.words);
  if (p.groups.some((g) => g.words.length !== 4)) errors.push(`puzzle ${p.id}: each group needs 4 words`);
  if (new Set(words).size !== words.length) errors.push(`puzzle ${p.id}: a word appears twice`);
  if ([...p.groups.map((g) => g.level)].sort().join() !== '0,1,2,3') errors.push(`puzzle ${p.id}: levels must be 0,1,2,3`);
  return errors;
}

export const sameGuess = (a, b) => a.length === b.length && a.every((w) => b.includes(w));

// Word lists (wordLists/*.txt, built from SCOWL by wordLists/buildWords.mjs) are loaded only when a word game needs them, so the rest of Vault
// stays fast. The large dictionary is about 720 KB (200 KB compressed).
const split = (text) => text.split('\n').map((w) => w.trim()).filter(Boolean);
const cache = new Map();
const get = (name, loader) => {
  if (!cache.has(name)) cache.set(name, loader().then((m) => split(m.default)));
  return cache.get(name);
};

export const loadAnswers5 = () => get('answers5', () => import('./wordLists/answers5.txt?raw'));
export const loadGuesses5 = () => get('guesses5', () => import('./wordLists/guesses5.txt?raw'));
/** Common words (SCOWL size 35 and below): Word Hive answers and Letter Grid "missed words". */
export const loadCommon = () => get('common', () => import('./wordLists/common.txt?raw'));
/** Larger dictionary (size 60 and below): accepts a player's word in Letter Grid. */
export const loadDict = () => get('dict', () => import('./wordLists/dict.txt?raw'));

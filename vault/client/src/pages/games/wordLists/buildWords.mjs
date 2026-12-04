// Builds the game word lists from SCOWL (npm "wordlist-english"), Australian spelling variant.
// Output: the .txt lists beside this file (one word per line, committed). Vault does not install the word package, so run:
//   npm install --no-save wordlist-english && node client/src/pages/games/wordLists/buildWords.mjs
// (--no-save leaves package.json alone, so the deploy stays fast; see docs/deploy-speed.md).
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const load = (kind, size) => require(`wordlist-english/${kind}-words-${size}.json`);
// "english" holds words common to all spellings; "australian" adds the AU/UK spellings (colour, centre).
const upTo = (max) => [10, 20, 35, 40, 50, 55, 60, 70].filter((s) => s <= max)
  .flatMap((s) => [...load('english', s), ...load('australian', s)]);

const block = readFileSync(new URL('./blocklist.txt', import.meta.url), 'utf8')
  .split('\n').map((l) => l.trim().toLowerCase()).filter((l) => l && !l.startsWith('#'));
const exact = new Set(block.filter((b) => !b.startsWith('*')));
const parts = block.filter((b) => b.startsWith('*')).map((b) => b.slice(1));
const clean = (w) => /^[a-z]+$/.test(w) && !exact.has(w) && !parts.some((p) => w.includes(p));

const list = (max, test) => [...new Set(upTo(max).filter((w) => clean(w) && test(w)))].sort();
const write = (name, words) => {
  writeFileSync(new URL(`./${name}.txt`, import.meta.url), words.join('\n'));
  console.log(name, words.length);
};

const known = new Set(list(35, () => true));
// Plurals and past tenses (dined, hided) make poor answers when the base word exists.
const isInflected = (w) => (w.endsWith('s') && !w.endsWith('ss')) ||
  (w.endsWith('ed') && (known.has(w.slice(0, -1)) || known.has(w.slice(0, -2))));
write('answers5', list(20, (w) => w.length === 5 && !isInflected(w)));
write('guesses5', list(70, (w) => w.length === 5));
write('common', list(35, (w) => w.length >= 3 && w.length <= 16));
write('dict', list(60, (w) => w.length >= 3 && w.length <= 16));

'use strict';

// node server/services/designLifter/copyOverlap.test.js
const assert = require('assert');
const { checkCopy, replaceBrand, brandOf } = require('./copyOverlap');

let failed = 0;
const test = (name, fn) => { try { fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${e.message}`); } };

const samples = [{ kind: 'headline', text: 'We build beautiful gardens that grow with your family for years' }, { kind: 'button', text: 'Contact us today' }];
const page = (body) => `<html><head><title>Acme Plumbing</title><meta name="description" content="acmeplumbing"></head><body>${body}</body></html>`;

test('a shared 6-word run is caught, across tags and punctuation', () => {
  const r = checkCopy(page('<h1>We build <em>beautiful</em> gardens, that grow with you.</h1>'), { samples });
  assert.deepStrictEqual(r.phrases, ['we build beautiful gardens that grow', 'build beautiful gardens that grow with']);
});

test('no false hit on a common short phrase', () => {
  const r = checkCopy(page('<p>Ready to start? Contact us today for a free quote.</p>'), { samples });
  assert.deepStrictEqual(r.phrases, []);
});

test('the brand name is always caught as a whole word, in text only', () => {
  const brand = brandOf('https://www.acmeplumbing.com.au/about');
  assert.strictEqual(brand, 'acmeplumbing');
  assert.strictEqual(checkCopy(page('<p>Better than AcmePlumbing.</p>'), { brand }).brand, true);
  assert.strictEqual(checkCopy(page('<p>Plumbing done well.</p>'), { brand }).brand, false, 'the title and meta in <head> do not count');
});

test('short or odd domains give no brand', () => {
  assert.strictEqual(brandOf('https://abc.com/'), null);
  assert.strictEqual(brandOf('not a url'), null);
});

test('replaceBrand changes the visible text only', () => {
  const out = replaceBrand(page('<a href="https://acmeplumbing.com.au">AcmePlumbing rocks</a>'), 'acmeplumbing', 'Bright Pipes');
  assert.ok(out.includes('>Bright Pipes rocks<'));
  assert.ok(out.includes('href="https://acmeplumbing.com.au"'));
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');

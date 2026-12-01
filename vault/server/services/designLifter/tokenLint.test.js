'use strict';

// node server/services/designLifter/tokenLint.test.js
const assert = require('assert');
const { lintTokens, LIMIT } = require('./tokenLint');

let failed = 0;
const test = (name, fn) => { try { fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${e.message}`); } };

const page = (css, body = '') => `<html><head><style>${css}</style></head><body>${body}</body></html>`;

test('a page on tokens only has no raw values', () => {
  const r = lintTokens(page(`body { color: var(--color-text); padding: var(--space-4) 0; border-bottom: 1px solid var(--color-border); margin: 0; }
    @media (min-width: 768px) { .grid { grid-template-columns: repeat(3, 1fr); gap: var(--space-5); } }
    .card { box-shadow: var(--shadow-md, 0 4px 16px rgba(0,0,0,.1)); width: 100%; }`));
  assert.deepStrictEqual(r, { count: 0, values: [] });
});

test('raw colours and lengths are counted, in style blocks and attributes', () => {
  const r = lintTokens(page('.hero { background: #0f5c4a; color: rgb(255, 255, 255); padding: 48px 24px; font-size: 3.5rem; }', '<p style="margin-top: 12px; color: #333">x</p>'));
  assert.strictEqual(r.count, 7);
  assert.ok(r.values.includes('#0f5c4a') && r.values.includes('48px') && r.values.includes('3.5rem') && r.values.includes('12px'));
});

test('the threshold starts at 5', () => assert.strictEqual(LIMIT, 5));

test('media conditions, hairlines, comments and zero are not counted', () => {
  assert.strictEqual(lintTokens(page('/* #ff0000 12px */ @media (max-width: 900px) { a { outline: 2px solid var(--color-primary); top: 0px; } }')).count, 0);
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');

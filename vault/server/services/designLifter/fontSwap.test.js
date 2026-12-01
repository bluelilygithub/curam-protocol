'use strict';

// node server/services/designLifter/fontSwap.test.js
const assert = require('assert');
const { swapFonts } = require('./fontSwap');

let failed = 0;
const test = async (name, fn) => { try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${e.message}`); } };

const families = ['Inter', 'Fraunces', 'Newsreader', 'Source Serif 4', 'Roboto', 'DM Sans'].concat(Array.from({ length: 200 }, (_, i) => `Filler ${i}`)).map((family) => ({ family, category: 'Sans Serif' }));
const tokensWith = (heading, body, kinds = ['serif', 'sans']) => ({ typography: { fonts: { heading: { family: heading, kind: kinds[0], fallback: 'x' }, body: { family: body, kind: kinds[1], fallback: 'y' } } } });
const deps = (reply, calls = []) => ({
  getCatalog: async () => ({ families }),
  getModelsForUser: async () => ({ light: 'light-model', standard: 'std' }),
  logUsage: () => {},
  callModel: async (model, prompt) => { calls.push({ model, prompt }); return { text: JSON.stringify(reply), inputTokens: 10, outputTokens: 10 }; },
});

(async () => {
  await test('Google families are kept, with no model call', async () => {
    const calls = [];
    const r = await swapFonts(tokensWith('fraunces', 'Inter'), { userId: 1 }, deps({}, calls));
    assert.strictEqual(r.swaps.length, 0);
    assert.strictEqual(r.tokens.typography.fonts.heading.family, 'Fraunces'); // proper capitals from the catalogue
    assert.strictEqual(calls.length, 0);
  });

  await test('a non-Google family is swapped; candidates not in the catalogue are dropped', async () => {
    const calls = [];
    const r = await swapFonts(tokensWith('GT Super', 'Inter'), { userId: 1 }, deps({ heading: { candidates: ['Made Up Serif', 'Newsreader', 'Fraunces'], reason: 'High-contrast display serif.' } }, calls));
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].model, 'light-model');
    assert.deepStrictEqual(r.swaps, [{ role: 'heading', from: 'GT Super', to: 'Newsreader', alternatives: ['Fraunces'], reason: 'High-contrast display serif.' }]);
    assert.strictEqual(r.tokens.typography.fonts.heading.swappedFrom, 'GT Super');
  });

  await test('no surviving candidate: the plain default for its kind', async () => {
    const r = await swapFonts(tokensWith('GT Super', 'Inter'), { userId: 1 }, deps({ heading: { candidates: ['Nope'], reason: 'x' } }));
    assert.strictEqual(r.swaps[0].to, 'Source Serif 4');
  });

  await test('system fonts swap without a model call', async () => {
    const calls = [];
    const r = await swapFonts(tokensWith('Inter', 'Helvetica Neue'), { userId: 1 }, deps({}, calls));
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(r.swaps[0].to, 'Inter');
  });

  await test('a failed model call still swaps to the default', async () => {
    const d = deps({});
    d.callModel = async () => { throw new Error('down'); };
    const r = await swapFonts(tokensWith('Söhne', 'Söhne', ['sans', 'sans']), { userId: 1 }, d);
    assert.strictEqual(r.tokens.typography.fonts.heading.family, 'Inter');
    assert.strictEqual(r.tokens.typography.fonts.body.family, 'Inter');
  });

  await test('self-hosted face names are tidied before the catalogue check', async () => {
    const calls = [];
    const r = await swapFonts(tokensWith('Fraunces-Regular', 'DMSansMedium'), { userId: 1 }, deps({}, calls));
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(r.tokens.typography.fonts.heading.family, 'Fraunces');
    assert.strictEqual(r.tokens.typography.fonts.body.family, 'DM Sans');
  });

  await test('without the catalogue the built-in list is used', async () => {
    const d = deps({});
    d.getCatalog = async () => { throw new Error('no python'); };
    const r = await swapFonts(tokensWith('Fraunces', 'Inter'), { userId: 1 }, d);
    assert.strictEqual(r.catalogue, 'builtin');
    assert.strictEqual(r.swaps.length, 0);
  });

  if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
  console.log('\nall passed');
})();

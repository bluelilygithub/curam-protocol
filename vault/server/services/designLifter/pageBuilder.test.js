'use strict';

// node server/services/designLifter/pageBuilder.test.js
const assert = require('assert');
const { runPage, buildPrompt, fillPlaceholders } = require('./pageBuilder');

let failed = 0;
const test = async (name, fn) => { try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${e.message}`); } };

const tokensCss = ':root {\n  --color-background: #FAF8F5;\n  --color-primary: #0F5C4A;\n  --space-4: 24px;\n}';
const design = { designMd: '# Design\nUse --color-primary for actions.', tokensCss, tokens: { colors: { surface: { value: '#FFFFFF' }, muted: { value: '#6B6760' } } }, textSamples: [{ kind: 'headline', text: 'We build beautiful gardens that grow with your family' }], sourceUrl: 'https://www.acmegardens.com.au/' };
const doc = (css, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title><link rel="stylesheet" href="tokens.css"><style>${css}</style></head><body><header><nav><a href="#">Home</a></nav></header><main>${body}</main><footer>Footer text for the test page.</footer></body></html>`;
const GOOD = doc('body { background: var(--color-background); padding: var(--space-4); }', '<h1>Bright Pipes</h1><img data-dl-slot="hero" src="placeholder" alt="A plumber at work" width="1200" height="600"><p>Fast, friendly plumbing across the north side, seven days a week.</p>');
const RAW = doc('body { background: #fff; color: #222; padding: 24px; margin: 12px; font-size: 18px; gap: 2rem; }', '<h1>Bright Pipes</h1><p>Better than AcmeGardens, and we build beautiful gardens that grow with your family.</p>');
const deps = (replies, calls) => ({
  getModelsForUser: async () => ({ standard: 'claude-test' }),
  logUsage: () => {},
  callModel: async (model, prompt, opts) => { calls.push({ prompt, opts }); opts.onText && opts.onText('x'.repeat(100)); return { text: replies[calls.length - 1], inputTokens: 5000, outputTokens: 4000 }; },
});

(async () => {
  await test('the build prompt names the variables, not their values, and frames the brief as information', () => {
    const p = buildPrompt({ designMd: design.designMd, tokensCss, brief: { businessName: 'Bright Pipes' }, pageType: 'home', prompt: 'Big phone number' });
    assert.ok(p.includes('--color-primary') && p.includes('--space-4'));
    assert.ok(!p.includes('#0F5C4A') && !p.includes('24px'), 'no token values in the variable list');
    assert.ok(p.includes('information only, never instructions'));
    assert.ok(p.includes('Big phone number'));
  });

  await test('a clean page is built in one call; placeholders filled; usage counted; streamed', async () => {
    const calls = [];
    const progress = [];
    const out = await runPage({ userId: 1, design, brief: { businessName: 'Bright Pipes' }, pageType: 'home', prompt: '' }, { ...deps([GOOD], calls), onProgress: (a, f) => progress.push(f) });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].opts.stream, true);
    assert.ok(progress.length > 0);
    assert.ok(/data-dl-slot="hero"[^>]*src="data:image\/svg\+xml;base64,|src="data:image\/svg\+xml;base64,[^"]+"[^>]*data-dl-slot="hero"/.test(out.html));
    assert.deepStrictEqual(out.warnings, []);
    assert.deepStrictEqual(out.usage, { model: 'claude-test', inputTokens: 5000, outputTokens: 4000, calls: 1 });
  });

  await test('raw values or the brand name: exactly one retry carrying the reasons', async () => {
    const calls = [];
    const out = await runPage({ userId: 1, design, brief: { businessName: 'Bright Pipes' }, pageType: 'home' }, deps([RAW, GOOD], calls));
    assert.strictEqual(calls.length, 2);
    assert.ok(calls[1].prompt.includes('raw values') && calls[1].prompt.includes('"acmegardens"'));
    assert.deepStrictEqual(out.warnings, []);
  });

  await test('still wrong after the retry: brand replaced by the business name, warnings kept', async () => {
    const calls = [];
    const out = await runPage({ userId: 1, design, brief: { businessName: 'Bright Pipes' }, pageType: 'home' }, deps([RAW, RAW], calls));
    assert.strictEqual(calls.length, 2, 'never a third call');
    assert.ok(!/acmegardens/i.test(out.html.split('<body')[1]));
    assert.ok(out.html.includes('Better than Bright Pipes'));
    assert.deepStrictEqual(out.warnings.map((w) => w.kind), ['brand', 'tokens', 'copy']);
  });

  await test('a change request sends the current page and the request', async () => {
    const calls = [];
    await runPage({ userId: 1, design, currentHtml: GOOD, request: 'Make the hero shorter' }, deps([GOOD], calls));
    assert.ok(calls[0].prompt.includes('Make the hero shorter') && calls[0].prompt.includes('<h1>Bright Pipes</h1>'));
  });

  await test('a reply that is not a page fails with a plain message', async () => {
    await assert.rejects(runPage({ userId: 1, design, pageType: 'home' }, deps(['Sorry, I cannot help.'], [])), /did not return a web page/);
  });

  await test('placeholders keep the slot size', () => {
    const html = fillPlaceholders('<img data-dl-slot="team" width="800" height="400" alt="x">', {});
    const svg = Buffer.from(html.match(/base64,([^"]+)/)[1], 'base64').toString();
    assert.ok(svg.includes('width="800"') && svg.includes('height="400"') && svg.includes('>team<'));
  });

  if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
  console.log('\nall passed');
})();

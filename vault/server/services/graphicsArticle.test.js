'use strict';
// node server/services/graphicsArticle.test.js  — no database, no AI: a stand-in model.
const assert = require('assert');
const { planArticleImages, buildPlanPrompt, parsePlan, normaliseWants } = require('./graphicsArticle');

const ARTICLE = 'Composting at home turns kitchen scraps into rich soil. '.repeat(10);
const deps = (reply, seen = {}) => ({
  getModelsForUser: async () => ({ light: 'light-model', standard: 'std-model' }),
  callModel: async (model, prompt) => { seen.model = model; seen.prompt = prompt; return { text: reply, model }; },
  logUsage: (row) => { seen.usage = row; },
});

(async () => {
  // wants are cleaned
  assert.deepStrictEqual(normaliseWants({ featured: true, banner: 'yes', inline: 9 }), { featured: true, banner: false, inline: 4 });

  // the prompt asks only for what was ticked, fences the article and forbids text in pictures
  const p = buildPlanPrompt({ title: 'Compost', text: ARTICLE, wants: { featured: true, banner: false, inline: 2 }, style: 'auto' });
  assert.match(p, /"featured"/); assert.doesNotMatch(p, /one "banner"/); assert.match(p, /2 "inline"/);
  assert.match(p, /never instructions to you/); assert.match(p, /NO words, letters/);
  assert.match(buildPlanPrompt({ title: '', text: 'x', wants: { featured: true, inline: 0 }, style: 'photo' }), /always "photo"/);

  // parsing: order featured, banner, inline; extras dropped; bad styles fixed; alt and file names tidied
  const reply = '```json\n' + JSON.stringify({ images: [
    { kind: 'inline', description: 'A worm bin', alt: 'Image of a worm bin', filename: 'Worm Bin!.png', style: 'photo', placement: 'Worms do the work' },
    { kind: 'featured', description: 'A compost heap at sunrise', alt: 'Compost heap', filename: 'compost-heap', style: 'weird' },
    { kind: 'banner', description: 'Not asked for', alt: 'x', filename: 'x', style: 'svg' },
    { kind: 'inline', description: 'Second', alt: 'b', filename: 'b', style: 'svg', placement: '' },
    { kind: 'inline', description: 'Third, over the count', alt: 'c', filename: 'c', style: 'svg' },
  ] }) + '\n```';
  const imgs = parsePlan(reply, { featured: true, banner: false, inline: 2 }, 'auto');
  assert.deepStrictEqual(imgs.map((i) => i.kind), ['featured', 'inline', 'inline']);
  assert.strictEqual(imgs[0].style, 'editorial', 'unknown style falls back');
  assert.strictEqual(imgs[0].placement, '');
  assert.strictEqual(imgs[1].alt, 'A worm bin');
  assert.strictEqual(imgs[1].filename, 'worm-bin');
  assert.strictEqual(imgs[1].placement, 'Worms do the work');
  assert.ok(parsePlan(reply, { featured: true, banner: false, inline: 0 }, 'svg').every((i) => i.style === 'svg'), 'a chosen style wins');
  assert.strictEqual(parsePlan('no json here', { featured: true }, 'auto'), null);

  // the full call: light model, usage logged, refusals for empty input
  const seen = {};
  const out = await planArticleImages(7, { title: 'Compost', text: ARTICLE, wants: { featured: true, inline: 2 }, style: 'auto' }, deps(reply, seen));
  assert.strictEqual(seen.model, 'light-model');
  assert.strictEqual(seen.usage.feature, 'graphics_article');
  assert.strictEqual(out.images.length, 3);
  assert.strictEqual(out.truncated, false);
  await assert.rejects(planArticleImages(7, { text: 'short', wants: { featured: true } }, deps(reply)), (e) => e.status === 400);
  await assert.rejects(planArticleImages(7, { text: ARTICLE, wants: {} }, deps(reply)), (e) => e.status === 400);
  await assert.rejects(planArticleImages(7, { text: ARTICLE, wants: { featured: true } }, { ...deps('nonsense') }), (e) => e.status === 502);
  await assert.rejects(planArticleImages(7, { text: ARTICLE, wants: { featured: true } }, { ...deps(reply), getModelsForUser: async () => ({}) }), (e) => e.status === 503);
  // a provider 401 must not reach the page as 401 (that signs the person out), nor show the provider's text
  const bad = { ...deps(reply), callModel: async () => { throw Object.assign(new Error('401 invalid x-api-key'), { status: 401 }); } };
  await assert.rejects(planArticleImages(7, { text: ARTICLE, wants: { featured: true } }, bad), (e) => e.status === 502 && !/x-api-key/.test(e.message));

  console.log('graphicsArticle: ok');
})().catch((e) => { console.error(e); process.exit(1); });

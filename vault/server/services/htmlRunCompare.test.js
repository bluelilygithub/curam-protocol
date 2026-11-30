'use strict';

// node server/services/htmlRunCompare.test.js   (Page speed "What changed": cause detail, page-source summary and diff, run comparison). No database.

const assert = require('assert');
const { causeData } = require('./htmlLighthouse');
const { summariseSource, diffSource, assetKey } = require('./htmlPageSource');
const { compareRuns, worstDrop, compareForPrompt, urlKey } = require('./htmlRunCompare');

// ── causeData: Lighthouse 11 shape (phases in largest-contentful-paint-element) and 12 shape (lcp-breakdown-insight) ──
function lhr({ lcpBytes = 120000, phases, insight = false, lazy = false, thirdParty = [], bootup = [], shifts = [], server = 200 }) {
  const lcpNode = { type: 'node', selector: 'main > img.hero', nodeLabel: 'Hero', snippet: '<img class="hero" src="/img/hero.jpg">' };
  const phaseRows = Object.entries(phases).map(([phase, timing]) => ({ phase, timing }));
  const audits = {
    'network-requests': { details: { items: [
      { url: 'https://site.test/', resourceType: 'Document', transferSize: 30000 },
      { url: 'https://site.test/img/hero.jpg?v=2', resourceType: 'Image', transferSize: lcpBytes },
      { url: 'https://site.test/assets/app.1a2b3c4d.js', resourceType: 'Script', transferSize: 90000 },
      ...thirdParty.map((t) => ({ url: t.url, resourceType: 'Script', transferSize: t.bytes, entity: t.entity })),
    ] } },
    'resource-summary': { details: { items: [{ resourceType: 'total', requestCount: 3 + thirdParty.length, transferSize: 240000 + lcpBytes }] } },
    'third-party-summary': { details: { items: thirdParty.map((t) => ({ entity: { text: t.entity }, transferSize: t.bytes, blockingTime: t.blocking, mainThreadTime: t.blocking })) } },
    'bootup-time': { numericValue: 500, details: { items: bootup } },
    'mainthread-work-breakdown': { numericValue: 1200, details: { items: [{ group: 'scriptEvaluation', groupLabel: 'Script Evaluation', duration: 600 }] } },
    'server-response-time': { numericValue: server },
    'total-byte-weight': { numericValue: 240000 + lcpBytes },
    'lcp-lazy-loaded': { score: lazy ? 0 : 1 },
    'layout-shifts': { details: { items: shifts.map(([selector, score]) => ({ node: { selector, nodeLabel: selector }, score })) } },
  };
  if (insight) {
    audits['lcp-breakdown-insight'] = { details: { type: 'list', items: [
      { type: 'table', items: Object.entries(phases).map(([k, v]) => ({ subpart: k, duration: v })) },
      { type: 'node', ...lcpNode },
    ] } };
  } else {
    audits['largest-contentful-paint-element'] = { details: { type: 'list', items: [
      { type: 'table', items: [{ node: lcpNode }] },
      { type: 'table', items: phaseRows },
    ] } };
  }
  return { audits, finalDisplayedUrl: 'https://site.test/' };
}

const c11 = causeData(lhr({ phases: { TTFB: 300, 'Load Delay': 100, 'Load Time': 400, 'Render Delay': 200 } }));
assert.deepStrictEqual(c11.lcp.phases, { ttfb: 300, loadDelay: 100, loadDuration: 400, renderDelay: 200 }, 'LH 11 phases read');
assert.strictEqual(c11.lcp.element.selector, 'main > img.hero');
assert.strictEqual(c11.lcp.url, 'https://site.test/img/hero.jpg');
assert.strictEqual(c11.serverMs, 200);
assert.strictEqual(c11.resources[0].url, 'https://site.test/img/hero.jpg?v=2', 'biggest file first');

const c12 = causeData(lhr({ insight: true, phases: { timeToFirstByte: 310, resourceLoadDelay: 90, resourceLoadDuration: 410, elementRenderDelay: 190 } }));
assert.deepStrictEqual(c12.lcp.phases, { ttfb: 310, loadDelay: 90, loadDuration: 410, renderDelay: 190 }, 'LH 12 insight phases read');
assert.strictEqual(c12.lcp.element.selector, 'main > img.hero');
assert.strictEqual(causeData(null), null);
assert.strictEqual(causeData({ audits: {} }).resources.length, 0, 'missing audits leave parts empty, no throw');

// ── assetKey: build hashes and queries do not make a file look new ──
assert.strictEqual(assetKey('https://www.site.test/assets/app.1a2b3c4d.js?x=1'), assetKey('https://site.test/assets/app.9f8e7d6c.js'));
assert.notStrictEqual(assetKey('https://site.test/a.js'), assetKey('https://site.test/b.js'));
assert.strictEqual(assetKey('https://site.test/jquery-3.6.0.min.js'), 'site.test/jquery-3.6.0.min.js', 'short version numbers stay');

// ── Page source summary and diff ──
const before = summariseSource(`<!doctype html><html><head><title>Home</title>
  <meta name="generator" content="WordPress 6.4">
  <link rel="stylesheet" href="/wp-content/style.css?ver=1.0">
  <link rel="preload" as="image" href="/img/hero.jpg">
  <script src="/assets/app.1a2b3c4d.js" defer></script>
  <!-- <script src="/commented-out.js"></script> -->
  </head><body><img src="/img/hero.jpg" width="800" height="400" fetchpriority="high"><script>var a=1;</script></body></html>`, 'https://site.test/');
assert.strictEqual(before.scripts.length, 1, 'commented-out scripts ignored');
assert.strictEqual(before.images[0].fetchpriority, 'high');
assert.strictEqual(before.generator, 'WordPress 6.4');

const after = summariseSource(`<!doctype html><html><head><title>Home</title>
  <meta name="generator" content="WordPress 6.5">
  <link rel="stylesheet" href="/wp-content/style.css?ver=1.1">
  <script src="/assets/app.9f8e7d6c.js" defer></script>
  <script src="https://chat.widget.test/loader.js"></script>
  <script>(function(w){w.dataLayer=[]})(window,'GTM-ABC1234')</script>
  </head><body><img src="/img/hero.jpg" loading="lazy"><script>var a=1;</script></body></html>`, 'https://site.test/');
const changes = diffSource(before, after);
const texts = changes.map((c) => c.text);
const has = (re) => texts.some((t) => re.test(t));
assert.ok(has(/New script in the page head that blocks.*chat\.widget\.test/), 'blocking head script found');
assert.ok(!has(/app\./), 'rebuilt app bundle is not reported');
assert.ok(has(/preload \(image\) removed/), 'removed preload found');
assert.ok(has(/loading="lazy" added/), 'lazy added found');
assert.ok(has(/fetchpriority changed from high/), 'fetchpriority change found');
assert.ok(has(/width\/height removed/), 'size removed found');
assert.ok(has(/Stylesheet updated from version 1\.0 to 1\.1/), 'version bump found');
assert.ok(has(/WordPress 6\.4.*WordPress 6\.5/), 'platform change found');
assert.ok(has(/New tracking tag GTM-ABC1234/), 'tracking id found');
assert.deepStrictEqual(diffSource(before, before), [], 'no change, no lines');

// ── compareRuns: an LCP regression explained by the image and the page source ──
function view({ perf, a11y = 90, lcp, tbt = 100, causes, failed = [], version = '12.0.0', bench = 1500 }) {
  return {
    categories: { performance: perf, accessibility: a11y, bestPractices: 100, seo: 100 },
    metrics: [
      { id: 'first-contentful-paint', title: 'First Contentful Paint', numericValue: 1200 },
      { id: 'largest-contentful-paint', title: 'Largest Contentful Paint', numericValue: lcp },
      { id: 'total-blocking-time', title: 'Total Blocking Time', numericValue: tbt },
      { id: 'cumulative-layout-shift', title: 'Cumulative Layout Shift', numericValue: 0.01 },
    ],
    failedAudits: failed, opportunities: [], diagnostics: [], warnings: [],
    lighthouseVersion: version, environment: { benchmarkIndex: bench },
    causes,
  };
}
const runA = {
  id: 1, url: 'https://www.site.test/', createdAt: '2026-11-01T00:00:00Z',
  report: { mobile: view({ perf: 85, lcp: 2000, causes: c11, failed: [{ id: 'image-alt', title: 'Images have alt text', category: 'accessibility' }] }), desktop: null, pageSource: { summary: before } },
};
const cWorse = causeData(lhr({ lcpBytes: 900000, lazy: true, phases: { TTFB: 300, 'Load Delay': 900, 'Load Time': 1500, 'Render Delay': 200 },
  thirdParty: [{ url: 'https://chat.widget.test/loader.js', bytes: 150000, blocking: 400, entity: 'ChatWidget' }] }));
const runB = {
  id: 2, url: 'https://site.test', createdAt: '2026-11-20T00:00:00Z',
  report: { mobile: view({ perf: 55, a11y: 75, lcp: 4200, tbt: 500, causes: cWorse, failed: [{ id: 'color-contrast', title: 'Contrast is too low', category: 'accessibility' }], version: '12.1.0', bench: 1000 }), desktop: null, pageSource: { summary: after } },
};
assert.strictEqual(urlKey(runA.url), urlKey(runB.url), 'www and trailing slash do not split a page');
const cmp = compareRuns(runA, runB);
const m = cmp.devices.mobile;
assert.ok(cmp.significant && cmp.worse);
assert.strictEqual(cmp.devices.desktop, null);
assert.ok(m.scores.find((s) => s.key === 'performance').significant);
const lcpCause = m.causes.find((c) => c.metric === 'largest-contentful-paint');
assert.ok(lcpCause, 'LCP change has causes');
assert.match(lcpCause.headline, /LCP 2\.2 s slower \(2\.0 s → 4\.2 s\)/);
const reasonText = lcpCause.reasons.map((r) => `${r.text} ${r.evidence.join(' ')}`).join('\n');
assert.match(reasonText, /main image took longer to download/i);
assert.match(reasonText, /Main image site\.test\/img\/hero\.jpg went from 117 KB to 879 KB/);
assert.match(reasonText, /found the main image later/i);
assert.match(reasonText, /now lazy-loaded/);
assert.match(reasonText, /loading="lazy" added/);
const tbtCause = m.causes.find((c) => c.metric === 'total-blocking-time');
assert.match(tbtCause.reasons.map((r) => r.evidence.join(' ')).join(' '), /New third party ChatWidget/);
const a11y = m.scoreNotes.find((n) => n.key === 'accessibility');
assert.deepStrictEqual(a11y.evidence, ['Now failing: Contrast is too low', 'Now passing: Images have alt text'], 'a falling score lists new failures first');
assert.ok(m.warnings.some((w) => /upgraded Lighthouse/.test(w)));
assert.ok(m.warnings.some((w) => /33% slower/.test(w)));
assert.strictEqual(cmp.source.status, 'ok');

const drop = worstDrop(cmp);
assert.strictEqual(drop.device, 'mobile');
assert.match(drop.text, /Performance 85 → 55/);
assert.ok(drop.causes.length > 0);
const prompt = compareForPrompt(cmp);
assert.match(prompt, /Likely cause: the main image took longer to download/i);
assert.match(prompt, /Page source changes/);

// The same comparison the other way round reads as an improvement.
const better = compareRuns({ ...runB, createdAt: '2026-11-01' }, { ...runA, createdAt: '2026-11-20' });
assert.ok(better.significant && !better.worse);
assert.match(better.devices.mobile.causes.find((c) => c.metric === 'largest-contentful-paint').headline, /faster/);
assert.strictEqual(worstDrop(better), null);

// An old run with no cause detail or page source: scores, timings and checks only, and says why.
const old = { ...runA, report: { mobile: { ...runA.report.mobile, causes: undefined }, desktop: null } };
const cOld = compareRuns(old, runB);
assert.strictEqual(cOld.devices.mobile.hasDetail, false);
assert.strictEqual(cOld.devices.mobile.causes.length, 0);
assert.ok(cOld.devices.mobile.metrics.find((x) => x.short === 'LCP').significant);
assert.strictEqual(cOld.source.status, 'missing');
assert.match(cOld.source.note, /older run has no page source/);

// Nothing moved past the thresholds: not significant.
const same = compareRuns(runA, { ...runA, id: 3, createdAt: '2026-11-02', report: { ...runA.report, mobile: { ...runA.report.mobile, categories: { ...runA.report.mobile.categories, performance: 80 } } } });
assert.strictEqual(same.significant, false);
assert.match(same.headline, /no significant change/);

// A big change with no visible cause says so honestly.
const flat = compareRuns(runA, { ...runA, id: 4, createdAt: '2026-11-03', report: { ...runA.report, mobile: { ...runA.report.mobile, metrics: runA.report.mobile.metrics.map((x) => (x.id === 'total-blocking-time' ? { ...x, numericValue: 600 } : x)) } } });
assert.match(flat.devices.mobile.causes[0].reasons[0].text, /No clear cause found/);

// Changes I made: the newer run's note travels with the comparison and into the AI prompt.
const noted = compareRuns(runA, { ...runB, changeNotes: '  Swapped the hero image for a WebP.  ' });
assert.strictEqual(noted.changeNotes, 'Swapped the hero image for a WebP.');
assert.match(compareForPrompt(noted), /owner says they changed[\s\S]*WebP/);
assert.strictEqual(cmp.changeNotes, '');
// Impact line per device, and a mixed verdict when one thing improves and another gets worse.
assert.ok(cmp.impact.length >= 1 && /Worse:/.test(cmp.impact.find((i) => i.device === 'mobile').text));
const mixed = compareRuns(runA, { ...runA, id: 5, createdAt: '2026-11-04', report: { ...runA.report, mobile: { ...runA.report.mobile, metrics: runA.report.mobile.metrics.map((x) => (x.id === 'total-blocking-time' ? { ...x, numericValue: 900 } : x.id === 'largest-contentful-paint' ? { ...x, numericValue: 500 } : x)) } } });
assert.match(mixed.devices.mobile.verdict, /^Mixed/);
assert.match(mixed.impact.find((i) => i.device === 'mobile').text, /Better: LCP.*Worse: TBT/);

console.log('htmlRunCompare tests passed');

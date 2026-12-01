'use strict';
// node server/services/designLifter/collector.test.js
// Runs the real capture (capturePage + the style collector) in headless Chromium against three local fixture pages (light, dark, plain).
// Skips when Chromium is not installed on this machine. No network: the fixtures' outside requests are aborted.
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { renderAvailable, loadPlaywright } = require('../restyle/renderPage');
const { capturePage } = require('./capture');

if (!renderAvailable()) { console.log('SKIP collector.test.js: Chromium is not installed here'); process.exit(0); }
const fixture = (name) => pathToFileURL(path.join(__dirname, 'fixtures', name)).href;
const kinds = (c) => c.components.map((x) => x.kind);

(async () => {
  const browser = await loadPlaywright().chromium.launch({ headless: true });
  try {
    // light: header, hero, filled + outline buttons, a card group, an input, footer, @font-face host, breakpoints, cookie banner
    const light = await capturePage(fixture('light.html'), { browser, allowFile: true });
    assert.equal(light.shots.length, 2);
    assert.deepEqual(light.shots.map((s) => s.width), [1440, 390]);
    assert.ok(light.cookieDismissed, 'the cookie banner was clicked away');
    for (const s of light.shots) assert.ok(s.image.length > 1000 && s.image[0] === 0xff && s.image[1] === 0xd8, 'a JPEG');
    const c = light.shots[0].computed;
    for (const k of ['header', 'nav', 'hero', 'button', 'card', 'input', 'footer']) assert.ok(kinds(c).includes(k), `finds ${k}: ${kinds(c)}`);
    const buttons = c.components.filter((x) => x.kind === 'button');
    assert.ok(buttons.some((b) => b.variant === 'filled') && buttons.some((b) => b.variant === 'outline'), 'filled and outline buttons');
    assert.equal(c.components.find((x) => x.kind === 'card').count, 3);
    assert.deepEqual(c.fonts.faces.find((f) => f.family === 'Fixture Serif').hosts, ['fonts.example-paid.com']);
    const bps = c.breakpoints.map((b) => b.value);
    assert.ok(bps.includes('max:900') && bps.includes('min:640'), `breakpoints: ${bps}`);
    // painted area only: the white header, hero and cards cover more than the cream page shows between them
    assert.equal(c.colours.background[0].value, '#ffffff', 'white shows over the most area');
    assert.equal(c.colours.background[1].value, '#faf8f5', 'the cream page counts only where it shows');
    assert.ok(c.colours.background.some((x) => x.value === '#0f5c4a'), 'the button colour is seen');
    assert.ok(c.text.some((t) => t.role === 'h1' && t.size === 48 && /Fixture Serif/.test(t.family)), 'the h1 style');
    assert.ok(c.layout.containers.some((x) => x.value === 1200), 'the 1200px container');
    assert.ok(c.layout.columns.some((x) => x.value === 3), 'three grid columns at desktop');
    assert.ok(c.radius.some((x) => x.value === 8) && c.shadows.length >= 1, 'radius and shadow');
    assert.ok(c.motion.durations.some((x) => x.value === 200), 'the 200ms transition');
    assert.ok(c.spacing.some((x) => x.value === 24), 'spacing values');
    // the cards stack on a phone
    assert.ok(!light.shots[1].computed.layout.columns.some((x) => x.value === 3), 'one column at 390');
    // samples are short
    for (const s of Object.values(c.samples)) assert.ok(s.length <= 160, `sample too long: ${s.length}`);
    assert.equal(c.samples.headline.length, 160, 'a long headline is cut to 160');
    assert.equal(c.samples.button, 'Book a visit');
    assert.ok(c.samples.paragraph.startsWith('We design'));

    // dark: role="banner" / role="contentinfo", a pill button, a flex row of tiles, letter spacing
    const dark = (await capturePage(fixture('dark.html'), { browser, allowFile: true })).shots[0].computed;
    for (const k of ['header', 'hero', 'button', 'card', 'footer']) assert.ok(kinds(dark).includes(k), `dark finds ${k}: ${kinds(dark)}`);
    assert.equal(dark.components.find((x) => x.kind === 'card').count, 4);
    assert.ok(dark.radius.some((x) => x.value === 999));
    assert.ok(dark.colours.text.some((x) => x.value === '#e8eaf0'));
    assert.ok(dark.colours.border.every((x) => /^#|^rgba/.test(x.value)) && dark.colours.border.length > 0, `oklch borders come back as hex: ${JSON.stringify(dark.colours.border)}`);
    assert.ok(dark.breakpoints.some((b) => b.value === 'min:768'), `the (width >= 48rem) breakpoint: ${JSON.stringify(dark.breakpoints)}`);
    assert.ok(dark.text.some((t) => t.role === 'h1' && t.size === 64 && t.weight === 700));

    // plain: nothing to find is not an error; em breakpoints become px
    const plain = (await capturePage(fixture('plain.html'), { browser, allowFile: true })).shots[0].computed;
    assert.deepEqual(kinds(plain).filter((k) => ['hero', 'button', 'card', 'header', 'footer'].includes(k)), []);
    assert.ok(plain.breakpoints.some((b) => b.value === 'min:768'), `em breakpoint: ${JSON.stringify(plain.breakpoints)}`);
    assert.ok(plain.layout.containers.some((x) => x.value === 720));
    console.log('PASS collector.test.js');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });

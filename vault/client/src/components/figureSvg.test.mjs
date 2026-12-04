// node client/src/components/figureSvg.test.mjs
import assert from 'node:assert/strict';
import { readFigure, resolveFigureColors, themeColors, svgDataUrl } from './figureSvg.mjs';
import { themes } from '../themes.js';

const svg = '<svg viewBox="0 0 10 10"><title>Four &amp; quadrants</title><rect fill="var(--chart-1)" stroke="var(--color-border)"/><text fill="var(--nope, #123456)">A</text><text fill="var(--nope)">B</text></svg>';

// ready: namespace added, title read
let f = readFigure(`\n${svg}\n`);
assert.equal(f.state, 'ready');
assert.match(f.svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox/);
assert.equal(f.title, 'Four & quadrants');

// partial: drawing while streaming, invalid afterwards
assert.equal(readFigure('<svg viewBox="0 0 10 10"><rect', { streaming: true }).state, 'drawing');
assert.equal(readFigure('<svg viewBox="0 0 10 10"><rect').state, 'invalid');
assert.equal(readFigure('', { streaming: true }).state, 'drawing');
assert.equal(readFigure('not a picture').state, 'invalid');
assert.equal(readFigure(`<svg>${'x'.repeat(150001)}</svg>`).state, 'invalid');

// colours follow the theme; unknown names use their fallback, else the text colour
const colors = themeColors(themes['warm-sand']);
const out = resolveFigureColors(f.svg, colors);
assert.ok(out.includes(`fill="${themes['warm-sand'].chart.c1}"`));
assert.ok(out.includes(`stroke="${themes['warm-sand'].border}"`));
assert.ok(out.includes('fill="#123456"'));
assert.ok(out.includes(`fill="${themes['warm-sand'].text}">B`));
assert.ok(!out.includes('var('));

// every theme supplies every colour name the model is told to use
for (const [key, t] of Object.entries(themes)) {
  const c = themeColors(t);
  for (const n of ['--color-text', '--color-muted', '--color-border', '--color-primary', '--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-gain', '--chart-loss']) {
    assert.ok(c[n], `${key} is missing ${n}`);
  }
}

assert.ok(svgDataUrl('<svg/>').startsWith('data:image/svg+xml;charset=utf-8,%3Csvg'));
console.log('figureSvg tests passed');

'use strict';

// node server/services/designLifter/tokens.test.js
const assert = require('assert');
const { buildTokens, finishTokens, cluster, contrast, detectRatio, spacingTokens, familyOf } = require('./tokens');

let failed = 0;
const test = (name, fn) => { try { fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${e.message}`); } };

const text = (role, size, chars, extra = {}) => ({ role, family: '"Inter", sans-serif', size, weight: 400, lineHeight: `${Math.round(size * 1.5)}px`, chars, ...extra });
const page = (o = {}) => ({
  colours: { background: [], text: [], border: [], ...o.colours },
  text: o.text || [text('body', 16, 5000), text('h1', 48, 60, { weight: 700, lineHeight: '53px' }), text('h2', 32, 120, { weight: 700 }), text('h3', 24, 80, { weight: 700 })],
  spacing: o.spacing || [{ value: 8, count: 40 }, { value: 16, count: 60 }, { value: 24, count: 30 }, { value: 32, count: 20 }, { value: 64, count: 5 }],
  radius: o.radius || [{ value: 8, count: 10 }],
  shadows: o.shadows || [],
  motion: { durations: [{ value: 200, count: 5 }], easings: [{ value: 'ease-out', count: 5 }] },
  layout: { containers: [{ value: 1200, count: 4 }], columns: [{ value: 3, count: 2 }] },
  breakpoints: o.breakpoints || [{ value: 'max:768', count: 6 }, { value: 'min:1024', count: 3 }],
  components: o.components || [],
});
const cap = (computed, width = 1440) => ({ width, computed });
const btn = (bg, color = '#ffffff', w = 160, h = 48) => ({ kind: 'button', variant: 'filled', box: { x: 0, y: 0, w, h }, style: { backgroundColor: bg, color } });

test('near-duplicate colours merge into one cluster', () => {
  const c = cluster([{ value: '#ffffff', count: 100 }, { value: '#fefefe', count: 10 }, { value: '#000000', count: 5 }]);
  assert.strictEqual(c.length, 2);
  assert.strictEqual(c[0].value, '#FFFFFF');
  assert.strictEqual(c[0].count, 110);
});

test('area weight beats frequency (one big panel outweighs many small chips)', () => {
  const t = buildTokens([cap(page({ colours: { background: [{ value: '#f4efe6', count: 900000 }, { value: '#ffffff', count: 2000 }], text: [{ value: '#222222', count: 1000 }] } }))]);
  assert.strictEqual(t.colors.background.value, '#F4EFE6');
});

test('light site: roles by rule, primary from the filled button, contrast worked out', () => {
  const t = buildTokens([cap(page({
    colours: {
      background: [{ value: '#ffffff', count: 1e6 }, { value: '#f6f6f4', count: 3e5 }, { value: '#0f5c4a', count: 2e4 }],
      text: [{ value: '#1c1b1a', count: 9e5 }, { value: '#6b6760', count: 2e5 }, { value: '#e3a33b', count: 3e4 }],
      border: [{ value: '#e7e2da', count: 500 }],
    },
    components: [btn('#0f5c4a')],
  }))]);
  assert.strictEqual(t.colors.background.value, '#FFFFFF');
  assert.strictEqual(t.colors.surface.value, '#F6F6F4');
  assert.strictEqual(t.colors.text.value, '#1C1B1A');
  assert.strictEqual(t.colors.muted.value, '#6B6760');
  assert.strictEqual(t.colors.primary.value, '#0F5C4A');
  assert.strictEqual(t.colors['primary-contrast'].value, '#FFFFFF');
  assert.strictEqual(t.colors.accent.value, '#E3A33B');
  assert.strictEqual(t.colors.border.value, '#E7E2DA');
  assert.ok(t.colors.text.contrast > 15, `text contrast ${t.colors.text.contrast}`);
  assert.strictEqual(t.method, 'measured');
});

test('dark site: dark background, light text, saturated primary', () => {
  const t = buildTokens([cap(page({
    colours: {
      background: [{ value: '#0b0d12', count: 1e6 }, { value: '#151922', count: 2e5 }],
      text: [{ value: '#e8eaf0', count: 8e5 }, { value: '#8b93a7', count: 2e5 }],
      border: [{ value: '#262b36', count: 300 }],
    },
    components: [btn('#7c5cff')],
  }))]);
  assert.strictEqual(t.colors.background.value, '#0B0D12');
  assert.strictEqual(t.colors.surface.value, '#151922');
  assert.strictEqual(t.colors.text.value, '#E8EAF0');
  assert.strictEqual(t.colors.muted.value, '#8B93A7');
  assert.strictEqual(t.colors.primary.value, '#7C5CFF');
});

test('single brand colour and no buttons: primary is the brand colour, no accent', () => {
  const t = buildTokens([cap(page({
    colours: { background: [{ value: '#ffffff', count: 1e6 }], text: [{ value: '#111111', count: 9e5 }, { value: '#d62828', count: 2e4 }] },
  }))]);
  assert.strictEqual(t.colors.primary.value, '#D62828');
  assert.strictEqual(t.colors.accent, undefined);
  assert.ok(t.colors.border.value, 'a border is derived when none was measured');
});

test('type ratio: 1.25 and 1.5 scales are recognised', () => {
  assert.strictEqual(detectRatio(16, [20, 25, 31.25, 39.06]), 1.25);
  assert.strictEqual(detectRatio(16, [24, 36, 54]), 1.5);
});

test('type scale, families and line heights from the text styles', () => {
  const t = buildTokens([cap(page({ text: [
    text('body', 17, 5000, { family: '"Söhne", Helvetica, sans-serif' }),
    text('h1', 64, 40, { family: '"GT Super", Georgia, serif', weight: 600, lineHeight: '70px' }),
    text('h2', 40, 100, { family: '"GT Super", Georgia, serif', weight: 600 }),
    text('small', 14, 300),
  ] }))]).typography;
  assert.strictEqual(t.fonts.heading.family, 'GT Super');
  assert.strictEqual(t.fonts.heading.kind, 'serif');
  assert.strictEqual(t.fonts.body.family, 'Söhne');
  assert.strictEqual(t.fonts.body.kind, 'sans');
  assert.strictEqual(t.scale.h1, 64);
  assert.strictEqual(t.scale.body, 17);
  assert.strictEqual(t.scale.small, 14);
  assert.strictEqual(t.weights.heading, 600);
  assert.strictEqual(t.lineHeight.heading, 1.09);
});

test('spacing base: 8, 4, or neither', () => {
  assert.strictEqual(spacingTokens([{ value: 8, count: 10 }, { value: 16, count: 10 }, { value: 24, count: 5 }, { value: 12, count: 2 }]).base, 8);
  assert.strictEqual(spacingTokens([{ value: 4, count: 10 }, { value: 12, count: 10 }, { value: 20, count: 5 }, { value: 8, count: 2 }]).base, 4);
  assert.strictEqual(spacingTokens([{ value: 5, count: 10 }, { value: 15, count: 10 }, { value: 25, count: 5 }]).base, 5);
  assert.ok(spacingTokens([{ value: 8, count: 10 }, { value: 16, count: 10 }]).scale.length <= 10);
});

test('oklch colours are read (modern sites write them; they used to be dropped)', () => {
  const { parseColour, hex } = require('./tokens');
  assert.strictEqual(hex(parseColour('oklch(1 0 0)')), '#FFFFFF');
  assert.strictEqual(hex(parseColour('oklch(0 0 0)')), '#000000');
  assert.strictEqual(hex(parseColour('oklch(62.8% 0.2577 29.23)')), '#FF0000');
  assert.strictEqual(parseColour('oklch(0.5 0.1 200 / 0.45)').a, 0.45);
  const t = buildTokens([cap(page({ colours: { background: [{ value: 'oklch(1 0 0)', count: 1e6 }], text: [{ value: 'oklch(0.228 0.006 286)', count: 9e5 }] }, components: [btn('oklch(0.42 0.13 15)')] }))]);
  assert.ok(t.colors.primary && t.colors.primary.value !== t.colors.text.value, `primary ${t.colors.primary.value} comes from the oklch button`);
});

test('contrast: black on white is 21, white on white is 1', () => {
  assert.strictEqual(contrast('#000000', '#FFFFFF'), 21);
  assert.strictEqual(contrast('#FFFFFF', '#FFFFFF'), 1);
});

test('breakpoints from media queries; guessed when none could be read', () => {
  assert.deepStrictEqual(buildTokens([cap(page())]).layout.breakpoints, { md: 768, lg: 1024 });
  const t = buildTokens([cap(page({ breakpoints: [] }))]);
  assert.strictEqual(t.layout.breakpointsGuessed, true);
});

test('font family classification', () => {
  assert.strictEqual(familyOf('"JetBrains Mono", monospace').kind, 'mono');
  assert.strictEqual(familyOf('Roboto Slab, serif').kind, 'slab');
  assert.strictEqual(familyOf('Inter, -apple-system, sans-serif').kind, 'sans');
});

test('estimated tokens: same shape, marked estimated, contrast by code', () => {
  const t = finishTokens({
    colors: { background: '#ffffff', text: '#222222', primary: '#0055ff' },
    typography: { headingFamily: 'Fraunces', headingKind: 'serif', bodyFamily: 'Inter', bodyKind: 'sans', scale: { h1: 48, h2: 36, h3: 28, h4: 22, body: 17, small: 14 }, lineHeight: { heading: 1.1, body: 1.6 }, weights: { heading: 600, body: 400 } },
    spacingBase: 8, radius: { sm: 4, md: 8, lg: 16 }, layout: { container: 1200, columns: 12 },
  });
  assert.strictEqual(t.method, 'estimated');
  assert.ok(t.colors.text.contrast > 10);
  assert.strictEqual(t.colors['primary-contrast'].value, '#FFFFFF');
  assert.deepStrictEqual(t.spacing.scale.slice(0, 4), [4, 8, 12, 16]);
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');

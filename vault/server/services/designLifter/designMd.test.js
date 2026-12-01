'use strict';

// node server/services/designLifter/designMd.test.js
const assert = require('assert');
const { toYaml, frontMatter, buildDesignMd, buildTokensCss } = require('./designMd');
const { finishTokens } = require('./tokens');

let failed = 0;
const test = (name, fn) => { try { fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${e.message}`); } };

// A subset YAML parser for what toYaml writes: block maps by indentation, "- " list items, and one-line flow maps / lists with
// double-quoted (JSON) strings, numbers, booleans and null.
function parseFlow(s) {
  // flow maps use bare keys: quote them so JSON.parse reads the line
  return JSON.parse(s.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_-]*)\s*:/g, '$1"$2":'));
}
function parseYaml(text) {
  const lines = text.split('\n').filter((l) => l.trim());
  let i = 0;
  const keyOf = (k) => (k.startsWith('"') ? JSON.parse(k) : k);
  function block(indent) {
    const out = {};
    let list = null;
    while (i < lines.length) {
      const line = lines[i];
      const ind = line.length - line.trimStart().length;
      if (ind < indent) break;
      const t = line.trim();
      if (t.startsWith('- ')) { list.push(parseFlow(t.slice(2))); i += 1; continue; }
      const m = t.match(/^("(?:[^"\\]|\\.)*"|[A-Za-z_][A-Za-z0-9_-]*):(?: (.*))?$/);
      if (!m) throw new Error(`cannot parse: ${line}`);
      i += 1;
      if (m[2] === undefined) {
        const next = lines[i] || '';
        if (next.trim().startsWith('- ')) { list = []; out[keyOf(m[1])] = list; } else out[keyOf(m[1])] = block(ind + 2);
      } else out[keyOf(m[1])] = parseFlow(m[2]);
    }
    return out;
  }
  return block(0);
}
const frontOf = (md) => md.split('\n---\n')[0].replace(/^---\n/, '');

const tokens = finishTokens({
  colors: { background: '#faf8f5', surface: '#ffffff', text: '#1c1b1a', muted: '#6b6760', primary: '#0f5c4a', accent: '#e3a33b', border: '#e7e2da' },
  typography: { headingFamily: 'Fraunces', headingKind: 'serif', bodyFamily: 'Inter', bodyKind: 'sans', scale: { display: 64, h1: 48, h2: 36, h3: 28, h4: 22, body: 17, small: 14 }, lineHeight: { heading: 1.1, body: 1.6 }, weights: { heading: 600, body: 400 } },
  spacingBase: 8, radius: { sm: 4, md: 8, lg: 16 }, shadow: { sm: '0 1px 2px rgba(0,0,0,.06)' }, layout: { container: 1200, columns: 12 },
});
tokens.typography.fonts.heading.swappedFrom = 'GT Super';
const design = { name: 'Inspired by "example.com": a test\\name', sourceKind: 'screenshots', captureCount: 3 };

test('quoting and escaping survive a round trip', () => {
  const v = { a: 'plain', b: 'with "quotes" and \\ backslash', c: 'colon: here # hash', d: 'line\nbreak', 'odd key': 1, e: null, f: true, g: [1, 'two'], h: { x: 'y', z: 2 } };
  assert.deepStrictEqual(parseYaml(toYaml(v)), v);
});

test('front matter equals the tokens', () => {
  const md = buildDesignMd({ design, tokens, analysis: null, swaps: [] });
  const fm = parseYaml(frontOf(md));
  assert.deepStrictEqual(fm, JSON.parse(JSON.stringify(frontMatter(design, tokens))));
  assert.strictEqual(fm.colors.primary.value, tokens.colors.primary.value);
  assert.strictEqual(fm.typography.fonts.heading.swappedFrom, 'GT Super');
  assert.deepStrictEqual(fm.spacing.scale, tokens.spacing.scale);
});

test('estimated tokens carry the marker', () => {
  const md = buildDesignMd({ design, tokens, analysis: null });
  assert.strictEqual(parseYaml(frontOf(md)).source.method, 'estimated');
  assert.ok(md.includes('⚠️ Every value here was estimated'));
});

test('every YAML colour is in tokens.css and every tokens.css variable comes from the YAML', () => {
  const fm = parseYaml(frontOf(buildDesignMd({ design, tokens, analysis: null })));
  const css = buildTokensCss(tokens, design.name);
  for (const [role, c] of Object.entries(fm.colors)) assert.ok(css.includes(`--color-${role}: ${c.value};`), `missing --color-${role}`);
  const yamlValues = JSON.stringify(fm);
  for (const [, name, value] of css.matchAll(/--([a-z0-9-]+): ([^;]+);/g)) {
    if (name.startsWith('font-')) { assert.ok(yamlValues.includes(value.split(',')[0].replace(/"/g, '')), `${name} not in YAML`); continue; }
    const raw = value.replace(/px$|ms$/, '');
    assert.ok(yamlValues.includes(raw.startsWith('#') || /^[\d.]+$/.test(raw) ? raw : JSON.stringify(raw).slice(1, -1)), `${name}: ${value} not in YAML`);
  }
});

test('prose sections come from the analysis; a comment-closing name cannot break tokens.css', () => {
  const md = buildDesignMd({ design, tokens, analysis: { summary: 'Calm and warm.', feel: ['quiet'], colourUse: 'Use --color-primary sparingly.', components: [{ name: 'button-primary', spec: 'Filled.', states: 'Hover dims.' }], dos: ['Keep space'], donts: ['Crowd'] }, swaps: [{ role: 'heading', from: 'GT Super', to: 'Fraunces', alternatives: ['Newsreader'], reason: 'Closest free serif.' }] });
  assert.ok(md.includes('## Colour use\n\nUse --color-primary sparingly.'));
  assert.ok(md.includes('### button-primary'));
  assert.ok(md.includes('- heading: GT Super -> Fraunces.'));
  assert.ok(!buildTokensCss(tokens, 'x */ body{} /*').split('\n')[0].slice(2, -2).includes('*/'));
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');

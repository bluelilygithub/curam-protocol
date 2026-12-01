'use strict';

// Design Lifter's design.md and tokens.css (docs/design-lifter.md, "design.md"): written by code. The YAML front matter comes from the
// tokens (tokens.js) and the prose from the checked analysis (analysis.js); the model never writes the YAML. tokens.css is made from the
// same tokens, so the design.md and the pages built from it cannot disagree. No YAML package is installed, so a small emitter is here:
// every string is double-quoted with JSON escaping (valid YAML), maps whose values are all plain go on one line as in the brief.
// Test: node server/services/designLifter/designMd.test.js

const KEY_OK = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const yKey = (k) => (KEY_OK.test(k) ? k : JSON.stringify(String(k)));
const isPlain = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const yScalar = (v) => (v === null || v === undefined ? 'null' : typeof v === 'string' ? JSON.stringify(v) : typeof v === 'number' ? (Number.isFinite(v) ? String(v) : 'null') : String(v));
const flowMap = (o) => `{ ${Object.entries(o).map(([k, v]) => `${yKey(k)}: ${Array.isArray(v) ? flowList(v) : yScalar(v)}`).join(', ')} }`;
const flowList = (a) => `[${a.map(yScalar).join(', ')}]`;
const isLeafMap = (v) => v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => isPlain(x) || (Array.isArray(x) && x.every(isPlain)));

/** A JS value (maps, lists, strings, numbers, booleans, null) -> YAML lines. Undefined values are left out. */
function toYaml(value, indent = 0) {
  const pad = ' '.repeat(indent);
  const lines = [];
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    if (isPlain(v)) lines.push(`${pad}${yKey(k)}: ${yScalar(v)}`);
    else if (Array.isArray(v) && v.every(isPlain)) lines.push(`${pad}${yKey(k)}: ${flowList(v)}`);
    else if (Array.isArray(v)) {
      lines.push(`${pad}${yKey(k)}:`);
      for (const item of v) lines.push(`${pad}  - ${isLeafMap(item) ? flowMap(item) : yScalar(item)}`);
    } else if (isLeafMap(v) && Object.keys(v).length <= 6) lines.push(`${pad}${yKey(k)}: ${flowMap(v)}`);
    else { lines.push(`${pad}${yKey(k)}:`); lines.push(toYaml(v, indent + 2)); }
  }
  return lines.filter((l) => l !== '').join('\n');
}

/** The front matter object: tokens in the brief's layout, plus where they came from. */
function frontMatter(design, tokens, { pages = [], capturedAt } = {}) {
  const t = tokens;
  const fonts = {};
  for (const role of ['heading', 'body']) {
    const f = t.typography.fonts[role];
    fonts[role] = { family: f.family, fallback: f.fallback, swappedFrom: f.swappedFrom };
  }
  return {
    name: design.name,
    source: {
      kind: design.sourceKind,
      url: design.sourceUrl || undefined,
      pages: pages.length ? pages : undefined,
      captured: (capturedAt ? new Date(capturedAt) : new Date()).toISOString().slice(0, 10),
      method: t.method,
    },
    colors: Object.fromEntries(Object.entries(t.colors).map(([role, c]) => [role, c.contrast == null ? { value: c.value } : { value: c.value, contrast: c.contrast }])),
    typography: {
      fonts: Object.fromEntries(Object.entries(fonts).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined))])),
      ratio: t.typography.ratio,
      scale: t.typography.scale,
      lineHeight: t.typography.lineHeight,
      weights: t.typography.weights,
    },
    spacing: { base: t.spacing.base, scale: t.spacing.scale },
    radius: t.radius,
    shadow: Object.keys(t.shadow || {}).length ? t.shadow : undefined,
    layout: { container: t.layout.container, gutter: t.layout.gutter, columns: t.layout.columns, breakpoints: t.layout.breakpoints },
    motion: t.motion,
  };
}

const para = (s) => String(s || '').trim();
const bullets = (list) => (list || []).map((x) => `- ${para(x)}`).join('\n');

/**
 * The whole design.md. `analysis` is the checked model output (may be null when the analysis failed: the file then has tokens only).
 * `swaps`: [{ role, from, to, alternatives, reason }].
 */
function buildDesignMd({ design, tokens, analysis, swaps = [], pages = [], capturedAt }) {
  const a = analysis || {};
  const est = tokens.method === 'estimated';
  const out = ['---', toYaml(frontMatter(design, tokens, { pages, capturedAt })), '---', '', `# Design: ${String(design.name).replace(/\s+/g, ' ')}`, ''];
  const section = (title, body) => { if (para(body)) out.push(`## ${title}`, '', para(body), ''); };
  if (est) out.push('> ⚠️ Every value here was estimated from screenshots by an AI model, not measured from a live site. Check them before relying on them.', '');
  section('Overview and feel', [a.summary, (a.feel || []).length ? bullets(a.feel) : ''].filter(Boolean).join('\n\n'));
  section('Colour use', a.colourUse);
  section('Typography', a.typography);
  section('Layout and spacing', a.layout);
  if ((a.components || []).length) {
    out.push('## Components', '');
    for (const c of a.components) {
      out.push(`### ${para(c.name)}`, '', para(c.spec));
      if (para(c.states)) out.push('', `States: ${para(c.states)}`);
      out.push('');
    }
  }
  section('Imagery', a.imagery);
  section('Motion', a.motion);
  if (a.voice) {
    section('Voice and tone', [a.voice.description, a.voice.headlineStyle && `Headlines: ${a.voice.headlineStyle}`, a.voice.sentenceLength && `Sentences: ${a.voice.sentenceLength}`,
      a.voice.formality && `Formality: ${a.voice.formality}`].filter(Boolean).map(para).join('\n\n'));
  }
  if ((a.dos || []).length || (a.donts || []).length) {
    out.push('## Do / Don\'t', '');
    if ((a.dos || []).length) out.push('Do:', '', bullets(a.dos), '');
    if ((a.donts || []).length) out.push('Don\'t:', '', bullets(a.donts), '');
  }
  out.push('## Font swaps', '');
  if (swaps.length) {
    for (const s of swaps) out.push(`- ${s.role}: ${s.from} -> ${s.to}. ${para(s.reason)}${s.alternatives && s.alternatives.length ? ` Other close matches: ${s.alternatives.join(', ')}.` : ''}`);
  } else out.push('- None: the fonts used are free Google Fonts.');
  out.push('', '## Provenance', '');
  out.push(est
    ? `- Estimated from ${design.captureCount || 'the uploaded'} screenshot${design.captureCount === 1 ? '' : 's'} by an AI vision model; marked estimated throughout.`
    : `- Measured by code from ${pages.length || 1} page${pages.length === 1 ? '' : 's'} of ${design.sourceUrl}, opened in a headless browser at 1440 and 390 px wide.`);
  if (tokens.layout.breakpointsGuessed) out.push('- Breakpoints are common defaults: the site\'s own could not be read.');
  out.push(`- Captured ${(capturedAt ? new Date(capturedAt) : new Date()).toISOString().slice(0, 10)}. The prose was written by an AI from these values and may only name the tokens above.`);
  out.push('- No logos, photos or copy were taken. Build with your own content.', '');
  return out.join('\n');
}

const cssString = (s) => `"${String(s).replace(/["\\]/g, '')}"`;

/** tokens.css: CSS variables for every token, plus the Google Fonts import for the two families. */
function buildTokensCss(tokens, name = '') {
  const t = tokens;
  const families = [...new Set([t.typography.fonts.heading.family, t.typography.fonts.body.family])];
  const weights = [...new Set([t.typography.weights.body, t.typography.weights.heading, t.typography.weights.strong].filter(Boolean))].sort((a, b) => a - b);
  const query = families.map((f) => `family=${encodeURIComponent(f).replace(/%20/g, '+')}:wght@${weights.join(';')}`).join('&');
  const lines = [`/* tokens.css: ${String(name).replace(/\*\//g, '')}. Generated by Design Lifter from the same tokens as design.md (method: ${t.method}). */`];
  lines.push(`@import url("https://fonts.googleapis.com/css2?${query}&display=swap");`, '', ':root {');
  for (const [role, c] of Object.entries(t.colors)) lines.push(`  --color-${role}: ${c.value};`);
  lines.push(`  --font-heading: ${cssString(t.typography.fonts.heading.family)}, ${t.typography.fonts.heading.fallback};`);
  lines.push(`  --font-body: ${cssString(t.typography.fonts.body.family)}, ${t.typography.fonts.body.fallback};`);
  for (const [k, v] of Object.entries(t.typography.scale)) lines.push(`  --text-${k}: ${v}px;`);
  for (const [k, v] of Object.entries(t.typography.lineHeight)) lines.push(`  --leading-${k}: ${v};`);
  for (const [k, v] of Object.entries(t.typography.weights)) lines.push(`  --weight-${k}: ${v};`);
  t.spacing.scale.forEach((v, i) => lines.push(`  --space-${i + 1}: ${v}px;`));
  for (const [k, v] of Object.entries(t.radius)) lines.push(`  --radius-${k}: ${v}px;`);
  for (const [k, v] of Object.entries(t.shadow || {})) lines.push(`  --shadow-${k}: ${v};`);
  lines.push(`  --container: ${t.layout.container}px;`, `  --gutter: ${t.layout.gutter}px;`, `  --columns: ${t.layout.columns};`);
  for (const [k, v] of Object.entries(t.layout.breakpoints)) lines.push(`  --breakpoint-${k}: ${v}px; /* for reference: CSS cannot use variables in media queries */`);
  lines.push(`  --duration: ${t.motion.duration}ms;`, `  --easing: ${t.motion.easing};`, '}', '');
  return lines.join('\n');
}

module.exports = { toYaml, frontMatter, buildDesignMd, buildTokensCss };

'use strict';

// Design Lifter tokens (docs/design-lifter.md, "Tokens"): code only, deterministic. Turns the style collector's output from every captured
// page (collector.js) into design tokens: colours with roles and WCAG contrast, the type scale and its ratio, the spacing base and scale,
// radius, shadow, motion and layout. The model never changes a value made here; it only describes them (analysis.js).
// Screenshot designs get their raw values from the vision model instead (analysis.js estimateTokens) and are finished by finishTokens()
// here, so both kinds come out in the same shape.
// Test: node server/services/designLifter/tokens.test.js

const MERGE_DE = 1.5;      // colours closer than this (OKLab distance x 100, about CIELAB delta-E 3) are one colour
const SATURATED = 0.06;    // OKLab chroma above this counts as a "colour" rather than a grey
const RATIOS = [1.125, 1.2, 1.25, 1.333, 1.414, 1.5];
const FALLBACKS = { serif: 'Georgia, serif', sans: 'system-ui, sans-serif', mono: 'ui-monospace, monospace', display: 'system-ui, sans-serif', slab: 'Georgia, serif' };
const DEFAULT_BREAKPOINTS = { sm: 640, md: 900, lg: 1200 };

// ---- colour maths ----

/** "#rrggbb" or "rgba(r, g, b, a)" (the collector's two spellings) -> { r, g, b, a } with 0-255 channels, or null. */
function parseColour(v) {
  const s = String(v || '').trim().toLowerCase();
  let m = s.match(/^#([0-9a-f]{6})$/);
  if (m) return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16), a: 1 };
  m = s.match(/^#([0-9a-f]{3})$/);
  if (m) return { r: parseInt(m[1][0] + m[1][0], 16), g: parseInt(m[1][1] + m[1][1], 16), b: parseInt(m[1][2] + m[1][2], 16), a: 1 };
  m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] == null ? 1 : Number(m[4]) };
  // oklch(L C H [/ A]): captures made before the collector converted colours itself kept these as written
  m = s.match(/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)(%?)\s+([\d.]+|none)(?:deg)?\s*(?:\/\s*([\d.]+)(%?))?\s*\)$/);
  if (m) {
    const L = Number(m[1]) / (m[2] ? 100 : 1);
    const C = Number(m[3]) * (m[4] ? 0.004 : 1);
    const h = (m[5] === 'none' ? 0 : Number(m[5])) * (Math.PI / 180);
    const [A, B] = [C * Math.cos(h), C * Math.sin(h)];
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const mm = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const sv = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3;
    const enc = (c) => 255 * Math.max(0, Math.min(1, c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
    const a = m[6] == null ? 1 : Number(m[6]) / (m[7] ? 100 : 1);
    return {
      r: enc(4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * sv),
      g: enc(-1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * sv),
      b: enc(-0.0041960863 * l - 0.7034186147 * mm + 1.7076147010 * sv),
      a,
    };
  }
  return null;
}

const hex = ({ r, g, b }) => `#${[r, g, b].map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('')}`.toUpperCase();

/** A see-through colour laid over a solid one. */
const over = (c, base) => ({ r: c.r * c.a + base.r * (1 - c.a), g: c.g * c.a + base.g * (1 - c.a), b: c.b * c.a + base.b * (1 - c.a), a: 1 });

const lin = (u) => { const c = u / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

function oklab({ r, g, b }) {
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return {
    L: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    A: 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    B: 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  };
}

/** Perceptual distance between two hex colours, on the usual 0-100 scale (OKLab x 100). */
function deltaE(h1, h2) {
  const a = oklab(parseColour(h1));
  const b = oklab(parseColour(h2));
  return 100 * Math.hypot(a.L - b.L, a.A - b.A, a.B - b.B);
}

const chroma = (h) => { const o = oklab(parseColour(h)); return Math.hypot(o.A, o.B); };
const lightness = (h) => oklab(parseColour(h)).L;

function luminance(h) {
  const { r, g, b } = parseColour(h);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio, one decimal. */
function contrast(h1, h2) {
  const [a, b] = [luminance(h1), luminance(h2)].sort((x, y) => y - x);
  return Math.round(((a + 0.05) / (b + 0.05)) * 10) / 10;
}

/** Mix two hex colours in OKLab-free sRGB (good enough for a derived border). */
const mix = (h1, h2, t) => { const a = parseColour(h1); const b = parseColour(h2); return hex({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t }); };

/**
 * Weighted colours -> clusters, heaviest first. Each input is { value, count } (count = area or text weight); see-through colours are laid
 * over `base`. A colour joins the first heavier cluster within MERGE_DE; the cluster keeps its heaviest member's value.
 */
function cluster(entries, base = '#FFFFFF') {
  const solid = parseColour(base);
  const items = [];
  for (const e of entries || []) {
    const c = parseColour(e.value);
    if (!c || !(e.count > 0)) continue;
    items.push({ value: hex(c.a < 1 ? over(c, solid) : c), count: e.count });
  }
  items.sort((a, b) => b.count - a.count);
  const out = [];
  for (const it of items) {
    const near = out.find((c) => deltaE(c.value, it.value) < MERGE_DE);
    if (near) near.count += it.count;
    else out.push({ ...it });
  }
  return out.sort((a, b) => b.count - a.count);
}

/** Sums { key, count } lists from several captures. */
function sumCounts(lists, key = 'value') {
  const map = new Map();
  for (const list of lists) for (const e of list || []) map.set(e[key], (map.get(e[key]) || 0) + (Number(e.count) || 0));
  return [...map.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
}

// ---- colours ----

function colourTokens(desktop) {
  const backgrounds = cluster(sumCounts(desktop.map((c) => c.colours && c.colours.background)));
  const background = (backgrounds[0] || { value: '#FFFFFF' }).value;
  const texts = cluster(sumCounts(desktop.map((c) => c.colours && c.colours.text)), background);
  const borders = cluster(sumCounts(desktop.map((c) => c.colours && c.colours.border)), background);

  const used = [background];
  const isNew = (v) => used.every((u) => deltaE(u, v) >= MERGE_DE);
  const take = (v) => { if (v) used.push(v); return v; };

  // surface: the next background on the same side (light or dark) as the page
  const surface = take((backgrounds.find((c) => c.value !== background && Math.abs(lightness(c.value) - lightness(background)) < 0.15 && chroma(c.value) < SATURATED) || {}).value) || background;
  const text = take((texts.find((c) => isNew(c.value) && contrast(c.value, background) >= 3) || texts[0] || {}).value) || (lightness(background) > 0.6 ? '#111111' : '#F5F5F5');
  const muted = take((texts.find((c) => isNew(c.value) && chroma(c.value) < SATURATED && contrast(c.value, background) < contrast(text, background) && contrast(c.value, background) >= 2.5) || {}).value) || mix(text, background, 0.35);

  // primary: the most-used filled button background (weighted by button area), else the heaviest saturated colour anywhere
  const buttons = desktop.flatMap((c) => (c.components || []).filter((x) => x.kind === 'button' && x.variant === 'filled' && x.style));
  const buttonBgs = cluster(buttons.map((x) => ({ value: x.style.backgroundColor, count: Math.max(1, x.box ? x.box.w * x.box.h : 1) })), background)
    .filter((c) => deltaE(c.value, background) >= MERGE_DE);
  const saturated = cluster([...backgrounds, ...texts, ...borders], background).filter((c) => chroma(c.value) >= SATURATED && deltaE(c.value, background) >= MERGE_DE);
  const primary = take((buttonBgs[0] || saturated[0] || {}).value) || text;
  const primaryButton = buttons.find((x) => { const c = parseColour(x.style.backgroundColor); return c && deltaE(hex(c), primary) < MERGE_DE; });
  const buttonText = primaryButton && parseColour(primaryButton.style.color) ? hex(parseColour(primaryButton.style.color)) : null;
  const primaryContrast = buttonText && contrast(buttonText, primary) >= 3 ? buttonText : (contrast('#FFFFFF', primary) >= contrast('#111111', primary) ? '#FFFFFF' : '#111111');

  const accent = take((saturated.find((c) => deltaE(c.value, primary) >= 10 && isNew(c.value)) || {}).value);
  const border = take((borders.find((c) => deltaE(c.value, background) >= MERGE_DE) || {}).value) || mix(background, text, 0.15);

  const colors = { background: { value: background, contrast: null } };
  const add = (role, value) => { if (value) colors[role] = { value, contrast: contrast(value, background) }; };
  add('surface', surface);
  add('text', text);
  add('muted', muted);
  add('primary', primary);
  colors['primary-contrast'] = { value: primaryContrast, contrast: contrast(primaryContrast, primary) }; // against primary, its own background
  add('accent', accent);
  add('border', border);
  const extras = [...backgrounds, ...texts].filter((c) => isNew(c.value)).sort((a, b) => b.count - a.count);
  for (const [i, c] of extras.slice(0, 4).entries()) { add(`extra-${i + 1}`, c.value); used.push(c.value); }
  return colors;
}

// ---- type ----

/** "\"Inter Tight\", Arial, sans-serif" -> { family: 'Inter Tight', kind: 'sans', fallback: 'system-ui, sans-serif' } */
function familyOf(stack) {
  const parts = String(stack || '').split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  const family = parts[0] || 'system-ui';
  const all = parts.join(' ').toLowerCase();
  const kind = /mono|courier|consolas/.test(all) ? 'mono'
    : /slab|rockwell|serif.*slab/.test(all) ? 'slab'
      : /(^|[ ,])serif|georgia|times|garamond|baskerville|playfair|merriweather|lora/.test(all.replace(/sans-serif/g, '')) ? 'serif'
        : 'sans';
  return { family, kind, fallback: FALLBACKS[kind] };
}

const lineHeightRatio = (lh, size) => {
  const n = parseFloat(lh);
  if (!Number.isFinite(n) || !size) return null;
  return /px$/.test(String(lh)) ? Math.round((n / size) * 100) / 100 : Math.round(n * 100) / 100;
};

/** The ratio that best explains the heading sizes as body x ratio^n. */
function detectRatio(body, sizes) {
  const ups = sizes.filter((s) => s > body * 1.05);
  if (!body || !ups.length) return 1.25;
  let best = RATIOS[0];
  let bestErr = Infinity;
  for (const r of RATIOS) {
    let e = 0;
    for (const s of ups) {
      const n = Math.max(1, Math.round(Math.log(s / body) / Math.log(r)));
      e += Math.abs(Math.log(s) - Math.log(body * r ** n));
    }
    if (e < bestErr - 1e-9) { best = r; bestErr = e; }
  }
  return best;
}

function typeTokens(desktop) {
  const styles = desktop.flatMap((c) => c.text || []).filter((t) => t.size > 0);
  const byRole = (roles) => styles.filter((t) => roles.includes(t.role));
  const heaviest = (list, key) => {
    const map = new Map();
    for (const t of list) map.set(key(t), (map.get(key(t)) || 0) + (t.chars || 0));
    return [...map.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k)[0];
  };
  const headingStyles = byRole(['h1', 'h2', 'h3']);
  const bodyStyles = byRole(['body']).length ? byRole(['body']) : styles;
  const headingFont = familyOf(heaviest(headingStyles.length ? headingStyles : styles, (t) => t.family));
  const bodyFont = familyOf(heaviest(bodyStyles, (t) => t.family));
  const sizeOf = (roles) => { const list = byRole(roles); return list.length ? Number(heaviest(list, (t) => t.size)) : null; };

  const body = Math.round(sizeOf(['body']) || 16);
  const found = { h1: sizeOf(['h1']), h2: sizeOf(['h2']), h3: sizeOf(['h3']), h4: sizeOf(['h4']) };
  const ratio = detectRatio(body, Object.values(found).filter(Boolean));
  const scale = {};
  const largest = Math.max(...styles.map((t) => t.size), 0);
  const h1 = Math.round(found.h1 || body * ratio ** 4);
  if (largest > h1 * 1.15) scale.display = Math.round(largest);
  scale.h1 = h1;
  scale.h2 = Math.round(found.h2 || body * ratio ** 3);
  scale.h3 = Math.round(found.h3 || body * ratio ** 2);
  scale.h4 = Math.round(found.h4 || body * ratio);
  scale.body = body;
  const smaller = styles.filter((t) => t.size < body).map((t) => t.size);
  scale.small = Math.round(sizeOf(['small']) && sizeOf(['small']) < body ? sizeOf(['small']) : smaller.length ? Math.max(...smaller) : body * 0.875);

  const lh = (list) => { const t = list.slice().sort((a, b) => (b.chars || 0) - (a.chars || 0))[0]; return t ? lineHeightRatio(t.lineHeight, t.size) : null; };
  const weight = (list, fb) => { const w = Number(heaviest(list, (t) => t.weight)); return Number.isFinite(w) && w >= 100 ? w : fb; };
  const strongWeights = bodyStyles.map((t) => Number(t.weight)).filter((w) => w >= 600);
  return {
    fonts: {
      heading: { family: headingFont.family, fallback: headingFont.fallback, kind: headingFont.kind },
      body: { family: bodyFont.family, fallback: bodyFont.fallback, kind: bodyFont.kind },
    },
    ratio,
    scale,
    lineHeight: { heading: lh(byRole(['h1']).length ? byRole(['h1']) : headingStyles) || 1.2, body: lh(bodyStyles) || 1.5 },
    weights: { heading: weight(headingStyles, 700), body: weight(bodyStyles, 400), strong: strongWeights.length ? Math.max(...strongWeights) : 700 },
  };
}

// ---- spacing, radius, shadow, motion, layout ----

/** Base unit: 8 or 4 when most values are multiples of it, otherwise the most common small value. Scale: up to 10 values on that grid. */
function spacingTokens(values) {
  const list = values.filter((v) => v.value >= 2 && v.value <= 160); // 1px is a border, not spacing
  const total = list.reduce((s, v) => s + v.count, 0) || 1;
  const share = (n) => list.filter((v) => v.value % n === 0).reduce((s, v) => s + v.count, 0) / total;
  let base;
  if (share(8) > 0.5) base = 8;
  else if (share(4) > 0.5) base = 4;
  else base = Math.round((list.filter((v) => v.value >= 2 && v.value <= 16).sort((a, b) => b.count - a.count)[0] || { value: 4 }).value);
  const onGrid = list.filter((v) => (base === 4 || base === 8 ? v.value % 4 === 0 : true)).sort((a, b) => b.count - a.count);
  const scale = [...new Set([base, ...onGrid.map((v) => Math.round(v.value))])].slice(0, 10).sort((a, b) => a - b);
  return { base, scale };
}

function radiusTokens(values) {
  // 50px and up rounds a button or badge into a pill or circle: that is --radius-pill, not a size step
  const top = values.filter((v) => v.value > 0 && v.value < 50).sort((a, b) => b.count - a.count).slice(0, 3).map((v) => Math.round(v.value));
  const sorted = [...new Set(top)].sort((a, b) => a - b);
  let sm; let md; let lg;
  if (sorted.length >= 3) [sm, md, lg] = sorted;
  else if (sorted.length === 2) { [sm, md] = sorted; lg = md * 2; }
  else if (sorted.length === 1) { md = sorted[0]; sm = Math.max(1, Math.round(md / 2)); lg = md * 2; }
  else { sm = 0; md = 0; lg = 0; }
  return { sm, md, lg, pill: 999 };
}

const blurOf = (shadow) => { const nums = String(shadow).replace(/rgba?\([^)]*\)/g, '').match(/-?[\d.]+px/g) || []; return parseFloat(nums[2] || '0'); };

function shadowTokens(values) {
  const top = values.filter((v) => v.value && v.value !== 'none' && !/inset/.test(v.value)).slice(0, 3).map((v) => v.value);
  const names = ['sm', 'md', 'lg'];
  return Object.fromEntries(top.sort((a, b) => blurOf(a) - blurOf(b)).map((v, i) => [names[i], v]));
}

function motionTokens(desktop) {
  const durations = sumCounts(desktop.map((c) => c.motion && c.motion.durations)).filter((d) => d.value > 0 && d.value <= 2000);
  const easings = sumCounts(desktop.map((c) => c.motion && c.motion.easings)).filter((e) => e.value);
  return { duration: durations.length ? Number(durations[0].value) : 200, easing: easings.length ? easings[0].value : 'ease' };
}

function layoutTokens(desktop, all, spacing) {
  const containers = sumCounts(desktop.map((c) => c.layout && c.layout.containers));
  const columns = sumCounts(desktop.map((c) => c.layout && c.layout.columns));
  const bps = sumCounts(all.map((c) => c.breakpoints)).map((b) => Number(String(b.value).split(':')[1])).filter((n) => n >= 320 && n <= 1800);
  const picked = [...new Set(bps)].slice(0, 3).sort((a, b) => a - b);
  const breakpoints = picked.length ? Object.fromEntries(picked.map((n, i) => [['sm', 'md', 'lg'][picked.length === 1 ? 1 : picked.length === 2 ? i + 1 : i], n])) : { ...DEFAULT_BREAKPOINTS };
  const gutter = spacing.scale.filter((n) => n >= 16 && n <= 40).sort((a, b) => Math.abs(a - 24) - Math.abs(b - 24))[0] || 24;
  return {
    container: containers.length ? Number(containers[0].value) : 1200,
    gutter,
    columns: columns.length ? Number(columns[0].value) : 12,
    breakpoints,
    ...(picked.length ? {} : { breakpointsGuessed: true }),
  };
}

/** Every page's collector output -> tokens (method 'measured'). `captures`: [{ width, computed }]; the 1440 ones are read for most tokens. */
function buildTokens(captures) {
  const withData = (captures || []).filter((c) => c && c.computed);
  if (!withData.length) throw new Error('Nothing was measured: no page could be read.');
  const widest = Math.max(...withData.map((c) => c.width || 0));
  const desktop = withData.filter((c) => (c.width || 0) === widest).map((c) => c.computed);
  const all = withData.map((c) => c.computed);
  const spacing = spacingTokens(sumCounts(desktop.map((c) => c.spacing)).map((v) => ({ value: Number(v.value), count: v.count })));
  return {
    method: 'measured',
    colors: colourTokens(desktop),
    typography: typeTokens(desktop),
    spacing,
    radius: radiusTokens(sumCounts(desktop.map((c) => c.radius)).map((v) => ({ value: Number(v.value), count: v.count }))),
    shadow: shadowTokens(sumCounts(desktop.map((c) => c.shadows))),
    layout: layoutTokens(desktop, all, spacing),
    motion: motionTokens(desktop),
  };
}

/**
 * The vision model's estimate for a screenshot design (already range-checked by analysis.js) -> tokens in buildTokens' shape, with
 * contrast worked out by code and method 'estimated'. `e`: { colors: { role: hex }, typography: { headingFamily, headingKind, bodyFamily,
 * bodyKind, scale, lineHeight, weights }, spacingBase, radius: { sm, md, lg }, shadow: { sm?, md? }, layout: { container, columns } }.
 */
function finishTokens(e) {
  const bg = e.colors.background;
  const colors = { background: { value: bg.toUpperCase(), contrast: null } };
  for (const [role, v] of Object.entries(e.colors)) {
    if (role === 'background' || !v) continue;
    const against = role === 'primary-contrast' ? e.colors.primary : bg;
    colors[role] = { value: v.toUpperCase(), contrast: contrast(v, against) };
  }
  if (!colors['primary-contrast'] && colors.primary) {
    const pc = contrast('#FFFFFF', colors.primary.value) >= contrast('#111111', colors.primary.value) ? '#FFFFFF' : '#111111';
    colors['primary-contrast'] = { value: pc, contrast: contrast(pc, colors.primary.value) };
  }
  const t = e.typography;
  const body = t.scale.body;
  const ratio = detectRatio(body, ['h1', 'h2', 'h3', 'h4'].map((k) => t.scale[k]).filter(Boolean));
  const base = e.spacingBase;
  const scale = [0.5, 1, 1.5, 2, 3, 4, 6, 8, 12, 16].map((m) => Math.round(base * m)).filter((n, i, a) => n > 0 && a.indexOf(n) === i);
  return {
    method: 'estimated',
    colors,
    typography: {
      fonts: {
        heading: { family: t.headingFamily, fallback: FALLBACKS[t.headingKind] || FALLBACKS.sans, kind: t.headingKind || 'sans' },
        body: { family: t.bodyFamily, fallback: FALLBACKS[t.bodyKind] || FALLBACKS.sans, kind: t.bodyKind || 'sans' },
      },
      ratio,
      scale: t.scale,
      lineHeight: t.lineHeight,
      weights: { strong: 700, ...t.weights },
    },
    spacing: { base, scale },
    radius: { ...e.radius, pill: 999 },
    shadow: e.shadow || {},
    layout: { container: e.layout.container, gutter: scale.find((n) => n >= 16 && n <= 40) || 24, columns: e.layout.columns, breakpoints: { ...DEFAULT_BREAKPOINTS }, breakpointsGuessed: true },
    motion: { duration: 200, easing: 'ease' },
  };
}

module.exports = {
  buildTokens, finishTokens, cluster, deltaE, contrast, chroma, parseColour, hex, detectRatio, spacingTokens, radiusTokens, familyOf, FALLBACKS,
};

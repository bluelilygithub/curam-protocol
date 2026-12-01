'use strict';

// Design Lifter's style collector: runs INSIDE the rendered page (page.evaluate), so it must not use anything from this file's scope.
// It walks the visible elements and returns what code needs to work out the design tokens (docs/design-lifter.md, "Capture"):
// colours with area weights (a background counts only where it shows, not under other painted boxes), text styles by role, spacing / radius / shadow / motion values with counts, container widths and grid
// columns, @font-face families with the hosts they load from, media-query breakpoints, component candidates with their boxes and
// computed styles, and short text samples (each at most 160 characters; nothing longer leaves the page).
// Test: node server/services/designLifter/collector.test.js (runs it in Chromium against the fixture pages).

/* eslint-disable no-restricted-globals */
function collectStyles() {
  const MAX_ELEMENTS = 5000;
  const SAMPLE_MAX = 160;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docTop = (r) => Math.round(r.top + window.scrollY);

  // One spelling per colour: #rrggbb, or rgba(...) when see-through. Painted on a 1x1 canvas and read back, because the browser returns
  // modern colours (oklch(), lab(), color(...)) as they were written, and those were being dropped (dorothystonersuitcase.com, 2026-12-01).
  const canvas = document.createElement('canvas');
  canvas.width = 1; canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const seen = new Map();
  const colourOf = (v) => {
    if (!v || v === 'transparent') return null;
    if (seen.has(v)) return seen.get(v);
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    const hexOf = (n) => n.toString(16).padStart(2, '0');
    const out = a === 0 ? null : a === 255 ? `#${hexOf(r)}${hexOf(g)}${hexOf(b)}` : `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 100) / 100})`;
    seen.set(v, out);
    return out;
  };
  const bump = (map, key, by = 1) => { if (key != null && key !== '') map.set(key, (map.get(key) || 0) + by); };
  const list = (map, name = 'value') => [...map.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ [name]: k, count: Math.round(n) }));
  const cut = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, SAMPLE_MAX);
  const px = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : null; };

  const colours = { background: new Map(), text: new Map(), border: new Map() };
  const painted = new Map(); // element -> { colour, area still showing }
  const textStyles = new Map();
  const spacing = new Map();
  const radius = new Map();
  const shadows = new Map();
  const durations = new Map();
  const easings = new Map();
  const containers = new Map();
  const columns = new Map();

  const visible = (el, cs, r) => r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0;
  const ownText = (el) => Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
  const roleOf = (el, cs) => {
    const tag = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) return tag;
    if (el.closest('nav')) return 'nav';
    if (tag === 'button' || (tag === 'a' && colourOf(cs.backgroundColor))) return 'button';
    if (tag === 'small' || el.closest('small, figcaption, footer')) return 'small';
    return 'body';
  };

  const all = [document.documentElement, ...(document.body ? [document.body, ...document.body.querySelectorAll('*')] : [])].slice(0, MAX_ELEMENTS);
  for (const el of all) {
    const tag = el.tagName.toLowerCase();
    if (['script', 'style', 'noscript', 'template', 'svg', 'path', 'meta', 'link'].includes(tag)) continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (!visible(el, cs, r)) continue;
    // only the part inside the window's width counts (off-screen slides do not)
    const area = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * r.height;
    const bg = colourOf(cs.backgroundColor);
    if (bg) {
      // a background only shows where nothing solid is painted over it: take this box out of the nearest painted box around it
      if (!/^rgba/.test(bg)) {
        let up = el.parentElement;
        while (up && !painted.has(up)) up = up.parentElement;
        if (up) painted.get(up).area -= area;
      }
      painted.set(el, { colour: bg, area });
    }
    if (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') bump(colours.border, colourOf(cs.borderTopColor), r.width + r.height);

    const text = ownText(el);
    if (text) {
      const size = px(cs.fontSize);
      bump(colours.text, colourOf(cs.color), text.length * size * size);
      const role = roleOf(el, cs);
      const key = JSON.stringify([role, cs.fontFamily, size, cs.fontWeight, cs.lineHeight, cs.letterSpacing, cs.textTransform]);
      bump(textStyles, key, text.length);
    }

    for (const prop of ['marginTop', 'marginBottom', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'rowGap', 'columnGap']) {
      const v = px(cs[prop]);
      if (v > 0 && v < 400) bump(spacing, v);
    }
    const rad = px(cs.borderTopLeftRadius);
    if (rad > 0) bump(radius, rad);
    if (cs.boxShadow && cs.boxShadow !== 'none') bump(shadows, cs.boxShadow);
    for (const [prop, map] of [['transitionDuration', durations], ['animationDuration', durations]]) {
      String(cs[prop]).split(',').map((s) => s.trim()).forEach((d) => {
        const ms = d.endsWith('ms') ? parseFloat(d) : parseFloat(d) * 1000;
        if (ms > 0) bump(map, Math.round(ms));
      });
    }
    if (cs.transitionDuration !== '0s') String(cs.transitionTimingFunction).split(/,(?![^(]*\))/).forEach((e) => bump(easings, e.trim()));

    // a centred box narrower than the window is a content container
    const ml = px(cs.marginLeft);
    const mr = px(cs.marginRight);
    if (r.width >= 480 && r.width < vw - 20 && ml > 0 && Math.abs(ml - mr) <= 2) bump(containers, Math.round(r.width));
    if (cs.display === 'grid' || cs.display === 'inline-grid') {
      const n = cs.gridTemplateColumns.split(/\s+(?![^(]*\))/).filter(Boolean).length;
      if (n > 1) bump(columns, n);
    }
  }

  for (const { colour, area } of painted.values()) if (area > 0) bump(colours.background, colour, area);

  const text = [...textStyles.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([k, chars]) => {
    const [role, family, size, weight, lineHeight, letterSpacing, transform] = JSON.parse(k);
    return { role, family, size, weight: Number(weight) || weight, lineHeight, letterSpacing, transform, chars };
  });

  // Fonts: @font-face rules we can read, plus the font files the page actually downloaded (cross-origin sheets cannot be read).
  const fontFaces = new Map();
  const breakpoints = new Map();
  const walkRules = (rules) => {
    for (const rule of Array.from(rules || [])) {
      if (rule.type === 5) { // CSSFontFaceRule
        const family = String(rule.style.getPropertyValue('font-family')).replace(/["']/g, '').trim();
        const hosts = (String(rule.style.getPropertyValue('src')).match(/url\(["']?([^"')]+)/g) || [])
          .map((u) => { try { return new URL(u.replace(/^url\(["']?/, ''), rule.parentStyleSheet && rule.parentStyleSheet.href || location.href).hostname; } catch { return null; } })
          .filter(Boolean);
        if (family) fontFaces.set(family, [...new Set([...(fontFaces.get(family) || []), ...hosts])]);
      } else if (rule.type === 4) { // CSSMediaRule
        const cond = String(rule.conditionText || (rule.media && rule.media.mediaText) || '');
        const px = (n, unit) => Math.round(unit === 'px' ? Number(n) : Number(n) * 16);
        for (const [, kind, n, unit] of cond.matchAll(/(min|max)-width:\s*([\d.]+)(px|em|rem)/g)) bump(breakpoints, `${kind}:${px(n, unit)}`);
        // the newer range form: (width >= 48rem), (width < 640px)
        for (const [, op, n, unit] of cond.matchAll(/width\s*(>=|>|<=|<)\s*([\d.]+)(px|em|rem)/g)) bump(breakpoints, `${op.startsWith('>') ? 'min' : 'max'}:${px(n, unit)}`);
        walkRules(rule.cssRules);
      } else if (rule.cssRules) walkRules(rule.cssRules);
    }
  };
  let blockedSheets = 0;
  for (const sheet of Array.from(document.styleSheets)) {
    try { walkRules(sheet.cssRules); } catch { blockedSheets += 1; }
  }
  const fontFiles = performance.getEntriesByType('resource')
    .filter((e) => /\.(woff2?|ttf|otf)(\?|$)/i.test(e.name) || e.initiatorType === 'css' && /fonts\.(googleapis|gstatic)\.com|use\.typekit\.net|fonts\.adobe/.test(e.name))
    .map((e) => { try { return new URL(e.name).hostname; } catch { return null; } })
    .filter(Boolean);
  const loadedFamilies = document.fonts ? Array.from(document.fonts).filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, '')) : [];

  // Component candidates: boxes in page coordinates and the styles a builder needs.
  const STYLE_KEYS = ['color', 'backgroundColor', 'borderTopColor', 'borderTopWidth', 'borderTopLeftRadius', 'boxShadow', 'paddingTop', 'paddingRight',
    'paddingBottom', 'paddingLeft', 'fontFamily', 'fontSize', 'fontWeight', 'letterSpacing', 'textTransform', 'lineHeight', 'gap', 'height', 'position'];
  const describe = (kind, el, extra = {}) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const style = {};
    STYLE_KEYS.forEach((k) => { style[k] = cs[k]; });
    return { kind, tag: el.tagName.toLowerCase(), box: { x: Math.round(r.left + window.scrollX), y: docTop(r), w: Math.round(r.width), h: Math.round(r.height) }, style, ...extra };
  };
  const isShown = (el) => { const cs = getComputedStyle(el); return visible(el, cs, el.getBoundingClientRect()); };
  const components = [];
  const header = document.querySelector('header, [role="banner"]') || (document.querySelector('nav') && document.querySelector('nav').parentElement);
  if (header && isShown(header)) components.push(describe('header', header));
  const nav = document.querySelector('nav');
  if (nav && isShown(nav)) components.push(describe('nav', nav));
  const headerBottom = header ? header.getBoundingClientRect().bottom + window.scrollY : 0;
  const hero = all.find((el) => {
    if (el === document.documentElement || el === document.body) return false;
    if (header && (el === header || header.contains(el) || el.contains(header))) return false;
    const r = el.getBoundingClientRect();
    return r.width >= vw * 0.9 && r.height >= 250 && docTop(r) >= headerBottom - 5 && docTop(r) < vh && isShown(el);
  });
  if (hero) components.push(describe('hero', hero));
  const buttonSeen = new Set();
  for (const el of document.querySelectorAll('button, a, input[type="submit"]')) {
    if (buttonSeen.size >= 6 || !isShown(el)) continue;
    const cs = getComputedStyle(el);
    const filled = !!colourOf(cs.backgroundColor);
    const outlined = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none';
    if (!filled && !outlined) continue;
    const sig = [cs.backgroundColor, cs.color, cs.borderTopColor, cs.borderTopLeftRadius, cs.paddingTop].join('|');
    if (buttonSeen.has(sig)) continue;
    buttonSeen.add(sig);
    components.push(describe('button', el, { variant: filled ? 'filled' : 'outline' }));
  }
  // cards: three or more siblings of the same kind that look like boxes
  let cardGroups = 0;
  for (const parent of all) {
    if (cardGroups >= 3) break;
    const kids = Array.from(parent.children).filter(isShown);
    if (kids.length < 3) continue;
    const sig = (k) => `${k.tagName}.${k.className}`;
    const same = kids.filter((k) => sig(k) === sig(kids[0]));
    if (same.length < 3) continue;
    const cs = getComputedStyle(kids[0]);
    const boxy = colourOf(cs.backgroundColor) || parseFloat(cs.borderTopWidth) > 0 || cs.boxShadow !== 'none' || parseFloat(cs.borderTopLeftRadius) > 0;
    const r = kids[0].getBoundingClientRect();
    if (!boxy || r.width < 120 || r.height < 80) continue;
    components.push(describe('card', kids[0], { count: same.length }));
    cardGroups += 1;
  }
  Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="submit"]), textarea, select')).filter(isShown).slice(0, 4)
    .forEach((el) => components.push(describe('input', el)));
  const footer = document.querySelector('footer, [role="contentinfo"]');
  if (footer && isShown(footer)) components.push(describe('footer', footer));

  // Text samples for the voice analysis only.
  const firstText = (sel, min = 1) => Array.from(document.querySelectorAll(sel)).map((e) => cut(e.innerText)).find((t) => t.length >= min) || '';
  const samples = {
    headline: firstText('h1'),
    subhead: firstText('h2'),
    button: Array.from(document.querySelectorAll('button, a')).filter((e) => isShown(e) && colourOf(getComputedStyle(e).backgroundColor)).map((e) => cut(e.innerText)).find(Boolean) || '',
    paragraph: firstText('p', 60),
  };

  return {
    viewport: { width: vw, height: vh },
    pageHeight: document.documentElement.scrollHeight,
    title: cut(document.title),
    colours: {
      background: list(colours.background).slice(0, 40),
      text: list(colours.text).slice(0, 30),
      border: list(colours.border).slice(0, 20),
    },
    text,
    spacing: list(spacing).slice(0, 40),
    radius: list(radius).slice(0, 20),
    shadows: list(shadows).slice(0, 10),
    motion: { durations: list(durations).slice(0, 10), easings: list(easings).slice(0, 10) },
    layout: { containers: list(containers).slice(0, 10), columns: list(columns).slice(0, 10) },
    fonts: {
      faces: [...fontFaces.entries()].map(([family, hosts]) => ({ family, hosts })),
      fileHosts: [...new Set(fontFiles)],
      loaded: [...new Set(loadedFamilies)],
    },
    breakpoints: list(breakpoints).slice(0, 20),
    blockedSheets,
    components,
    samples,
  };
}

module.exports = { collectStyles };

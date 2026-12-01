'use strict';

// Design Lifter copy check (docs/design-lifter.md, "Building pages"): a built page must not reuse the source site's wording or name.
//  - overlap: 6-word shingles of the page's visible text against the stored text samples (each sample at most 160 characters). Any shared
//    run of 6 words is reported; common short phrases ("contact us today") are under 6 words and never match on their own.
//  - brand: the source's name (the main part of its domain, e.g. "acmeplumbing" from www.acmeplumbing.com.au, at least 4 letters, or
//    the design's own "Inspired by X" X) as a whole word. The build retries once when it appears; code then replaces what is left.
// Test: node server/services/designLifter/copyOverlap.test.js

const SHINGLE = 6;

const words = (text) => String(text || '').toLowerCase().replace(/&[a-z]+;/g, ' ').replace(/[^\p{L}\p{N}']+/gu, ' ').trim().split(/\s+/).filter(Boolean);

function shingles(text) {
  const w = words(text);
  const out = new Set();
  for (let i = 0; i + SHINGLE <= w.length; i += 1) out.add(w.slice(i, i + SHINGLE).join(' '));
  return out;
}

/** The visible text of a page (no <head>, <style>, tags or attributes). */
function textOf(html) {
  return String(html || '')
    .replace(/<head[\s\S]*?<\/head>/i, ' ')
    .replace(/<(style|script|noscript)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The source's brand word from its address, or null. */
function brandOf(sourceUrl) {
  try {
    const host = new URL(sourceUrl).hostname.toLowerCase().replace(/^www\./, '');
    const label = host.split('.')[0];
    return label && label.length >= 4 && /^[a-z0-9-]+$/.test(label) ? label : null;
  } catch { return null; }
}

const brandRe = (brand) => new RegExp(`(?<![\\p{L}\\p{N}])${brand.replace(/[-]/g, '[-\\s]?').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu');

/** { phrases: [shared 6-word runs], brand: true|false } */
function checkCopy(html, { samples = [], brand = null } = {}) {
  const page = shingles(textOf(html));
  const source = new Set(samples.flatMap((s) => [...shingles(s.text || s)]));
  const phrases = [...page].filter((s) => source.has(s)).slice(0, 10);
  return { phrases, brand: Boolean(brand) && brandRe(brand).test(textOf(html)) };
}

/** Replaces the brand word in the page's visible text (not in tags or attributes) with `replacement`. */
function replaceBrand(html, brand, replacement) {
  if (!brand) return html;
  const re = brandRe(brand);
  const [head, body] = String(html).split(/(?=<body[\s>])/i);
  const fix = (s) => s.replace(/>([^<]+)</g, (m, text) => `>${text.replace(re, replacement)}<`);
  return body === undefined ? fix(head) : head + fix(body);
}

module.exports = { checkCopy, replaceBrand, brandOf, textOf, shingles, SHINGLE };

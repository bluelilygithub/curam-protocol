'use strict';

// Design Lifter token lint (docs/design-lifter.md, "Building pages"): a built page must take its colours and sizes from tokens.css.
// Counts the raw colour values (#hex, rgb(), hsl()) and lengths (px, rem, em) in <style> blocks and style="" attributes that are not
// var(--...). Not counted: 0, hairlines (1-2px, as in the analysis check), media-query conditions (CSS cannot use variables there)
// and values inside var() fallbacks. Above LIMIT the build retries once with the list; otherwise the page is saved with a warning.
// Test: node server/services/designLifter/tokenLint.test.js

const LIMIT = 5;

/** The CSS of a page: every <style> block and style attribute. */
function cssOf(html) {
  const blocks = [...String(html).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  const attrs = [...String(html).matchAll(/\sstyle\s*=\s*("([^"]*)"|'([^']*)')/gi)].map((m) => m[2] ?? m[3]);
  return [...blocks, ...attrs].join('\n');
}

/** { count, values: [up to 12 distinct examples] } */
function lintTokens(html) {
  let css = cssOf(html)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@media[^{]*\{/gi, '@media{')       // the conditions, not the rules inside
    .replace(/@import[^;]*;/gi, '');
  // drop var(...) including nested fallbacks, innermost first
  for (let i = 0; i < 4; i += 1) css = css.replace(/var\(\s*--[\w-]+\s*(,(?:[^()]|\([^()]*\))*)?\)/g, 'V');
  const found = [];
  for (const m of css.matchAll(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)/gi)) found.push(m[0]);
  for (const m of css.matchAll(/(?<![\w.-])(-?\d*\.?\d+)(px|rem|em)\b/gi)) {
    const n = Math.abs(parseFloat(m[1]));
    if (n === 0 || (m[2].toLowerCase() === 'px' && n <= 2)) continue;
    found.push(m[0]);
  }
  return { count: found.length, values: [...new Set(found)].slice(0, 12) };
}

module.exports = { lintTokens, cssOf, LIMIT };

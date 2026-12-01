'use strict';

// Design Lifter page sanitiser (docs/design-lifter.md, "Building pages"): the model's HTML is untrusted, so it goes through jsdom +
// DOMPurify before anything stores or shows it. Removed: <script>, <iframe>, <object>, <embed>, <base>, every on* attribute,
// javascript: and other unsafe URLs (DOMPurify's own rules), stylesheets from anywhere but tokens.css and Google Fonts (links and
// @import), and pictures from the internet (only data: and the slot placeholders stay). Forms stay, without an action.
// Test: node server/services/designLifter/sanitize.test.js

const GOOGLE_CSS = /^https:\/\/fonts\.googleapis\.com\//i;
const GOOGLE_FILES = /^https:\/\/fonts\.gstatic\.com\/?/i;
const TOKENS = /^(\.\.\/|\.\/)?tokens\.css$/i;

let purify = null;
function getPurify() {
  if (purify) return purify;
  const { JSDOM } = require('jsdom');
  purify = require('dompurify')(new JSDOM('').window);
  purify.addHook('uponSanitizeElement', (node, data) => {
    if (data.tagName === 'link') {
      const rel = String(node.getAttribute('rel') || '').toLowerCase();
      const href = String(node.getAttribute('href') || '').trim();
      const ok = rel === 'stylesheet' ? (TOKENS.test(href) || GOOGLE_CSS.test(href)) : rel === 'preconnect' ? (GOOGLE_CSS.test(href) || GOOGLE_FILES.test(href)) : false;
      if (!ok) node.parentNode && node.parentNode.removeChild(node);
    }
    if (data.tagName === 'style') {
      // only Google Fonts may be @imported
      node.textContent = String(node.textContent || '').replace(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)["']?\s*\)?[^;]*;/gi, (m, url) => (GOOGLE_CSS.test(url) ? m : ''));
    }
    if (data.tagName === 'img') {
      const src = String(node.getAttribute('src') || '').trim();
      if (!/^data:image\//i.test(src) && !node.hasAttribute('data-dl-slot')) node.setAttribute('src', '');
      if (node.hasAttribute('srcset')) node.removeAttribute('srcset');
    }
    if (data.tagName === 'form') node.removeAttribute('action');
  });
  purify.addHook('uponSanitizeAttribute', (node, data) => {
    // inline styles may not pull anything from the internet either
    if (data.attrName === 'style' && /url\(\s*["']?\s*(https?:|\/\/)/i.test(data.attrValue)) data.attrValue = data.attrValue.replace(/url\([^)]*\)/gi, 'none');
  });
  return purify;
}

/** Untrusted HTML -> one safe HTML document (with its doctype). */
function sanitizePage(raw) {
  let html = String(raw || '').trim().replace(/^```(?:html)?\s*/i, '').replace(/```\s*$/, '');
  const start = html.search(/<!doctype html|<html[\s>]/i);
  if (start > 0) html = html.slice(start);
  const end = html.toLowerCase().lastIndexOf('</html>');
  if (end > 0) html = html.slice(0, end + 7);
  const clean = getPurify().sanitize(html, {
    WHOLE_DOCUMENT: true,
    ADD_TAGS: ['link', 'meta', 'style'],
    ADD_ATTR: ['data-dl-slot', 'rel', 'href', 'charset', 'content', 'lang', 'name', 'property', 'target', 'aria-label', 'aria-hidden', 'role', 'loading'],
    FORBID_TAGS: ['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'base', 'applet', 'portal'],
    FORBID_ATTR: ['formaction', 'action', 'srcdoc', 'ping'],
  });
  return `<!doctype html>\n${clean}`;
}

module.exports = { sanitizePage };

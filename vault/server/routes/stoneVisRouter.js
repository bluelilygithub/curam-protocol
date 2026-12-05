'use strict';

// Stone Visualiser (Finestone prototype): the public, static bundle built from stone-visualiser/ into dist/stone-visualiser/. Files only: no login,
// no database, no API calls, no cookies. A copy of cellarLiteRouter.js (kept separate so Cellar, live on a client's site, is never touched by it).
// Mounted in server/index.js BEFORE helmet and requireAuth.
//
// STONE_VIS_FRAME_ANCESTORS: origins allowed to embed it, space or comma separated. Unset = only Vault itself can frame it.
// Docs: docs/stone-visualiser.md.

const express = require('express');
const fs = require('fs');
const path = require('path');

const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

/** Parse the allow-list: keep valid origins, report the rest (never put an unchecked string into a header). */
function parseFrameAncestors(raw) {
  const valid = [], rejected = [];
  for (const token of String(raw || '').split(/[\s,]+/).filter(Boolean)) (ORIGIN.test(token) ? valid : rejected).push(token.toLowerCase());
  return { valid, rejected };
}

/** The page's own Content-Security-Policy: everything from itself, nothing external, and only the named sites may frame it. */
function pageCsp(frameAncestors) {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'", // React sets inline styles
    "img-src 'self' data: blob:",
    "worker-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self' blob:", // three.js loads textures and HDRIs with fetch
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    `frame-ancestors ${["'self'", ...frameAncestors].join(' ')}`,
  ].join('; ');
}

/**
 * @param {{ dir: string, frameAncestors?: string }} opts  dir = the built folder (contains index.html), frameAncestors = the raw env value
 * @returns an Express router for /stone-visualiser
 */
function createStoneVisRouter({ dir, frameAncestors = '', log = () => {} }) {
  const router = express.Router();
  const { valid, rejected } = parseFrameAncestors(frameAncestors);
  if (rejected.length) log(`[stone-visualiser] ignoring invalid STONE_VIS_FRAME_ANCESTORS entries: ${rejected.join(' ')}`);
  const csp = pageCsp(valid);

  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).set('Allow', 'GET, HEAD').end();
    res.set({
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    // an old X-Frame-Options would stop the embed even where frame-ancestors allows it, so none is sent here
    res.removeHeader('X-Frame-Options');
    next();
  });

  router.use(express.static(dir, {
    index: 'index.html',
    redirect: true, // /stone-visualiser -> /stone-visualiser/ so the page's relative asset paths resolve
    fallthrough: false,
    setHeaders(res, file) {
      // only Vite's hashed files under assets/ are immutable; slab photos and HDRIs keep their names when replaced, so they revalidate
      if (path.basename(path.dirname(file)) === 'assets') res.set('Cache-Control', 'public, max-age=31536000, immutable');
      else res.set('Cache-Control', 'no-cache');
    },
  }));
  // a missing or refused file is a plain 4xx, never Vault's own app (and never a stack trace)
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    const status = [400, 403, 404].includes(err && (err.status || err.statusCode)) ? (err.status || err.statusCode) : 500;
    res.status(status).type('text/plain').send(status === 404 ? 'Not found' : status === 500 ? 'Server error' : 'Bad request');
  });
  return router;
}

/** Mount helper for index.js: only when the bundle has been built. */
function stoneVisAvailable(dir) {
  try { return fs.existsSync(path.join(dir, 'index.html')); } catch { return false; }
}

module.exports = { createStoneVisRouter, stoneVisAvailable, parseFrameAncestors };

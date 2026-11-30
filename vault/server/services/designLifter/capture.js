'use strict';

// One Design Lifter page capture: open a public page in headless Chromium, let it settle (network idle, web fonts loaded), click away a
// cookie banner when a simple rule finds one, then at each width (1440 desktop, 390 phone) scroll through, run the style collector and
// take a full-page JPEG. The safety rules are renderPage.js's own (guardContext: every request checked with checkSsrf; the final address
// checked again). Unlike renderPage, fonts load (the type is what we are measuring); video and sound do not.
// Test: node server/services/designLifter/collector.test.js (runs this against local fixture pages).

const { guardContext, openPage, assertPublicFinalUrl, USER_AGENTS, SETTLE_TIMEOUT_MS } = require('../restyle/renderPage');
const { BLOCKED_TITLE } = require('../restyle/pageFetch');
const { scrollThrough, MAX_SHOT_HEIGHT } = require('../geoCheck/capture');
const { collectStyles } = require('./collector');

const WIDTHS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const FONTS_TIMEOUT_MS = 5000;

// Accept buttons inside something that calls itself a cookie / consent box, plus the two banner makers most sites use.
function dismissCookies() {
  const known = document.querySelector('#onetrust-accept-btn-handler, #CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll, #CybotCookiebotDialogBodyButtonAccept');
  if (known) { known.click(); return true; }
  const boxes = Array.from(document.querySelectorAll('[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], [id*="gdpr" i], [aria-label*="cookie" i]'));
  for (const box of boxes) {
    const btn = Array.from(box.querySelectorAll('button, a, [role="button"]'))
      .find((b) => /^\s*(accept( all)?( cookies)?|agree|i agree|ok|okay|got it|allow( all)?)\s*$/i.test(b.innerText || ''));
    if (btn) { btn.click(); return true; }
  }
  return false;
}

/**
 * @param {string} url  a public http(s) address already checked with checkSsrf by the caller (file:// only in tests, with allowFile)
 * @param {{browser}} deps  an open Chromium (one per design run, closed by the caller)
 * @returns {Promise<{finalUrl, status, blocked, cookieDismissed, shots: Array<{width, height, cut, image: Buffer, computed}>}>}
 */
async function capturePage(url, { browser, allowFile = false }) {
  const context = await browser.newContext({
    viewport: WIDTHS[0], deviceScaleFactor: 1, locale: 'en-AU', userAgent: USER_AGENTS[0],
    acceptDownloads: false, serviceWorkers: 'block', javaScriptEnabled: true,
  });
  try {
    if (allowFile) await context.route(/^https?:/, (route) => route.abort()); // test fixtures stay offline
    else await guardContext(context, new Set(['media']));
    const page = await context.newPage();
    const opened = await openPage(page, url);
    // A site that cuts the connection is refusing automated browsers; Design Lifter does not try to get round that.
    if (opened.dropped) throw new Error('Connection dropped: the website refuses automated browsers. Take screenshots of it instead and use “From screenshots”.');
    const status = opened.response ? opened.response.status() : 0;
    if (status >= 400) throw new Error(`The site answered ${status} for this page.`);
    await page.waitForLoadState('networkidle', { timeout: SETTLE_TIMEOUT_MS }).catch(() => {});
    const finalUrl = page.url();
    if (!allowFile) await assertPublicFinalUrl(finalUrl);
    const cookieDismissed = await page.evaluate(dismissCookies).catch(() => false);
    if (cookieDismissed) await page.waitForTimeout(600);
    const shots = [];
    for (const [i, size] of WIDTHS.entries()) {
      if (i > 0) { await page.setViewportSize(size); await page.waitForTimeout(500); }
      await scrollThrough(page);
      await page.evaluate((ms) => Promise.race([document.fonts ? document.fonts.ready : null, new Promise((r) => setTimeout(r, ms))]), FONTS_TIMEOUT_MS).catch(() => {});
      const computed = await page.evaluate(collectStyles);
      const height = Math.max(1, Math.min(computed.pageHeight || size.height, MAX_SHOT_HEIGHT));
      const image = await page.screenshot({ type: 'jpeg', quality: 75, fullPage: true, timeout: 30000, clip: { x: 0, y: 0, width: size.width, height } });
      shots.push({ width: size.width, height, cut: computed.pageHeight > MAX_SHOT_HEIGHT, image, computed });
    }
    return { finalUrl, status, blocked: BLOCKED_TITLE.test(shots[0].computed.title || ''), cookieDismissed, shots };
  } finally {
    await context.close().catch(() => {});
  }
}

module.exports = { capturePage, dismissCookies, WIDTHS };

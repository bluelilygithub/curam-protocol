'use strict';

// Page speed: the page's own HTML, saved with each run so two runs can show what someone changed in the page (a new script in the head,
// loading="lazy" on the hero image, a removed preload). Raw HTML is noisy (tokens, cache-busting hashes, timestamps), so each run keeps a
// clean summary of the tags that matter and two summaries are compared, never the raw text. The raw page is kept gzipped in
// html_audits."pageSource" for the last few runs of each address (download only). Fetched by Vault through the SSRF-guarded fetcher,
// a moment before Google tests it, so it can differ from what Google saw; a block page is flagged, not summarised. docs/html-agent.md.

const zlib = require('zlib');
const { fetchDirect, decodeEntities } = require('./htmlFetch');

const LIMITS = { scripts: 80, stylesheets: 60, hints: 60, images: 40, iframes: 20 };

function attrsOf(s) {
  const out = {};
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = re.exec(s))) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return out;
}

// Matching key for a file across runs: host + path, with the query and build hashes (main.3f2a1b9c.js) taken out so a rebuild of the
// same file is not reported as a new file. The ?ver= / ?v= value is kept apart so a plugin or theme update shows as an update.
function assetKey(raw, base) {
  try {
    const u = new URL(raw, base);
    return (u.hostname.replace(/^www\./, '') + u.pathname)
      .toLowerCase()
      .replace(/[.\-_~](?=[a-z0-9]*\d)[a-z0-9]{8,}(?=\.[a-z0-9]+$|\.[a-z0-9]+\/)/g, '')
      .slice(0, 300);
  } catch {
    return String(raw || '').slice(0, 300);
  }
}

function versionOf(raw, base) {
  try {
    const q = new URL(raw, base).searchParams;
    return String(q.get('ver') || q.get('v') || q.get('version') || '').slice(0, 40);
  } catch {
    return '';
  }
}

function absUrl(raw, base) {
  try { return new URL(raw, base).toString().slice(0, 400); } catch { return String(raw || '').slice(0, 400); }
}

const BLOCK_RE = /cf-challenge|challenge-platform|<title>\s*just a moment|attention required! \| cloudflare|captcha-delivery|<title>\s*access denied/i;

function summariseSource(html, baseUrl) {
  const raw = String(html || '');
  const text = raw.replace(/<!--[\s\S]*?-->/g, '');
  const headEndM = text.match(/<\/head\s*>|<body[\s>]/i);
  const headEnd = headEndM ? headEndM.index : text.length;
  const out = {
    bytes: Buffer.byteLength(raw),
    title: '', generator: '', canonical: '', robots: '',
    scripts: [], inlineScripts: { count: 0, bytes: 0 }, jsonLd: 0,
    stylesheets: [], inlineStyles: { count: 0, bytes: 0 },
    hints: [], images: [], iframes: [], trackingIds: [],
  };
  const t = text.match(/<title[^>]*>([^<]{0,300})<\/title>/i);
  if (t) out.title = decodeEntities(t[1].replace(/\s+/g, ' ').trim());

  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let m;
  while ((m = scriptRe.exec(text))) {
    const a = attrsOf(m[1]);
    const type = String(a.type || '').toLowerCase();
    if (a.src) {
      if (out.scripts.length >= LIMITS.scripts) continue;
      out.scripts.push({
        key: assetKey(a.src, baseUrl), url: absUrl(a.src, baseUrl), ver: versionOf(a.src, baseUrl),
        inHead: m.index < headEnd, async: 'async' in a, defer: 'defer' in a, module: type === 'module',
      });
    } else if (type.includes('ld+json')) {
      out.jsonLd += 1;
    } else if (!type || /javascript|module/.test(type)) {
      out.inlineScripts.count += 1;
      out.inlineScripts.bytes += Buffer.byteLength(m[2]);
    }
  }
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
  while ((m = styleRe.exec(text))) {
    out.inlineStyles.count += 1;
    out.inlineStyles.bytes += Buffer.byteLength(m[1]);
  }

  const tagRe = /<(link|img|meta|iframe)\b([^>]*)>/gi;
  while ((m = tagRe.exec(text))) {
    const tag = m[1].toLowerCase();
    const a = attrsOf(m[2]);
    if (tag === 'meta') {
      const name = String(a.name || '').toLowerCase();
      if (name === 'generator' && !out.generator) out.generator = String(a.content || '').slice(0, 120);
      if (name === 'robots' && !out.robots) out.robots = String(a.content || '').slice(0, 120);
    } else if (tag === 'link' && a.href) {
      const rels = String(a.rel || '').toLowerCase().split(/\s+/);
      if (rels.includes('canonical') && !out.canonical) out.canonical = absUrl(a.href, baseUrl);
      if (rels.includes('stylesheet') && out.stylesheets.length < LIMITS.stylesheets) {
        out.stylesheets.push({
          key: assetKey(a.href, baseUrl), url: absUrl(a.href, baseUrl), ver: versionOf(a.href, baseUrl),
          inHead: m.index < headEnd, media: String(a.media || '').slice(0, 60),
        });
      }
      const rel = ['preload', 'modulepreload', 'preconnect', 'dns-prefetch', 'prefetch'].find((r) => rels.includes(r));
      if (rel && out.hints.length < LIMITS.hints) {
        out.hints.push({
          rel, key: `${rel}:${rel === 'preconnect' || rel === 'dns-prefetch' ? assetKey(a.href, baseUrl).split('/')[0] : assetKey(a.href, baseUrl)}`,
          url: absUrl(a.href, baseUrl), as: String(a.as || '').slice(0, 20), fetchpriority: String(a.fetchpriority || '').slice(0, 10),
        });
      }
    } else if (tag === 'img' && out.images.length < LIMITS.images) {
      const src = a.src || a['data-src'] || '';
      if (!src || src.startsWith('data:')) continue;
      out.images.push({
        key: assetKey(src, baseUrl), url: absUrl(src, baseUrl),
        loading: String(a.loading || '').toLowerCase(), fetchpriority: String(a.fetchpriority || '').toLowerCase(),
        hasSize: !!(a.width && a.height), srcset: 'srcset' in a,
      });
    } else if (tag === 'iframe' && a.src && out.iframes.length < LIMITS.iframes) {
      out.iframes.push({ key: assetKey(a.src, baseUrl), url: absUrl(a.src, baseUrl) });
    }
  }
  const ids = new Set();
  const idRe = /\b(GTM-[A-Z0-9]{4,9}|G-[A-Z0-9]{6,12}|UA-\d{4,10}-\d{1,4}|AW-\d{6,12})\b/g;
  while ((m = idRe.exec(raw)) && ids.size < 20) ids.add(m[1]);
  out.trackingIds = [...ids];
  return out;
}

async function fetchPageSource(url, { fetcher = fetchDirect } = {}) {
  const fetchedAt = new Date().toISOString();
  try {
    const r = await fetcher(url, 5, 15000);
    const body = String(r.body || '');
    const status = Number(r.statusCode) || 0;
    let problem = '';
    if (status >= 400) problem = `The site answered HTTP ${status} to Vault, so its page source was not saved.`;
    else if (!/<html|<!doctype|<head|<body/i.test(body.slice(0, 4000))) problem = 'The site did not send a web page to Vault, so its page source was not saved.';
    else if (body.length < 40000 && BLOCK_RE.test(body)) problem = 'The site showed Vault a bot check or block page instead of the real page, so its page source was not saved.';
    if (problem) return { ok: false, status, fetchedAt, problem };
    return { ok: true, status, fetchedAt, finalUrl: r.finalUrl || url, html: body, summary: summariseSource(body, r.finalUrl || url) };
  } catch (err) {
    return { ok: false, status: 0, fetchedAt, problem: `Vault could not fetch the page source (${String(err.message || err).slice(0, 160)}).` };
  }
}

const gzip = (html) => zlib.gzipSync(Buffer.from(String(html), 'utf8'));
const gunzip = (buf) => zlib.gunzipSync(buf).toString('utf8');

function shortUrl(u) {
  try {
    const x = new URL(u);
    const p = x.pathname.length > 60 ? `…${x.pathname.slice(-58)}` : x.pathname;
    return `${x.hostname.replace(/^www\./, '')}${p}`;
  } catch {
    return String(u || '').slice(0, 80);
  }
}

const KB = (n) => `${Math.round(n / 1024)} KB`;

function byKey(list) {
  const map = new Map();
  for (const x of list || []) if (!map.has(x.key)) map.set(x.key, x);
  return map;
}

/**
 * What changed in the page itself between two summaries. Each change: { area, text, affects: ['LCP','FCP','TBT','CLS','SEO'] }.
 * `affects` is which timings that kind of change usually moves; htmlRunCompare.js uses it to attach a change to a timing.
 */
function diffSource(prev, curr) {
  if (!prev || !curr) return [];
  const changes = [];
  const add = (area, text, affects = []) => changes.push({ area, text, affects });

  const blocking = (s) => s.inHead && !s.async && !s.defer && !s.module;
  const ps = byKey(prev.scripts);
  const cs = byKey(curr.scripts);
  for (const [k, s] of cs) {
    const old = ps.get(k);
    if (!old) {
      add('Scripts', `New script${s.inHead ? ' in the page head' : ''}${blocking(s) ? ' that blocks the page from showing' : ''}: ${shortUrl(s.url)}`,
        blocking(s) ? ['FCP', 'LCP', 'TBT'] : ['TBT']);
      continue;
    }
    if (blocking(s) && !blocking(old)) add('Scripts', `Script now blocks the page from showing (async/defer removed or moved into the head): ${shortUrl(s.url)}`, ['FCP', 'LCP', 'TBT']);
    if (!blocking(s) && blocking(old)) add('Scripts', `Script no longer blocks the page from showing (now async, deferred or moved): ${shortUrl(s.url)}`, ['FCP', 'LCP', 'TBT']);
    if (s.ver && old.ver && s.ver !== old.ver) add('Scripts', `Script updated from version ${old.ver} to ${s.ver}: ${shortUrl(s.url)}`, ['TBT']);
  }
  for (const [k, s] of ps) if (!cs.has(k)) add('Scripts', `Script removed: ${shortUrl(s.url)}`, s.inHead ? ['FCP', 'LCP', 'TBT'] : ['TBT']);

  const blockingCss = (s) => s.inHead && !/print/i.test(s.media || '');
  const pc = byKey(prev.stylesheets);
  const cc = byKey(curr.stylesheets);
  for (const [k, s] of cc) {
    const old = pc.get(k);
    if (!old) add('Stylesheets', `New stylesheet${blockingCss(s) ? ' in the page head (blocks the page from showing until it loads)' : ''}: ${shortUrl(s.url)}`, blockingCss(s) ? ['FCP', 'LCP'] : []);
    else if (s.ver && old.ver && s.ver !== old.ver) add('Stylesheets', `Stylesheet updated from version ${old.ver} to ${s.ver}: ${shortUrl(s.url)}`, ['FCP', 'LCP']);
  }
  for (const [k, s] of pc) if (!cc.has(k)) add('Stylesheets', `Stylesheet removed: ${shortUrl(s.url)}`, blockingCss(s) ? ['FCP', 'LCP'] : []);

  const ph = byKey(prev.hints);
  const ch = byKey(curr.hints);
  const hintAffects = (h) => (h.rel === 'preload' && h.as === 'image' ? ['LCP'] : h.rel === 'preload' && h.as === 'font' ? ['FCP', 'CLS'] : ['FCP', 'LCP']);
  for (const [k, h] of ch) if (!ph.has(k)) add('Loading hints', `New ${h.rel}${h.as ? ` (${h.as})` : ''}: ${shortUrl(h.url)}`, hintAffects(h));
  for (const [k, h] of ph) if (!ch.has(k)) add('Loading hints', `${h.rel}${h.as ? ` (${h.as})` : ''} removed: ${shortUrl(h.url)}`, hintAffects(h));

  const pi = byKey(prev.images);
  const firstPrev = (prev.images || [])[0];
  const firstCurr = (curr.images || [])[0];
  if (firstPrev && firstCurr && firstPrev.key !== firstCurr.key) {
    add('Images', `The first image on the page changed: ${shortUrl(firstPrev.url)} → ${shortUrl(firstCurr.url)}`, ['LCP']);
  }
  for (const img of curr.images || []) {
    const old = pi.get(img.key);
    if (!old) continue;
    if (img.loading === 'lazy' && old.loading !== 'lazy') add('Images', `loading="lazy" added to ${shortUrl(img.url)} (slows it if it is the main image)`, ['LCP']);
    if (img.loading !== 'lazy' && old.loading === 'lazy') add('Images', `loading="lazy" removed from ${shortUrl(img.url)}`, ['LCP']);
    if (img.fetchpriority !== old.fetchpriority) add('Images', `fetchpriority changed from ${old.fetchpriority || 'not set'} to ${img.fetchpriority || 'not set'} on ${shortUrl(img.url)}`, ['LCP']);
    if (old.hasSize && !img.hasSize) add('Images', `width/height removed from ${shortUrl(img.url)} (the page can jump as it loads)`, ['CLS']);
    if (!old.hasSize && img.hasSize) add('Images', `width/height added to ${shortUrl(img.url)}`, ['CLS']);
  }

  const pf = byKey(prev.iframes);
  const cf = byKey(curr.iframes);
  for (const [k, f] of cf) if (!pf.has(k)) add('Embeds', `New embedded frame: ${shortUrl(f.url)}`, ['TBT', 'LCP']);
  for (const [k, f] of pf) if (!cf.has(k)) add('Embeds', `Embedded frame removed: ${shortUrl(f.url)}`, ['TBT', 'LCP']);

  const prevIds = new Set(prev.trackingIds || []);
  const currIds = new Set(curr.trackingIds || []);
  for (const id of currIds) if (!prevIds.has(id)) add('Tracking', `New tracking tag ${id}`, ['TBT']);
  for (const id of prevIds) if (!currIds.has(id)) add('Tracking', `Tracking tag ${id} removed`, ['TBT']);

  const grew = (a, b, minBytes) => Math.abs(b - a) >= minBytes && Math.abs(b - a) >= 0.25 * Math.max(a, 1);
  if (grew(prev.inlineScripts?.bytes || 0, curr.inlineScripts?.bytes || 0, 10240)) {
    add('Page code', `JavaScript written into the page went from ${KB(prev.inlineScripts.bytes)} to ${KB(curr.inlineScripts.bytes)}`, ['TBT', 'FCP']);
  }
  if (grew(prev.inlineStyles?.bytes || 0, curr.inlineStyles?.bytes || 0, 10240)) {
    add('Page code', `CSS written into the page went from ${KB(prev.inlineStyles.bytes)} to ${KB(curr.inlineStyles.bytes)}`, ['FCP']);
  }
  if (grew(prev.bytes || 0, curr.bytes || 0, 30720)) add('Page code', `The page's HTML went from ${KB(prev.bytes)} to ${KB(curr.bytes)}`, ['FCP', 'LCP']);
  if (prev.generator !== curr.generator && (prev.generator || curr.generator)) {
    add('Platform', `Site platform changed from "${prev.generator || 'not shown'}" to "${curr.generator || 'not shown'}"`, ['FCP', 'LCP', 'TBT']);
  }
  if (prev.title !== curr.title) add('SEO', `Page title changed from "${prev.title}" to "${curr.title}"`, ['SEO']);
  if (prev.canonical !== curr.canonical) add('SEO', `Canonical address changed from ${prev.canonical || 'none'} to ${curr.canonical || 'none'}`, ['SEO']);
  if (prev.robots !== curr.robots) add('SEO', `Robots tag changed from "${prev.robots || 'none'}" to "${curr.robots || 'none'}"`, ['SEO']);
  return changes.slice(0, 60);
}

module.exports = { fetchPageSource, summariseSource, diffSource, assetKey, gzip, gunzip, shortUrl };

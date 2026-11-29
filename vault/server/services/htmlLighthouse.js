'use strict';

const https = require('https');
const { checkSsrf, normaliseHttpUrl } = require('./htmlFetch');

const METRIC_IDS = [
  'first-contentful-paint',
  'largest-contentful-paint',
  'total-blocking-time',
  'cumulative-layout-shift',
  'speed-index',
  'interactive',
];

function readPsiKey() {
  const raw = String(process.env.PAGESPEED_API_KEY || process.env.GOOGLE_PAGESPEED_API_KEY || '').trim();
  return raw.replace(/^['"]|['"]$/g, '').trim();
}

function googleErrorReason(data) {
  const details = data?.error?.details;
  if (Array.isArray(details)) {
    for (const d of details) {
      if (d && d.reason) return String(d.reason);
    }
  }
  return String(data?.error?.status || data?.error?.errors?.[0]?.reason || '');
}

function getJson(url, { timeoutMs, headers, redirectsLeft = 3 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const opts = {
      hostname: u.hostname,
      path: `${u.pathname}${u.search}`,
      method: 'GET',
      timeout: timeoutMs,
      headers: { Accept: 'application/json', ...headers },
    };
    const req = https.get(opts, (res) => {
      const loc = res.headers.location;
      if (res.statusCode >= 300 && res.statusCode < 400 && loc && redirectsLeft > 0) {
        res.resume();
        const next = loc.startsWith('http') ? loc : `${u.protocol}//${u.host}${loc}`;
        getJson(next, { timeoutMs, headers, redirectsLeft: redirectsLeft - 1 }).then(resolve, reject);
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data;
        try { data = JSON.parse(text); } catch {
          reject(new Error(`PageSpeed returned invalid JSON (HTTP ${res.statusCode})`));
          return;
        }
        resolve({ statusCode: res.statusCode, data });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('PageSpeed request timed out')); });
  });
}

function catScore(lr, id) {
  const s = lr?.categories?.[id]?.score;
  if (s == null) return null;
  return Math.round(Number(s) * 100);
}

function stripMd(s) {
  return String(s || '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ').trim();
}

function firstDocLink(s) {
  const m = String(s || '').match(/\((https?:\/\/[^)\s]+)\)/);
  return m ? m[1] : '';
}

// The audit's weight in its category score (Lighthouse sets n/a and manual audits to 0 in the result). Used by the Actions tab to
// work out how many points fixing it would add to Accessibility / Best practices / SEO.
function weightForAudit(lr, auditId) {
  for (const cat of Object.values(lr?.categories || {})) {
    const ref = (cat.auditRefs || []).find((r) => r.id === auditId);
    if (ref) return Number(ref.weight) || 0;
  }
  return 0;
}

function categoryWeights(lr) {
  const out = {};
  for (const [cid, cat] of Object.entries(lr?.categories || {})) {
    out[cid] = (cat.auditRefs || []).reduce((n, r) => n + (Number(r.weight) || 0), 0);
  }
  return out;
}

// Lighthouse 11+ gives each opportunity/diagnostic its estimated saving per metric ({ LCP: ms, FCP: ms, TBT: ms, CLS: n }).
function cleanMetricSavings(ms) {
  if (!ms || typeof ms !== 'object') return null;
  const out = {};
  for (const k of ['FCP', 'LCP', 'TBT', 'CLS', 'INP']) {
    const v = Number(ms[k]);
    if (Number.isFinite(v) && v > 0) out[k] = k === 'CLS' ? Math.round(v * 1000) / 1000 : Math.round(v);
  }
  return Object.keys(out).length ? out : null;
}

function categoryForAudit(lr, auditId) {
  const cats = lr?.categories || {};
  for (const [cid, cat] of Object.entries(cats)) {
    if ((cat.auditRefs || []).some((r) => r.id === auditId)) return cid;
  }
  return '';
}

function srcFromHtml(html) {
  const m = String(html || '').match(/\bsrc=["']([^"']+)["']/i);
  return m ? m[1] : '';
}

function flattenDetailItems(details, acc = []) {
  const items = details?.items;
  if (!Array.isArray(items)) return acc;
  for (const item of items) {
    acc.push(item);
    if (item?.subItems?.items) flattenDetailItems({ items: item.subItems.items }, acc);
  }
  return acc;
}

function itemRow(item) {
  const node = item.node && typeof item.node === 'object' ? item.node : {};
  const src = item.source && typeof item.source === 'object' ? item.source : {};
  const snippet = String(node.snippet || item.snippet || '');
  let url = item.url || src.url || (typeof item.source === 'string' ? item.source : '') || srcFromHtml(snippet);
  if (typeof url !== 'string') url = '';
  const duration = item.duration ?? item.phase ?? item.timing;
  return {
    url,
    selector: String(node.selector || item.selector || '').slice(0, 300),
    label: String(item.label || item.entity || item.name || item.subpart || node.nodeLabel || '').slice(0, 220),
    snippet: snippet.slice(0, 600),
    explanation: String(node.explanation || item.explanation || '').slice(0, 400),
    wastedMs: item.wastedMs != null ? Math.round(Number(item.wastedMs)) : null,
    wastedBytes: item.wastedBytes != null ? Math.round(Number(item.wastedBytes)) : null,
    totalBytes: item.totalBytes != null ? Math.round(Number(item.totalBytes)) : null,
    wastedPercent: item.wastedPercent != null ? Number(item.wastedPercent) : null,
    fg: item.fg || item.foreground || '',
    bg: item.bg || item.background || '',
    contrastRatio: item.contrastRatio != null ? Number(item.contrastRatio) : null,
    fontSize: item.fontSize || '',
    subpart: item.subpart || '',
    duration: duration != null && duration !== '' ? Math.round(Number(duration)) : null,
  };
}

function uniqRows(rows) {
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const k = [r.url, r.selector, r.fg, r.bg, r.subpart, r.label, r.wastedBytes, r.wastedMs].join('|');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

function tableRows(details, max = 25) {
  const raw = flattenDetailItems(details).map(itemRow).filter((r) => (
    r.url || r.selector || r.label || r.snippet || r.subpart || r.fg
  ));
  return uniqRows(raw).slice(0, max);
}

function formatItemLine(it) {
  const bits = [];
  if (it.selector) bits.push(it.selector);
  if (it.url) bits.push(it.url);
  if (it.subpart) bits.push(it.duration != null ? `${it.subpart}: ${it.duration} ms` : it.subpart);
  else if (it.label && it.label !== it.selector && it.label !== it.url) bits.push(it.label);
  if (it.fg && it.bg) {
    const ratio = it.contrastRatio != null ? ` ratio ${it.contrastRatio.toFixed(2)} (need ≥ 4.5)` : '';
    bits.push(`text ${it.fg} on ${it.bg}${ratio}`);
  }
  if (it.fontSize) bits.push(String(it.fontSize));
  if (it.wastedMs != null) bits.push(`${it.wastedMs} ms wasted`);
  if (it.wastedBytes != null) bits.push(`${it.wastedBytes} bytes unused`);
  if (it.wastedPercent != null) bits.push(`${Math.round(it.wastedPercent)}% unused`);
  if (it.explanation) bits.push(it.explanation);
  if (!bits.length && it.snippet) bits.push(it.snippet);
  return bits.join(' · ');
}

function findAudit(view, test) {
  for (const bag of [view.opportunities, view.diagnostics, view.failedAudits, view.warnings]) {
    for (const a of bag || []) {
      if (test(a)) return a;
    }
  }
  return null;
}

// Human-readable label for a Lighthouse/PSI category id, used to group work-order
// tickets so every scored category (not just Performance) gets visible coverage.
const CATEGORY_LABELS = {
  performance: 'Performance',
  accessibility: 'Accessibility',
  seo: 'SEO',
  'best-practices': 'Best practices',
};

function categoryLabel(cid) {
  return CATEGORY_LABELS[cid] || 'General';
}

// Curated tickets for a handful of well-understood, high-value patterns. These
// give more specific, code-level guidance than a generic audit description can
// (e.g. exactly which HTML attribute to add) — kept alongside, not instead of,
// full category coverage from genericTickets() below. `usedIds` is populated so
// the generic pass doesn't also emit a duplicate ticket for the same audit.
function curatedTickets(view, usedIds) {
  const tickets = [];
  const redir = findAudit(view, (a) => a.id === 'redirects');
  if (redir) {
    usedIds.add(redir.id);
    tickets.push({
      priority: 'P0',
      category: 'performance',
      title: 'Serve one host — drop the extra redirect',
      action: 'Pick one canonical host (www or apex). 301 the other to it. Set the site\'s canonical URL, sitemaps, and internal links to that host so the first HTML response is already canonical — an extra redirect hop is one of the most common largest mobile delays.',
      evidence: (redir.items || []).map(formatItemLine).filter(Boolean),
    });
  }
  const lcp = findAudit(view, (a) => /lcp-breakdown|lcp-discovery/i.test(a.id || ''));
  if (lcp) {
    usedIds.add(lcp.id);
    const hero = (lcp.items || []).map((i) => i.url || srcFromHtml(i.snippet)).find(Boolean);
    const cls = (lcp.items || []).map((i) => i.selector).find(Boolean);
    tickets.push({
      priority: 'P0',
      category: 'performance',
      title: 'Make the hero LCP image discoverable immediately',
      action: `${hero ? `Hero image: ${hero}. ` : ''}${cls ? `Selector: ${cls}. ` : ''}In the first HTML response give that <img> fetchpriority="high", width and height, and a matching <link rel="preload" as="image">. Do not lazy-load it. Compress and size it for mobile.`,
      evidence: (lcp.items || []).map(formatItemLine).filter(Boolean),
    });
  }
  const js = findAudit(view, (a) => a.id === 'unused-javascript');
  if (js) {
    usedIds.add(js.id);
    const items = js.items || [];
    const hasThirdPartyTag = items.some((i) => /gtm\.js|gtag\/js|googletagmanager|google-analytics/i.test(i.url || ''));
    tickets.push({
      priority: 'P1',
      category: 'performance',
      title: hasThirdPartyTag ? 'Defer the tag-manager script so it stops competing with first paint' : 'Trim unused JavaScript blocking first paint',
      action: hasThirdPartyTag
        ? 'Load the tag-manager/analytics script after first paint (requestIdleCallback, or after consent) rather than as a render-blocking script in the document head.'
        : 'Split or lazy-load the scripts listed in evidence so the unused portion is not shipped on first load. See each file\'s unused-byte count below.',
      evidence: items.map(formatItemLine).filter(Boolean),
    });
  }
  const cssUnused = findAudit(view, (a) => a.id === 'unused-css-rules');
  const cssMin = findAudit(view, (a) => a.id === 'unminified-css');
  if (cssUnused || cssMin) {
    if (cssUnused) usedIds.add(cssUnused.id);
    if (cssMin) usedIds.add(cssMin.id);
    const items = uniqRows([...(cssUnused?.items || []), ...(cssMin?.items || [])]);
    const file = items.map((i) => i.url).find(Boolean) || 'the stylesheet';
    tickets.push({
      priority: 'P1',
      category: 'performance',
      title: 'Minify and split unused CSS',
      action: `Minify ${file}. Deliver only above-the-fold rules for this template; defer or split out the rest.`,
      evidence: items.map(formatItemLine).filter(Boolean),
    });
  }
  const headings = findAudit(view, (a) => a.id === 'heading-order');
  if (headings) {
    usedIds.add(headings.id);
    tickets.push({
      priority: 'P2',
      category: 'accessibility',
      title: 'Fix heading levels — don\'t skip a level',
      action: 'Headings should step down one level at a time (h1 → h2 → h3, never h2 → h4). Screen-reader users navigate by heading level, so a skipped level reads as missing structure. Fix each selector in evidence.',
      evidence: (headings.items || []).map(formatItemLine).filter(Boolean),
    });
  }
  const contrast = findAudit(view, (a) => a.id === 'color-contrast');
  if (contrast) {
    usedIds.add(contrast.id);
    tickets.push({
      priority: 'P2',
      category: 'accessibility',
      title: 'Raise text contrast on the flagged elements',
      action: 'Each evidence row lists selector, text colour, background, and ratio. Target 4.5:1 for normal text and 3:1 for large text. Fix the shared design-token/colour variable behind these elements rather than one-off overrides.',
      evidence: (contrast.items || []).map(formatItemLine).filter(Boolean),
    });
  }
  const reflow = findAudit(view, (a) => /forced-reflow/i.test(a.id || ''));
  if (reflow && (reflow.items || []).length) {
    usedIds.add(reflow.id);
    tickets.push({
      priority: 'P2',
      category: 'performance',
      title: 'Remove forced reflow in page JS',
      action: 'Avoid reading layout (offsetWidth/getBoundingClientRect) immediately after a DOM/style write. Batch all reads, then all writes.',
      evidence: (reflow.items || []).map(formatItemLine).filter(Boolean),
    });
  }
  return tickets;
}

// Generic coverage for every remaining failed/low-scoring audit across all four
// categories, so Accessibility/SEO/Best-practices issues get a ticket too, not
// just a raw entry buried in the Diagnostics/Failed-checks lists below.
function genericTickets(view, usedIds) {
  const tickets = [];

  for (const a of view.failedAudits || []) {
    if (usedIds.has(a.id)) continue;
    usedIds.add(a.id);
    tickets.push({
      priority: 'P0',
      category: a.category || '',
      title: a.title,
      action: a.description || 'This check failed outright — see evidence below for the exact elements involved.',
      evidence: (a.items || []).map(formatItemLine).filter(Boolean),
    });
  }

  for (const o of view.opportunities || []) {
    if (usedIds.has(o.id)) continue;
    usedIds.add(o.id);
    const big = (o.savingsMs || 0) >= 300 || (o.savingsBytes || 0) >= 102400;
    tickets.push({
      priority: big ? 'P0' : 'P1',
      category: o.category || 'performance',
      title: o.title,
      action: o.description || 'See evidence below for the files/elements this affects and the estimated savings.',
      evidence: (o.items || []).map(formatItemLine).filter(Boolean),
    });
  }

  for (const d of view.diagnostics || []) {
    if (usedIds.has(d.id)) continue;
    usedIds.add(d.id);
    tickets.push({
      priority: (d.score ?? 1) < 0.5 ? 'P1' : 'P2',
      category: d.category || '',
      title: d.title,
      action: d.description || 'See evidence below.',
      evidence: (d.items || []).map(formatItemLine).filter(Boolean),
    });
  }

  for (const w of view.warnings || []) {
    if (usedIds.has(w.id)) continue;
    usedIds.add(w.id);
    tickets.push({
      priority: 'P2',
      category: w.category || '',
      title: w.title,
      action: w.description || 'See evidence below.',
      evidence: (w.items || []).map(formatItemLine).filter(Boolean),
    });
  }

  return tickets;
}

const PRIORITY_ORDER = { P0: 0, P1: 1, P2: 2 };

function workOrder(view) {
  const usedIds = new Set();
  const tickets = [
    ...curatedTickets(view, usedIds),
    ...genericTickets(view, usedIds),
  ];
  tickets.forEach((t) => { t.categoryLabel = categoryLabel(t.category); });
  tickets.sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 3) - (PRIORITY_ORDER[b.priority] ?? 3));
  return tickets;
}

function expandAudit(lr, a) {
  if (!a) return null;
  return {
    id: a.id,
    title: a.title || a.id,
    category: categoryForAudit(lr, a.id),
    description: stripMd(a.description).slice(0, 900),
    docsUrl: firstDocLink(a.description),
    displayValue: a.displayValue || '',
    score: a.score == null ? null : Number(a.score),
    numericValue: a.numericValue,
    savingsMs: Math.round(Number(a.details?.overallSavingsMs) || 0),
    savingsBytes: Math.round(Number(a.details?.overallSavingsBytes) || 0),
    metricSavings: cleanMetricSavings(a.metricSavings),
    weight: weightForAudit(lr, a.id),
    items: tableRows(a.details),
  };
}

function pickAudit(lr, id) {
  const a = lr?.audits?.[id];
  if (!a) return null;
  return {
    id,
    title: a.title || id,
    displayValue: a.displayValue || '',
    score: a.score == null ? null : Number(a.score),
    numericValue: a.numericValue,
  };
}

function opportunities(lr) {
  const audits = lr?.audits || {};
  return Object.values(audits)
    .filter((a) => a && a.details?.type === 'opportunity' && a.score != null && a.score < 1)
    .map((a) => expandAudit(lr, a))
    .sort((a, b) => (b.savingsMs || 0) - (a.savingsMs || 0) || (b.savingsBytes || 0) - (a.savingsBytes || 0));
}

function diagnostics(lr) {
  const skip = new Set(METRIC_IDS);
  const audits = lr?.audits || {};
  return Object.values(audits)
    .filter((a) => a
      && !skip.has(a.id)
      && a.details
      && a.details.type !== 'opportunity'
      && a.details.type !== 'screenshot'
      && a.details.type !== 'filmstrip'
      && a.details.type !== 'debugdata'
      && a.scoreDisplayMode === 'numeric'
      && a.score != null
      && a.score < 0.9)
    .map((a) => expandAudit(lr, a))
    .sort((a, b) => (a.score ?? 1) - (b.score ?? 1));
}

function failedAudits(lr) {
  const skip = new Set(['valid-source-maps', 'bf-cache']);
  const audits = lr?.audits || {};
  return Object.values(audits)
    .filter((a) => a && a.score != null && a.score < 0.5 && a.scoreDisplayMode === 'binary' && !skip.has(a.id))
    .map((a) => expandAudit(lr, a));
}

function warningAudits(lr) {
  const audits = lr?.audits || {};
  return Object.values(audits)
    .filter((a) => a && a.scoreDisplayMode === 'binary' && a.score != null && a.score >= 0.5 && a.score < 1)
    .map((a) => expandAudit(lr, a));
}

function cruxMetrics(data) {
  const crux = data?.loadingExperience?.metrics || {};
  return Object.entries(crux).map(([id, m]) => ({
    id,
    category: m?.category || '',
    percentile: m?.percentile,
  }));
}

function environment(lr) {
  const env = lr?.environment || {};
  const cfg = lr?.configSettings || {};
  return {
    lighthouseVersion: lr?.lighthouseVersion || '',
    fetchTime: lr?.fetchTime || null,
    formFactor: cfg.formFactor || cfg.emulatedFormFactor || '',
    throttlingMethod: cfg.throttlingMethod || '',
    hostUserAgent: String(env.hostUserAgent || '').slice(0, 180),
    benchmarkIndex: env.benchmarkIndex || null,
  };
}

// ── Cause detail: what the page was made of on this run, so two runs can be compared to explain a big score or timing change
// (htmlRunCompare.js). Written to tolerate Lighthouse 11-13 shapes: any audit that is missing just leaves its part empty.

const MAX_RESOURCES = 250;

function auditItems(lr, id) {
  return flattenDetailItems(lr?.audits?.[id]?.details);
}

// Every item in a details tree, including the tables nested inside a 'list' (largest-contentful-paint-element, the insights).
function deepItems(details, acc = []) {
  if (!details) return acc;
  if (Array.isArray(details.items)) {
    for (const it of details.items) {
      if (it && (it.type === 'table' || it.type === 'list' || it.type === 'opportunity')) deepItems(it, acc);
      else if (it) {
        acc.push(it);
        if (it.subItems?.items) deepItems({ items: it.subItems.items }, acc);
      }
    }
  }
  return acc;
}

function entityName(e) {
  if (!e) return '';
  return String(typeof e === 'object' ? (e.text || e.name || '') : e).slice(0, 120);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function nodeOf(item) {
  const n = item?.node && typeof item.node === 'object' ? item.node : (item?.type === 'node' ? item : null);
  if (!n) return null;
  return {
    selector: String(n.selector || '').slice(0, 300),
    label: String(n.nodeLabel || '').slice(0, 160),
    snippet: String(n.snippet || '').slice(0, 400),
  };
}

const PHASE_KEYS = {
  ttfb: 'ttfb', timetofirstbyte: 'ttfb',
  loaddelay: 'loadDelay', resourceloaddelay: 'loadDelay',
  loadtime: 'loadDuration', loadduration: 'loadDuration', resourceloadduration: 'loadDuration', resourceloadtime: 'loadDuration',
  renderdelay: 'renderDelay', elementrenderdelay: 'renderDelay',
};

function lcpDetail(lr) {
  const items = [
    ...deepItems(lr?.audits?.['largest-contentful-paint-element']?.details),
    ...deepItems(lr?.audits?.['lcp-breakdown-insight']?.details),
    ...deepItems(lr?.audits?.['lcp-phases-insight']?.details),
  ];
  let element = null;
  const phases = {};
  for (const it of items) {
    if (!element) element = nodeOf(it);
    const name = String(it.phase || it.subpart || '').toLowerCase().replace(/[^a-z]/g, '');
    const key = PHASE_KEYS[name];
    const ms = num(it.timing ?? it.duration);
    if (key && ms != null && phases[key] == null) phases[key] = Math.round(ms);
  }
  const lazy = lr?.audits?.['lcp-lazy-loaded'];
  const src = element ? srcFromHtml(element.snippet) : '';
  let url = src;
  try { if (src) url = new URL(src, lr.finalDisplayedUrl || lr.finalUrl || lr.requestedUrl).toString(); } catch { /* keep as written */ }
  return {
    element,
    url,
    phases: Object.keys(phases).length ? phases : null,
    lazyLoaded: lazy && lazy.score != null ? lazy.score < 1 : null,
  };
}

function causeData(lr) {
  if (!lr?.audits) return null;
  const a = lr.audits;
  const resources = auditItems(lr, 'network-requests')
    .filter((r) => r && typeof r.url === 'string' && /^https?:/i.test(r.url))
    .map((r) => ({
      url: r.url.slice(0, 400),
      type: String(r.resourceType || '').slice(0, 30),
      bytes: Math.round(num(r.transferSize) || 0),
      entity: entityName(r.entity),
    }));
  resources.sort((x, y) => y.bytes - x.bytes);
  const byType = {};
  for (const r of auditItems(lr, 'resource-summary')) {
    if (!r?.resourceType) continue;
    byType[r.resourceType] = { requests: Math.round(num(r.requestCount) || 0), bytes: Math.round(num(r.transferSize) || 0) };
  }
  const thirdParties = (a['third-party-summary']?.details?.items || [])
    .map((t) => ({
      entity: entityName(t.entity),
      bytes: Math.round(num(t.transferSize) || 0),
      blockingMs: Math.round(num(t.blockingTime) || 0),
      mainThreadMs: Math.round(num(t.mainThreadTime) || 0),
    }))
    .filter((t) => t.entity);
  const scripts = (a['bootup-time']?.details?.items || [])
    .filter((s) => s && typeof s.url === 'string')
    .map((s) => ({ url: s.url.slice(0, 400), totalMs: Math.round(num(s.total) || 0), scriptingMs: Math.round(num(s.scripting) || 0) }))
    .sort((x, y) => y.totalMs - x.totalMs)
    .slice(0, 20);
  const mainThread = (a['mainthread-work-breakdown']?.details?.items || [])
    .map((m) => ({ group: String(m.groupLabel || m.group || '').slice(0, 60), ms: Math.round(num(m.duration) || 0) }))
    .filter((m) => m.group);
  const shiftItems = deepItems((a['layout-shifts'] || a['layout-shift-elements'])?.details);
  const shifts = shiftItems
    .map((it) => ({ ...nodeOf(it), score: num(it.score) }))
    .filter((s) => s.selector && s.score != null)
    .slice(0, 10);
  return {
    totals: {
      bytes: Math.round(num(a['total-byte-weight']?.numericValue) ?? (byType.total?.bytes || 0)),
      requests: byType.total?.requests ?? resources.length,
      domSize: num(a['dom-size']?.numericValue ?? a['dom-size-insight']?.numericValue),
      mainThreadMs: Math.round(num(a['mainthread-work-breakdown']?.numericValue) || 0),
      bootupMs: Math.round(num(a['bootup-time']?.numericValue) || 0),
    },
    serverMs: num(a['server-response-time']?.numericValue ?? a['document-latency-insight']?.numericValue),
    redirectMs: num(a.redirects?.numericValue),
    byType,
    resources: resources.slice(0, MAX_RESOURCES),
    thirdParties,
    scripts,
    mainThread,
    lcp: lcpDetail(lr),
    shifts,
  };
}

function briefLines(view) {
  const lines = [
    `# Lighthouse developer brief (${view.strategy})`,
    `URL: ${view.finalUrl}`,
    `Lighthouse ${view.lighthouseVersion || ''} · ${view.fetchTime || ''}`,
    `Scores — Performance ${view.categories.performance ?? '—'} · Accessibility ${view.categories.accessibility ?? '—'} · Best practices ${view.categories.bestPractices ?? '—'} · SEO ${view.categories.seo ?? '—'}`,
    '',
    '## Work order (do these)',
  ];
  if (!(view.workOrder || []).length) {
    lines.push('- No ranked tickets — see sections below.');
  } else {
    for (const t of view.workOrder) {
      lines.push(`### ${t.priority} — ${t.title}`);
      lines.push(t.action);
      for (const ev of t.evidence || []) lines.push(`- ${ev}`);
    }
  }
  lines.push('', '## Lab metrics');
  for (const m of view.metrics || []) {
    const ms = m.numericValue != null ? ` (${Math.round(m.numericValue)} ms)` : '';
    lines.push(`- ${m.title}: ${m.displayValue || '—'}${ms}`);
  }
  const addBlock = (title, items) => {
    lines.push('', `## ${title}`);
    if (!items.length) {
      lines.push('- None');
      return;
    }
    for (const o of items) {
      const save = o.displayValue
        || [o.savingsMs ? `${o.savingsMs} ms` : '', o.savingsBytes ? `${Math.round(o.savingsBytes / 1024)} KiB` : ''].filter(Boolean).join(', ');
      lines.push(`### ${o.title}${save ? ` (${save})` : ''}`);
      if (o.description) lines.push(o.description);
      if (o.docsUrl) lines.push(`Docs: ${o.docsUrl}`);
      for (const it of o.items || []) {
        const line = formatItemLine(it);
        if (line) lines.push(`- ${line}`);
      }
    }
  };
  addBlock('Performance opportunities', view.opportunities || []);
  addBlock('Diagnostics', view.diagnostics || []);
  addBlock('Failed checks (fix these)', view.failedAudits || []);
  addBlock('Warnings', view.warnings || []);
  return lines.join('\n');
}

function summarisePsi(data, strategy) {
  const lr = data?.lighthouseResult;
  if (!lr) {
    const msg = data?.error?.message || data?.lighthouseError || 'No Lighthouse result';
    throw new Error(msg);
  }
  const categories = {
    performance: catScore(lr, 'performance'),
    accessibility: catScore(lr, 'accessibility'),
    bestPractices: catScore(lr, 'best-practices'),
    seo: catScore(lr, 'seo'),
  };
  const score = categories.performance != null ? categories.performance : 0;
  const view = {
    strategy,
    fetchTime: lr.fetchTime || null,
    finalUrl: lr.finalRequestedUrl || lr.requestedUrl || lr.finalUrl || '',
    lighthouseVersion: lr.lighthouseVersion || '',
    environment: environment(lr),
    categories,
    categoryWeights: categoryWeights(lr),
    metrics: METRIC_IDS.map((id) => pickAudit(lr, id)).filter(Boolean),
    fieldData: cruxMetrics(data),
    opportunities: opportunities(lr),
    diagnostics: diagnostics(lr),
    failedAudits: failedAudits(lr),
    warnings: warningAudits(lr),
    causes: causeData(lr),
    score,
    summary: `${strategy} · Perf ${categories.performance ?? '—'} · A11y ${categories.accessibility ?? '—'} · BP ${categories.bestPractices ?? '—'} · SEO ${categories.seo ?? '—'}`,
  };
  view.workOrder = workOrder(view);
  view.developerBrief = briefLines(view);
  return view;
}

function psiErrorMessage(statusCode, data, { keyConfigured } = {}) {
  const err = data?.error || {};
  const reason = googleErrorReason(data).toUpperCase();
  const msg = String(err.message || '');
  if (!keyConfigured) {
    return 'PAGESPEED_API_KEY is not set on this Railway service. Add it on the web app (not Postgres), then redeploy. Boot log must show [env] PAGESPEED_API_KEY: set. Calls without a key from Railway IPs are often blocked by Google.';
  }
  if (reason.includes('SERVICE_BLOCKED') || /requests to this api/i.test(msg)) {
    return 'Google blocked this key for PageSpeed (API_KEY_SERVICE_BLOCKED). Application restrictions = None is not enough. Edit the key → API restrictions: either “Don\'t restrict key”, or Restrict key with PageSpeed Insights API ticked. Also enable PageSpeed Insights API in the Library on the same project as the key.';
  }
  if (reason.includes('HTTP_REFERRER') || /referer|referrer/i.test(msg)) {
    return 'Google blocked this API key because it is restricted to HTTP referrers. Application restrictions → None. Vault calls Google from the server, not the browser.';
  }
  if (reason.includes('IP_ADDRESS') || /IP address/i.test(msg)) {
    return 'Google blocked this API key because of an IP restriction. Do not lock it to a Railway IP. Application restrictions → None.';
  }
  if (/has not been used|is disabled/i.test(msg) || reason.includes('SERVICE_DISABLED')) {
    return 'Enable PageSpeed Insights API on this Google Cloud project, then wait a minute and retry.';
  }
  if (reason.includes('API_KEY_INVALID') || /api key not valid/i.test(msg)) {
    return 'Google rejected PAGESPEED_API_KEY (invalid or from a different project). Paste the key with no quotes, confirm it is on the Railway web service, and that PageSpeed Insights API is enabled on that key’s project.';
  }
  return msg || `PageSpeed HTTP ${statusCode}`;
}

async function runLighthouse(rawUrl, { strategy = 'mobile' } = {}) {
  const url = normaliseHttpUrl(rawUrl);
  const parsed = new URL(url);
  await checkSsrf(parsed.hostname);

  const key = readPsiKey();
  if (!key) {
    throw new Error(psiErrorMessage(403, {}, { keyConfigured: false }));
  }

  const strat = strategy === 'desktop' ? 'desktop' : 'mobile';
  const params = new URLSearchParams({ url, strategy: strat });
  ['performance', 'accessibility', 'best-practices', 'seo'].forEach((c) => params.append('category', c));
  params.set('key', key);

  const endpoint = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${params.toString()}`;
  const { statusCode, data } = await getJson(endpoint, {
    timeoutMs: 120000,
    headers: { 'X-Goog-Api-Key': key },
  });
  if (statusCode >= 400) {
    const reason = googleErrorReason(data);
    console.error('[html/psi]', JSON.stringify({
      statusCode,
      reason: reason || null,
      message: data?.error?.message || null,
      keyConfigured: true,
    }));
    throw new Error(psiErrorMessage(statusCode, data, { keyConfigured: true }));
  }
  return summarisePsi(data, strat);
}

async function runLighthousePair(rawUrl) {
  const url = normaliseHttpUrl(rawUrl);
  const settled = await Promise.allSettled([
    runLighthouse(url, { strategy: 'mobile' }),
    runLighthouse(url, { strategy: 'desktop' }),
  ]);
  const mobile = settled[0].status === 'fulfilled' ? settled[0].value : null;
  const desktop = settled[1].status === 'fulfilled' ? settled[1].value : null;
  if (!mobile && !desktop) {
    const a = settled[0].reason?.message || 'mobile failed';
    const b = settled[1].reason?.message || 'desktop failed';
    throw new Error(`Mobile: ${a} Desktop: ${b}`);
  }
  const errors = {
    mobile: settled[0].status === 'rejected' ? (settled[0].reason?.message || 'failed') : null,
    desktop: settled[1].status === 'rejected' ? (settled[1].reason?.message || 'failed') : null,
  };
  const score = mobile?.score ?? desktop?.score ?? 0;
  const finalUrl = mobile?.finalUrl || desktop?.finalUrl || url;
  const parts = [];
  if (mobile) parts.push(`Mobile perf ${mobile.score}`);
  else parts.push(`Mobile failed`);
  if (desktop) parts.push(`Desktop perf ${desktop.score}`);
  else parts.push(`Desktop failed`);
  return {
    version: 2,
    strategy: 'both',
    finalUrl,
    score,
    summary: parts.join(' · '),
    mobile,
    desktop,
    errors: (errors.mobile || errors.desktop) ? errors : null,
    developerBrief: [
      mobile?.developerBrief || '# Mobile\n(no result)',
      '',
      '---',
      '',
      desktop?.developerBrief || '# Desktop\n(no result)',
    ].join('\n'),
  };
}

module.exports = { runLighthouse, runLighthousePair, causeData, summarisePsi };

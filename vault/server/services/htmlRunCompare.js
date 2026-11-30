'use strict';

// Page speed: compare two saved runs of the same address and say what caused any big change. Pure (no database, no network):
// htmlAuditService.js loads the runs and calls compareRuns(). A change is significant when a category score moves THRESHOLDS.score
// points or more, or a timing moves past THRESHOLDS.metrics (well beyond the few points one lab test drifts by on its own). Each
// significant timing is matched to likely causes with fixed rules, using the cause detail saved on each run (htmlLighthouse.js
// causeData: files, third parties, server time, LCP breakdown, layout shifts, script time) and the page-source summary
// (htmlPageSource.js). Runs saved before the cause detail existed compare on scores, timings and checks only. The rules point at
// likely causes; they are not proof. docs/html-agent.md "What changed".

const { assetKey, diffSource, shortUrl } = require('./htmlPageSource');

const THRESHOLDS = {
  score: 10,
  metrics: {
    'largest-contentful-paint': 500,
    'first-contentful-paint': 300,
    'total-blocking-time': 200,
    'cumulative-layout-shift': 0.05,
    'speed-index': 750,
  },
};

const SHORT = {
  'largest-contentful-paint': 'LCP',
  'first-contentful-paint': 'FCP',
  'total-blocking-time': 'TBT',
  'cumulative-layout-shift': 'CLS',
  'speed-index': 'Speed Index',
};

const PLAIN = {
  'largest-contentful-paint': 'main picture or headline appears',
  'first-contentful-paint': 'first thing appears',
  'total-blocking-time': 'page too busy to respond',
  'cumulative-layout-shift': 'page jumping as it loads',
  'speed-index': 'how quickly the page fills in',
};

const SCORE_KEYS = [
  ['performance', 'Performance'],
  ['accessibility', 'Accessibility'],
  ['bestPractices', 'Best practices'],
  ['seo', 'SEO'],
];
const CATEGORY_OF_SCORE = { performance: 'performance', accessibility: 'accessibility', bestPractices: 'best-practices', seo: 'seo' };

function ms(n) {
  const v = Math.abs(Number(n) || 0);
  return v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`;
}
const KB = (n) => `${Math.round((Number(n) || 0) / 1024)} KB`;
const fmtMetric = (id, v) => (v == null ? '—' : id === 'cumulative-layout-shift' ? Number(v).toFixed(3) : ms(v));
const fmtDelta = (id, d) => (id === 'cumulative-layout-shift' ? Math.abs(d).toFixed(3) : ms(d));

function viewsOf(report) {
  if (report?.mobile || report?.desktop) return { mobile: report.mobile || null, desktop: report.desktop || null };
  if (report?.categories) {
    const key = report.strategy === 'desktop' ? 'desktop' : 'mobile';
    return { mobile: key === 'mobile' ? report : null, desktop: key === 'desktop' ? report : null };
  }
  return { mobile: null, desktop: null };
}

/** Same page? Host without www, path without a trailing slash, query kept. */
function urlKey(u) {
  try {
    const x = new URL(u);
    return `${x.hostname.replace(/^www\./, '').toLowerCase()}${x.pathname.replace(/\/+$/, '') || ''}${x.search}`;
  } catch {
    return String(u || '').toLowerCase();
  }
}

function problemMap(view) {
  const map = new Map();
  for (const bag of [view?.failedAudits, view?.opportunities, view?.diagnostics, view?.warnings]) {
    for (const a of bag || []) if (a?.id && !map.has(a.id)) map.set(a.id, { id: a.id, title: a.title || a.id, category: a.category || '' });
  }
  return map;
}

// ── Differences in the saved cause detail ─────────────────────────────────────────────────────────────────────────

function resourceDiff(prev, curr) {
  const keyed = (list) => {
    const m = new Map();
    for (const r of list || []) {
      const k = assetKey(r.url);
      const had = m.get(k);
      if (had) had.bytes += r.bytes;
      else m.set(k, { ...r });
    }
    return m;
  };
  const p = keyed(prev);
  const c = keyed(curr);
  // A list is cut at the biggest 250 files, so a small file missing from a full list may just have been cut off.
  const floor = (list) => ((list || []).length >= 250 ? list[list.length - 1].bytes : 0);
  const pFloor = floor(prev);
  const cFloor = floor(curr);
  const added = [];
  const removed = [];
  const changed = [];
  for (const [k, r] of c) {
    const o = p.get(k);
    if (!o) { if (r.bytes >= 20480 && r.bytes > pFloor) added.push(r); continue; }
    const d = r.bytes - o.bytes;
    if (Math.abs(d) >= 30720 && Math.abs(d) >= 0.25 * Math.max(o.bytes, 1)) changed.push({ ...r, before: o.bytes, after: r.bytes, delta: d });
  }
  for (const [k, r] of p) if (!c.has(k) && r.bytes >= 20480 && r.bytes > cFloor) removed.push(r);
  const big = (a, b) => b.bytes - a.bytes;
  return { added: added.sort(big).slice(0, 8), removed: removed.sort(big).slice(0, 8), changed: changed.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 8) };
}

function thirdPartyDiff(prev, curr) {
  const p = new Map((prev || []).map((t) => [t.entity, t]));
  const c = new Map((curr || []).map((t) => [t.entity, t]));
  const added = [];
  const removed = [];
  const changed = [];
  for (const [k, t] of c) {
    const o = p.get(k);
    if (!o) { if (t.bytes >= 20480 || t.blockingMs >= 50) added.push(t); continue; }
    const d = t.blockingMs - o.blockingMs;
    if (Math.abs(d) >= 100) changed.push({ ...t, before: o.blockingMs, delta: d });
  }
  for (const [k, t] of p) if (!c.has(k) && (t.bytes >= 20480 || t.blockingMs >= 50)) removed.push(t);
  return { added, removed, changed };
}

function scriptDiff(prev, curr) {
  const p = new Map((prev || []).map((s) => [assetKey(s.url), s]));
  const out = [];
  for (const s of curr || []) {
    const o = p.get(assetKey(s.url));
    const d = s.totalMs - (o ? o.totalMs : 0);
    if (Math.abs(d) >= 100) out.push({ ...s, before: o ? o.totalMs : 0, delta: d, isNew: !o });
  }
  const c = new Set((curr || []).map((s) => assetKey(s.url)));
  for (const o of prev || []) if (!c.has(assetKey(o.url)) && o.totalMs >= 100) out.push({ ...o, before: o.totalMs, totalMs: 0, delta: -o.totalMs, gone: true });
  return out.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 6);
}

function shiftDiff(prev, curr) {
  const p = new Map((prev || []).map((s) => [s.selector, s]));
  const c = new Map((curr || []).map((s) => [s.selector, s]));
  const added = [...c.values()].filter((s) => !p.has(s.selector) && s.score >= 0.01);
  const removed = [...p.values()].filter((s) => !c.has(s.selector) && s.score >= 0.01);
  return { added, removed };
}

function bigChange(a, b, minAbs, minPct = 0.25) {
  if (a == null || b == null) return false;
  const d = b - a;
  return Math.abs(d) >= minAbs && Math.abs(d) >= minPct * Math.max(Math.abs(a), 1);
}

const PHASE_TEXT = {
  ttfb: ['the server took longer to start sending the page', 'the server started sending the page sooner'],
  loadDelay: ['the browser found the main image later', 'the browser found the main image sooner'],
  loadDuration: ['the main image took longer to download', 'the main image downloaded faster'],
  renderDelay: ['the main element had arrived but the page waited longer to show it', 'the page showed the main element sooner once it arrived'],
};

// Reasons for one significant timing change. Each: { text, evidence: [string] }.
function reasonsFor(id, worse, ctx) {
  const { pc, cc, res, tp, scripts, shifts, source } = ctx;
  const reasons = [];
  const push = (text, evidence = []) => {
    const seen = new Set();
    const ev = evidence.filter((e) => e && !seen.has(e.replace(/^Main image /, '')) && seen.add(e.replace(/^Main image /, '')));
    reasons.push({ text: text.charAt(0).toUpperCase() + text.slice(1), evidence: ev.slice(0, 6) });
  };
  const sameWay = (d) => (worse ? d > 0 : d < 0);
  const srcFor = (metric) => source.filter((s) => s.affects.includes(metric)).map((s) => `Page source: ${s.text}`);
  const fileLines = (types) => [
    ...res.added.filter((r) => !types || types.includes(r.type)).map((r) => `New file ${shortUrl(r.url)} (${KB(r.bytes)})`),
    ...res.removed.filter((r) => !types || types.includes(r.type)).map((r) => `File gone ${shortUrl(r.url)} (was ${KB(r.bytes)})`),
    ...res.changed.filter((r) => !types || types.includes(r.type)).map((r) => `${shortUrl(r.url)} went from ${KB(r.before)} to ${KB(r.after)}`),
  ];
  const serverLines = () => {
    const out = [];
    if (bigChange(pc.serverMs, cc.serverMs, 150, 0.3) && sameWay(cc.serverMs - pc.serverMs)) out.push(`Server response time ${ms(pc.serverMs)} → ${ms(cc.serverMs)}`);
    if (bigChange(pc.redirectMs || 0, cc.redirectMs || 0, 150, 0.3) && sameWay((cc.redirectMs || 0) - (pc.redirectMs || 0))) out.push(`Time lost to redirects ${ms(pc.redirectMs || 0)} → ${ms(cc.redirectMs || 0)}`);
    return out;
  };
  const metricKey = SHORT[id];

  if (id === 'largest-contentful-paint') {
    const pe = pc.lcp?.element;
    const ce = cc.lcp?.element;
    if (pe && ce && pe.selector !== ce.selector) {
      push(`The page's main element changed, so a different thing is now being timed`, [`Before: ${pe.label || pe.selector}`, `Now: ${ce.label || ce.selector}`]);
    } else if (pc.lcp?.url && cc.lcp?.url && assetKey(pc.lcp.url) !== assetKey(cc.lcp.url)) {
      push('The main image itself was swapped', [`Before: ${shortUrl(pc.lcp.url)}`, `Now: ${shortUrl(cc.lcp.url)}`]);
    }
    const pp = pc.lcp?.phases;
    const cp = cc.lcp?.phases;
    if (pp && cp) {
      const phases = Object.keys(PHASE_TEXT)
        .filter((k) => pp[k] != null && cp[k] != null && Math.abs(cp[k] - pp[k]) >= 150 && sameWay(cp[k] - pp[k]))
        .sort((a, b) => Math.abs(cp[b] - pp[b]) - Math.abs(cp[a] - pp[a]));
      for (const k of phases) {
        const head = `${PHASE_TEXT[k][worse ? 0 : 1]} (${ms(pp[k])} → ${ms(cp[k])})`;
        if (k === 'ttfb') push(head, serverLines());
        else if (k === 'loadDelay') {
          const lazy = pc.lcp?.lazyLoaded !== cc.lcp?.lazyLoaded && cc.lcp?.lazyLoaded != null
            ? [cc.lcp.lazyLoaded ? 'The main image is now lazy-loaded' : 'The main image is no longer lazy-loaded'] : [];
          push(head, [...lazy, ...source.filter((s) => s.affects.includes('LCP') && /Images|Loading hints|Scripts/.test(s.area)).map((s) => `Page source: ${s.text}`)]);
        } else if (k === 'loadDuration') {
          const lcpUrl = cc.lcp?.url ? assetKey(cc.lcp.url) : '';
          const img = lcpUrl ? res.changed.find((r) => assetKey(r.url) === lcpUrl) : null;
          push(head, [img ? `Main image ${shortUrl(img.url)} went from ${KB(img.before)} to ${KB(img.after)}` : '', ...fileLines(['Image'])]);
        } else {
          push(head, [...source.filter((s) => s.affects.includes('LCP') && /Scripts|Stylesheets|Page code/.test(s.area)).map((s) => `Page source: ${s.text}`), ...scripts.filter((s) => sameWay(s.delta)).map((s) => `${shortUrl(s.url)} script time ${ms(s.before)} → ${ms(s.totalMs)}`)]);
        }
      }
    }
    if (!reasons.length || !pp || !cp) {
      const sl = serverLines();
      if (sl.length) push(worse ? 'The server was slower to respond' : 'The server responded faster', sl);
      const files = fileLines(['Image', 'Stylesheet', 'Script', 'Font']);
      if (files.length) push(worse ? 'New or bigger files the page loaded' : 'Files the page no longer loads, or that got smaller', files);
      const src = srcFor('LCP');
      if (src.length) push('Changes in the page itself that usually move this timing', src);
    }
  } else if (id === 'first-contentful-paint' || id === 'speed-index') {
    const sl = serverLines();
    if (sl.length) push(worse ? 'The server was slower to respond' : 'The server responded faster', sl);
    const src = srcFor('FCP');
    if (src.length) push(worse ? 'Something now holds the page back before anything can show' : 'Less now holds the page back before it can show', src);
    const files = fileLines(['Stylesheet', 'Font', 'Script', 'Document']);
    if (files.length) push(worse ? 'New or bigger files the page loaded' : 'Files the page no longer loads, or that got smaller', files);
  } else if (id === 'total-blocking-time') {
    const sc = scripts.filter((s) => sameWay(s.delta));
    if (sc.length) {
      push(worse ? 'Scripts are keeping the page busy for longer' : 'Scripts are keeping the page busy for less time',
        sc.map((s) => (s.isNew ? `New script ${shortUrl(s.url)} (${ms(s.totalMs)} of work)` : s.gone ? `Script gone ${shortUrl(s.url)} (was ${ms(s.before)})` : `${shortUrl(s.url)} ${ms(s.before)} → ${ms(s.totalMs)}`)));
    }
    const tpl = [
      ...(worse ? tp.added : tp.removed).map((t) => `${worse ? 'New' : 'Gone'} third party ${t.entity} (${KB(t.bytes)}, blocks ${ms(t.blockingMs)})`),
      ...tp.changed.filter((t) => sameWay(t.delta)).map((t) => `${t.entity} blocking ${ms(t.before)} → ${ms(t.blockingMs)}`),
    ];
    if (tpl.length) push(worse ? 'Third-party services (analytics, chat, ads, embeds) are doing more work' : 'Third-party services are doing less work', tpl);
    const mt = pc.totals?.mainThreadMs != null && cc.totals?.mainThreadMs != null && bigChange(pc.totals.mainThreadMs, cc.totals.mainThreadMs, 300) && sameWay(cc.totals.mainThreadMs - pc.totals.mainThreadMs);
    if (mt) push(`Total work the browser had to do went from ${ms(pc.totals.mainThreadMs)} to ${ms(cc.totals.mainThreadMs)}`);
    const src = srcFor('TBT');
    if (src.length) push('Changes in the page itself that usually move this timing', src);
  } else if (id === 'cumulative-layout-shift') {
    const sh = worse ? shifts.added : shifts.removed;
    if (sh.length) push(worse ? 'These parts of the page now jump as it loads' : 'These parts of the page no longer jump', sh.map((s) => `${s.label || s.selector} (shift ${s.score.toFixed(3)})`));
    const src = srcFor('CLS');
    if (src.length) push('Changes in the page itself that usually cause jumping', src);
    const fonts = fileLines(['Font']);
    if (fonts.length) push('Web fonts changed (a late font can make text reflow)', fonts);
  }

  if (!reasons.length) {
    push(`No clear cause found in what the page loaded. ${metricKey} can move this much when Google's test machine or the server is briefly slow or quick; run the test again to see if it holds.`);
  }
  return reasons;
}

function deviceDiff(prev, curr, sourceChanges) {
  const scores = SCORE_KEYS.map(([key, label]) => {
    const before = prev.categories?.[key];
    const after = curr.categories?.[key];
    const delta = before != null && after != null ? after - before : null;
    return { key, label, before, after, delta, significant: delta != null && Math.abs(delta) >= THRESHOLDS.score };
  });
  const pm = new Map((prev.metrics || []).map((m) => [m.id, m]));
  const metrics = [];
  for (const m of curr.metrics || []) {
    const limit = THRESHOLDS.metrics[m.id];
    const o = pm.get(m.id);
    if (limit == null || !o || o.numericValue == null || m.numericValue == null) continue;
    const delta = m.numericValue - o.numericValue;
    metrics.push({
      id: m.id, short: SHORT[m.id], title: m.title, plain: PLAIN[m.id],
      before: o.numericValue, after: m.numericValue, delta,
      beforeText: fmtMetric(m.id, o.numericValue), afterText: fmtMetric(m.id, m.numericValue), deltaText: fmtDelta(m.id, delta),
      significant: Math.abs(delta) >= limit, worse: delta > 0,
    });
  }

  const pp = problemMap(prev);
  const cp = problemMap(curr);
  const fixed = [...pp.values()].filter((a) => !cp.has(a.id));
  const added = [...cp.values()].filter((a) => !pp.has(a.id));

  const pc = prev.causes;
  const cc = curr.causes;
  const hasDetail = !!(pc && cc);
  const causes = [];
  const other = [];
  if (hasDetail) {
    const ctx = {
      pc, cc,
      res: resourceDiff(pc.resources, cc.resources),
      tp: thirdPartyDiff(pc.thirdParties, cc.thirdParties),
      scripts: scriptDiff(pc.scripts, cc.scripts),
      shifts: shiftDiff(pc.shifts, cc.shifts),
      source: sourceChanges || [],
    };
    for (const m of metrics.filter((x) => x.significant)) {
      causes.push({
        metric: m.id, short: m.short, worse: m.worse,
        headline: `${m.short} ${m.deltaText} ${m.id === 'cumulative-layout-shift' ? (m.worse ? 'more jumping' : 'less jumping') : (m.worse ? 'slower' : 'faster')} (${m.beforeText} → ${m.afterText})`,
        reasons: reasonsFor(m.id, m.worse, ctx),
      });
    }
    const pt = pc.totals || {};
    const ct = cc.totals || {};
    if (bigChange(pt.bytes, ct.bytes, 102400, 0.2)) {
      const types = Object.keys({ ...(pc.byType || {}), ...(cc.byType || {}) })
        .filter((t) => t !== 'total')
        .map((t) => ({ t, d: (cc.byType?.[t]?.bytes || 0) - (pc.byType?.[t]?.bytes || 0) }))
        .filter((x) => Math.abs(x.d) >= 51200)
        .sort((a, b) => Math.abs(b.d) - Math.abs(a.d))
        .map((x) => `${x.t.replace(/-/g, ' ')} ${x.d > 0 ? '+' : '−'}${KB(Math.abs(x.d))}`);
      other.push({ text: `Page weight went from ${KB(pt.bytes)} to ${KB(ct.bytes)}`, evidence: types });
    }
    if (pt.requests != null && ct.requests != null && Math.abs(ct.requests - pt.requests) >= 15) {
      other.push({ text: `Number of files the page loads went from ${pt.requests} to ${ct.requests}`, evidence: [] });
    }
    if (ctx.tp.added.length || ctx.tp.removed.length) {
      other.push({
        text: 'Third-party services changed',
        evidence: [...ctx.tp.added.map((t) => `Added: ${t.entity} (${KB(t.bytes)})`), ...ctx.tp.removed.map((t) => `Removed: ${t.entity} (${KB(t.bytes)})`)],
      });
    }
  }

  // A category score that moved a lot: Accessibility / Best practices / SEO move by checks passing or failing, so name them.
  const scoreNotes = [];
  for (const s of scores.filter((x) => x.significant)) {
    const cat = CATEGORY_OF_SCORE[s.key];
    if (s.key === 'performance') {
      if (!metrics.some((m) => m.significant)) {
        const top = [...metrics].sort((a, b) => Math.abs(b.delta) / (THRESHOLDS.metrics[b.id] || 1) - Math.abs(a.delta) / (THRESHOLDS.metrics[a.id] || 1)).slice(0, 3);
        scoreNotes.push({ key: s.key, text: `Performance moved ${Math.abs(s.delta)} points but no single timing moved past normal drift; several smaller changes added up`, evidence: top.map((m) => `${m.short} ${m.beforeText} → ${m.afterText}`) });
      }
      continue;
    }
    const f = fixed.filter((a) => a.category === cat).map((a) => `Now passing: ${a.title}`);
    const n = added.filter((a) => a.category === cat).map((a) => `Now failing: ${a.title}`);
    const list = s.delta > 0 ? [...f, ...n] : [...n, ...f];
    scoreNotes.push({ key: s.key, text: `${s.label} ${s.delta > 0 ? 'rose' : 'fell'} ${Math.abs(s.delta)} points`, evidence: list.length ? list.slice(0, 8) : ['No check changed outright; checks that were partly failing got better or worse'] });
  }

  const warnings = [];
  if (prev.lighthouseVersion && curr.lighthouseVersion && prev.lighthouseVersion !== curr.lighthouseVersion) {
    warnings.push(`Google upgraded Lighthouse between these runs (${prev.lighthouseVersion} → ${curr.lighthouseVersion}). Some of the change may come from the new version scoring differently, not from the site.`);
  }
  const pb = Number(prev.environment?.benchmarkIndex);
  const cb = Number(curr.environment?.benchmarkIndex);
  if (pb > 0 && cb > 0 && Math.abs(cb - pb) / pb >= 0.2) {
    warnings.push(`Google's test machine was about ${Math.round(Math.abs(cb - pb) / pb * 100)}% ${cb < pb ? 'slower' : 'faster'} on the newer run. That alone can move the timings.`);
  }

  const significant = scores.some((s) => s.significant) || metrics.some((m) => m.significant);
  const worse = scores.some((s) => s.significant && s.delta < 0) || metrics.some((m) => m.significant && m.worse);
  const better = scores.some((s) => s.significant && s.delta > 0) || metrics.some((m) => m.significant && !m.worse);
  const verdict = !significant ? 'No significant change: nothing moved past normal test-to-test drift.'
    : worse && better ? 'Mixed: some things improved significantly and some got significantly worse.'
      : worse ? 'At least one score or timing got significantly worse.' : 'Significant improvement.';
  return { scores, metrics, causes, scoreNotes, other, checks: { fixed, added }, warnings, hasDetail, significant, worse, better, verdict };
}

/**
 * Compare two saved runs (as returned by htmlAuditService.getAudit). `before` is the older run.
 * Returns { before, after, sameUrl, source, devices: { mobile, desktop }, significant, worse, headline, thresholds }.
 */
function compareRuns(before, after) {
  const pv = viewsOf(before.report);
  const cv = viewsOf(after.report);
  const ps = before.report?.pageSource;
  const cs = after.report?.pageSource;
  let source;
  if (ps?.summary && cs?.summary) source = { status: 'ok', changes: diffSource(ps.summary, cs.summary) };
  else {
    const why = (side, s) => (s?.problem ? `${side} run: ${s.problem}` : `The ${side.toLowerCase()} run has no page source saved (runs before 30 Nov 2026 did not).`);
    source = {
      status: ps?.problem || cs?.problem ? 'problem' : 'missing',
      changes: [],
      note: [!ps?.summary && why('Older', ps), !cs?.summary && why('Newer', cs)].filter(Boolean).join(' '),
    };
  }

  const devices = {};
  for (const d of ['mobile', 'desktop']) devices[d] = pv[d] && cv[d] ? deviceDiff(pv[d], cv[d], source.changes) : null;

  const list = Object.entries(devices).filter(([, v]) => v);
  const significant = list.some(([, v]) => v.significant);
  const worse = list.some(([, v]) => v.worse);
  const head = [];
  for (const [d, v] of list) {
    const perf = v.scores.find((s) => s.key === 'performance');
    const moved = [...v.scores.filter((s) => s.significant).map((s) => `${s.label} ${s.before} → ${s.after}`), ...v.metrics.filter((m) => m.significant).map((m) => `${m.short} ${m.beforeText} → ${m.afterText}`)];
    if (moved.length) head.push(`${d === 'mobile' ? 'Mobile' : 'Desktop'}: ${moved.slice(0, 3).join(', ')}`);
    else if (perf?.delta != null) head.push(`${d === 'mobile' ? 'Mobile' : 'Desktop'}: no significant change (Performance ${perf.before} → ${perf.after})`);
  }
  // Impact of the newer run's changes, one plain line per device: what got better, what got worse, and any test-machine warning.
  const impact = list.map(([d, v]) => {
    const moved = (up) => [
      ...v.scores.filter((s) => s.significant && (s.delta > 0) === up).map((s) => `${s.label} ${s.before} → ${s.after}`),
      ...v.metrics.filter((m) => m.significant && m.worse !== up).map((m) => `${m.short} ${m.beforeText} → ${m.afterText}`),
    ];
    const perf = v.scores.find((s) => s.key === 'performance');
    const parts = [];
    if (moved(true).length) parts.push(`Better: ${moved(true).join(', ')}.`);
    if (moved(false).length) parts.push(`Worse: ${moved(false).join(', ')}.`);
    if (!parts.length) parts.push('No significant change; everything moved within normal test-to-test drift.');
    if (perf?.delta != null && !perf.significant) parts.push(`Performance ${perf.before} → ${perf.after}.`);
    parts.push(...v.warnings);
    return { device: d, text: parts.join(' ') };
  });
  return {
    impact,
    before: { id: before.id, createdAt: before.createdAt, url: before.url, name: before.name },
    after: { id: after.id, createdAt: after.createdAt, url: after.url, name: after.name },
    // What the owner says they changed before the newer run ("Changes I made").
    changeNotes: String(after.changeNotes || '').trim(),
    sameUrl: urlKey(before.url) === urlKey(after.url),
    source,
    devices,
    significant,
    worse,
    headline: head.join(' · '),
    thresholds: THRESHOLDS,
  };
}

/** The worst significant drop on one device, for the inbox alert: { device, text, causes: [string] } or null. */
function worstDrop(cmp) {
  for (const d of ['mobile', 'desktop']) {
    const v = cmp.devices[d];
    if (!v || !v.worse) continue;
    const perf = v.scores.find((s) => s.key === 'performance');
    const drops = [
      ...v.scores.filter((s) => s.significant && s.delta < 0).map((s) => `${s.label} ${s.before} → ${s.after}`),
      ...v.metrics.filter((m) => m.significant && m.worse).map((m) => `${m.short} ${m.beforeText} → ${m.afterText}`),
    ];
    const causes = v.causes.filter((c) => c.worse).flatMap((c) => c.reasons.map((r) => `${c.short}: ${r.text}${r.evidence[0] ? ` (${r.evidence[0]})` : ''}`));
    const notes = v.scoreNotes.filter((n) => /fell/.test(n.text)).map((n) => `${n.text}${n.evidence[0] ? `: ${n.evidence[0]}` : ''}`);
    return { device: d, perf, text: drops.join(', '), causes: [...causes, ...notes].slice(0, 4) };
  }
  return null;
}

/** Compact text of a comparison for the "Explain in plain English" model call. */
function compareForPrompt(cmp) {
  const lines = [`Older run: ${cmp.before.createdAt} · Newer run: ${cmp.after.createdAt} · Address: ${cmp.after.url}`];
  if (cmp.changeNotes) lines.push('', '## What the owner says they changed before the newer run', cmp.changeNotes.slice(0, 2000));
  for (const [d, v] of Object.entries(cmp.devices)) {
    if (!v) continue;
    lines.push('', `## ${d}`);
    lines.push(`Verdict: ${v.verdict}`);
    lines.push(`Scores: ${v.scores.map((s) => `${s.label} ${s.before ?? '—'} → ${s.after ?? '—'}`).join('; ')}`);
    lines.push(`Timings: ${v.metrics.map((m) => `${m.short} ${m.beforeText} → ${m.afterText}${m.significant ? ' (significant)' : ''}`).join('; ')}`);
    for (const w of v.warnings) lines.push(`Warning: ${w}`);
    for (const c of v.causes) {
      lines.push(`Change: ${c.headline}`);
      for (const r of c.reasons) lines.push(`- Likely cause: ${r.text}${r.evidence.length ? ` [${r.evidence.join('; ')}]` : ''}`);
    }
    for (const n of v.scoreNotes) lines.push(`Score note: ${n.text} [${n.evidence.join('; ')}]`);
    for (const o of v.other) lines.push(`Other: ${o.text}${o.evidence.length ? ` [${o.evidence.join('; ')}]` : ''}`);
    if (v.checks.fixed.length) lines.push(`Checks now passing: ${v.checks.fixed.map((a) => a.title).slice(0, 15).join('; ')}`);
    if (v.checks.added.length) lines.push(`Checks now failing: ${v.checks.added.map((a) => a.title).slice(0, 15).join('; ')}`);
    if (!v.hasDetail) lines.push('(One of these runs predates cause detail, so only scores, timings and checks can be compared.)');
  }
  lines.push('', '## Page source changes');
  if (cmp.source.changes.length) for (const s of cmp.source.changes.slice(0, 30)) lines.push(`- ${s.area}: ${s.text}`);
  else lines.push(cmp.source.note || 'None found.');
  return lines.join('\n').slice(0, 14000);
}

module.exports = { compareRuns, worstDrop, compareForPrompt, urlKey, THRESHOLDS };

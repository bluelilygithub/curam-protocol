// Charts in chat answers (docs/chat-figures.md "Charts"). ONE catalog of chart types: it writes the model's instructions
// (chartGuidance, read by the server through import()) and checks what the model wrote (checkChart, used by the browser), so the two
// cannot drift. Adding a chart type is one entry in CHART_TYPES plus its drawing in AnswerChart.jsx. Pure: no React, no DOM.

const FORMATS = ['number', 'percent', 'money'];

// Field kinds. min is a real requirement: fewer is broken data and the chart is refused. max is what reads well in the chat
// column: a chart with more is shortened to fit (thinned, the smallest merged into "Other", or the rest left off), with a line
// under the title saying so. Size never refuses a chart.
//   labels  : category or date names            { min, max }
//   series  : [{ name, values }] (null = missing) { min, max }  (values line up with labels)
//   values  : one number per label, all above 0  (shares of a whole)
//   signed  : one number per label, may be negative
//   items   : [{ label, value (text), sub?, tone? }] { min, max }
export const CHART_TYPES = {
  columns: {
    use: 'one value per category or period (sales by month, population by country)',
    draws: 'vertical columns',
    fields: { labels: { min: 2, max: 40 }, series: { min: 1, max: 1 } },
    example: { type: 'columns', title: 'Rainfall by month, Brisbane', note: 'Long-term monthly averages', source: 'Bureau of Meteorology, as quoted above', format: 'number', labels: ['Jan', 'Feb', 'Mar'], series: [{ name: 'Rainfall (mm)', values: [150, 164, 137] }] },
  },
  grouped: {
    use: 'two to four series compared side by side across the same categories (this year against last year)',
    draws: 'grouped columns',
    fields: { labels: { min: 2, max: 24 }, series: { min: 2, max: 4 } },
    example: { type: 'grouped', title: 'Revenue and costs by quarter', source: 'The figures you pasted', format: 'money', currency: 'AUD', labels: ['Q1', 'Q2'], series: [{ name: 'Revenue', values: [120000, 135000] }, { name: 'Costs', values: [90000, 97000] }] },
  },
  trend: {
    use: 'values changing over time (a price, a rate, a count across months or years); several series draw as one line each on the same scale (a portfolio against an index)',
    draws: 'a filled line, or one line per series with a legend',
    fields: { labels: { min: 2, max: 120 }, series: { min: 1, max: 6 } },
    example: { type: 'trend', title: 'Cash rate', source: 'RBA figures in the article above', format: 'percent', labels: ['2022', '2023', '2024'], series: [{ name: 'Cash rate', values: [3.1, 4.35, 4.35] }] },
  },
  breakdown: {
    use: 'parts of one whole (a budget split, market share); every value above 0',
    draws: 'a donut with a legend of shares',
    fields: { labels: { min: 2, max: 12 }, values: {} },
    example: { type: 'breakdown', title: 'Where the budget goes', source: 'Your budget above', format: 'money', currency: 'AUD', labels: ['Rent', 'Food', 'Transport'], values: [2400, 900, 400] },
  },
  gainloss: {
    use: 'changes that can be up or down (returns, budget variances, year-on-year change)',
    draws: 'bars left (down) and right (up) of zero, signed figures beside them',
    fields: { labels: { min: 1, max: 30 }, signed: {} },
    example: { type: 'gainloss', title: 'Change on last year', source: 'The two reports you attached', format: 'percent', labels: ['Sales', 'Margin', 'Staff costs'], values: [6.2, -1.4, 3.0] },
  },
  stats: {
    use: 'two to six headline numbers worth seeing at a glance (totals, averages, a key ratio)',
    draws: 'figure tiles, two across',
    fields: { items: { min: 1, max: 6 } },
    example: { type: 'stats', title: 'The loan at a glance', source: 'Your loan figures above', items: [{ label: 'Monthly repayment', value: '$3,780' }, { label: 'Total interest', value: '$611,000', sub: 'over 30 years' }, { label: 'Rate change', value: '+0.25%', sub: '+$95 a month', tone: 'loss' }] },
  },
};

// Text lengths that read well; longer text is cut with an ellipsis, never refused.
const LIMITS = { title: 100, note: 200, source: 200, label: 60, value: 24, sub: 60 };

function fieldText(kind, f) {
  if (kind === 'labels') return `"labels": at least ${f.min} short names (up to ${f.max} read well; more are shortened to fit)`;
  if (kind === 'series') {
    return f.max === 1
      ? '"series": 1 { "name", "values" }, one number per label (null where unknown)'
      : `"series": ${f.min}-${f.max} of { "name", "values" }, each with one number per label (null where unknown)`;
  }
  if (kind === 'values') return '"values": one number per label, all above 0';
  if (kind === 'signed') return '"values": one number per label, negative for down';
  if (kind === 'items') return `"items": up to ${f.max} of { "label", "value" (the figure as you want it shown, short), "sub"? (a short line under it), "tone"? ("gain" | "loss", only when the sub-line or value has a sign) }`;
  return '';
}

/** The model's instructions for charts, written from CHART_TYPES. */
export function chartGuidance() {
  const types = Object.entries(CHART_TYPES).map(([name, t]) => [
    `- "${name}" (${t.draws}): for ${t.use}.`,
    `  Fields: ${Object.entries(t.fields).map(([k, f]) => fieldText(k, f)).join('; ')}.`,
    `  Example: ${JSON.stringify(t.example)}`,
  ].join('\n')).join('\n');
  return `CHARTS IN YOUR ANSWERS
When real numbers are central to the answer (a comparison, a trend, a breakdown, a few key figures), Vault can draw them as an interactive chart in your reply. Use a chart for numbers and a figure (svg) for ideas and structures; never both for the same thing. At most one chart per reply, and none for ordinary answers or when only one or two numbers are involved (just say them).

The numbers must be real: from the person's messages, attached files, web search results or notes in this conversation, or well-established facts you are certain of. Never invent, estimate or round numbers just to fill a chart; if you do not have the real figures, do not draw one.

How: explain in words first, then put the chart after the text it supports, as a fenced code block whose language is chart (\`\`\`chart ... \`\`\`) holding ONE JSON object:
- "type": one of the types below
- "title": short (about ${LIMITS.title} characters at most)
- "note": optional, one line, e.g. the period or what the values mean
- "source": required, where the numbers came from in plain words
- "format": ${FORMATS.map((f) => `"${f}"`).join(' | ')} (percent values are written as 12.5 for 12.5%); with "money", optional "currency" (3-letter code, default AUD). Not used by "stats".
- plus the fields of its type:
${types}

Write plain JSON (double quotes, no comments, no trailing commas). Use the same names for things as your text does. In your text call it "the chart"; never mention JSON or code.`;
}

// ── Checking what the model wrote ──────────────────────────────────────────────────────────────────────────

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const hasText = (v) => typeof v === 'string' && v.trim().length > 0;
const clip = (v, max) => { const t = v.trim(); return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t; };
/** max evenly spaced indexes of n, first and last kept. */
const evenly = (n, max) => Array.from({ length: max }, (_, i) => Math.round((i * (n - 1)) / (max - 1)));

/**
 * Check a parsed ```chart object against the catalog. Returns { ok: true, chart } (only known fields, trimmed, shortened to fit)
 * or { ok: false, error } for broken data only. Unknown top-level fields are ignored, as OpenUI does.
 */
export function checkChart(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Not a chart object' };
  // columns and grouped are one chart with one or several series: take whichever fits what was written
  let type = raw.type;
  const nSeries = Array.isArray(raw.series) ? raw.series.length : 0;
  if (type === 'columns' && nSeries > 1) type = 'grouped';
  if (type === 'grouped' && nSeries === 1) type = 'columns';
  const t = CHART_TYPES[type];
  if (!t) return { ok: false, error: `Unknown chart type "${raw.type}"` };
  if (!hasText(raw.title)) return { ok: false, error: 'Title missing' };
  if (!hasText(raw.source)) return { ok: false, error: 'Source missing' };
  const chart = { type, title: clip(raw.title, LIMITS.title), note: hasText(raw.note) ? clip(raw.note, LIMITS.note) : null, source: clip(raw.source, LIMITS.source) };
  if (type !== 'stats') {
    const format = raw.format == null ? 'number' : raw.format;
    if (!FORMATS.includes(format)) return { ok: false, error: `Unknown format "${raw.format}"` };
    if (raw.currency != null && !(typeof raw.currency === 'string' && /^[A-Z]{3}$/.test(raw.currency))) return { ok: false, error: 'Currency must be a 3-letter code' };
    chart.format = format;
    chart.currency = format === 'money' ? (raw.currency || 'AUD') : null;
  }
  for (const [kind, f] of Object.entries(t.fields)) {
    if (kind === 'labels') {
      const l = raw.labels;
      if (!Array.isArray(l) || l.length < f.min || !l.every(hasText)) return { ok: false, error: `Needs at least ${f.min} labels, each a name` };
      chart.labels = l.map((x) => clip(x, LIMITS.label));
    } else if (kind === 'series') {
      const s = raw.series;
      const n = chart.labels.length;
      if (!Array.isArray(s) || s.length < f.min) return { ok: false, error: `Needs at least ${f.min} series` };
      for (const one of s) {
        if (!one || !hasText(one.name)) return { ok: false, error: 'Each series needs a name' };
        if (!Array.isArray(one.values) || one.values.length !== n || !one.values.every((v) => v === null || isNum(v))) {
          return { ok: false, error: `Series "${one.name}" needs one number per label` };
        }
        if (!one.values.some(isNum)) return { ok: false, error: `Series "${one.name}" has no numbers` };
      }
      chart.series = s.map((one) => ({ name: clip(one.name, LIMITS.label), values: [...one.values] }));
    } else if (kind === 'values' || kind === 'signed') {
      const v = raw.values;
      if (!Array.isArray(v) || v.length !== chart.labels.length || !v.every(isNum)) return { ok: false, error: 'Needs one number per label' };
      if (kind === 'values' && !v.every((x) => x > 0)) return { ok: false, error: 'Every part must be above 0' };
      chart.values = [...v];
    } else if (kind === 'items') {
      const it = raw.items;
      if (!Array.isArray(it) || it.length < f.min) return { ok: false, error: `Needs at least ${f.min} figure` };
      for (const x of it) {
        if (!x || !hasText(x.label) || !hasText(x.value)) return { ok: false, error: 'Each figure needs a label and a value' };
        if (x.tone != null && !['gain', 'loss'].includes(x.tone)) return { ok: false, error: 'Tone must be gain or loss' };
      }
      chart.items = it.map((x) => ({ label: clip(x.label, LIMITS.label), value: clip(x.value, LIMITS.value), sub: hasText(x.sub) ? clip(x.sub, LIMITS.sub) : null, tone: x.tone || null }));
    }
  }
  chart.shortened = fit(chart, t.fields);
  return { ok: true, chart };
}

/** Shorten a checked chart to what reads well (CHART_TYPES max). Returns the plain-words lines saying what was shortened. */
function fit(c, fields) {
  const said = [];
  const keepAt = (idx) => {
    c.labels = idx.map((i) => c.labels[i]);
    if (c.series) c.series = c.series.map((s) => ({ ...s, values: idx.map((i) => s.values[i]) }));
    if (c.values) c.values = idx.map((i) => c.values[i]);
  };
  if (c.series && c.series.length > fields.series.max) {
    said.push(`The first ${fields.series.max} of ${c.series.length} series are shown.`);
    c.series = c.series.slice(0, fields.series.max);
  }
  const n = c.labels ? c.labels.length : 0;
  const max = fields.labels ? fields.labels.max : Infinity;
  if (n > max) {
    if (c.type === 'trend') {
      keepAt(evenly(n, max));
      said.push(`${max} of ${n} points are shown, evenly spaced; the first and last are exact.`);
    } else if (c.type === 'breakdown') {
      // the largest parts keep their place; the rest become one "Other" part, so the total is unchanged
      const order = c.values.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]);
      const keep = new Set(order.slice(0, max - 1).map(([, i]) => i));
      const rest = order.slice(max - 1);
      const idx = [...keep].sort((a, b) => a - b);
      c.labels = [...idx.map((i) => c.labels[i]), `Other (${rest.length})`];
      c.values = [...idx.map((i) => c.values[i]), rest.reduce((a, [v]) => a + v, 0)];
      said.push(`The ${rest.length} smallest parts are combined as Other.`);
    } else if (c.type === 'gainloss') {
      const idx = c.values.map((v, i) => [Math.abs(v), i]).sort((a, b) => b[0] - a[0]).slice(0, max).map(([, i]) => i).sort((a, b) => a - b);
      keepAt(idx);
      said.push(`The ${max} largest of ${n} changes are shown.`);
    } else {
      keepAt(evenly(n, max).filter((v, i, a) => a.indexOf(v) === i));
      said.push(`${c.labels.length} of ${n} columns are shown, evenly spaced.`);
    }
  }
  if (c.items && c.items.length > fields.items.max) {
    said.push(`The first ${fields.items.max} of ${c.items.length} figures are shown.`);
    c.items = c.items.slice(0, fields.items.max);
  }
  return said;
}

/** Read the text of a ```chart block. state: 'ready' | 'drawing' (still arriving) | 'invalid' (show as code). */
export function readChart(code, { streaming = false } = {}) {
  const text = String(code || '').trim();
  let raw;
  try { raw = JSON.parse(text); } catch { return streaming ? { state: 'drawing' } : { state: 'invalid', error: 'Not valid JSON' }; }
  const checked = checkChart(raw);
  if (!checked.ok) return streaming ? { state: 'drawing' } : { state: 'invalid', error: checked.error };
  return { state: 'ready', chart: checked.chart };
}

// ── Wording numbers ────────────────────────────────────────────────────────────────────────────────────────

const MINUS = '−';
/** A value as text in the chart's format; compact (1.2M) for axis ticks; signed (+/−) for changes. */
export function formatValue(v, { format = 'number', currency = 'AUD' } = {}, { compact = false, signed = false } = {}) {
  if (!isNum(v)) return '—';
  const abs = Math.abs(v);
  const opts = compact ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: abs >= 100 ? 0 : 2 };
  let body;
  // currency style shows cents by default ($0.00 on an axis); only show them when the value has them and is small
  if (format === 'money') body = abs.toLocaleString('en-AU', { style: 'currency', currency, minimumFractionDigits: 0, ...opts, ...(compact ? {} : { maximumFractionDigits: abs >= 100 ? 0 : 2 }) });
  else if (format === 'percent') body = `${abs.toLocaleString('en-AU', { maximumFractionDigits: compact ? 1 : 2 })}%`;
  else body = abs.toLocaleString('en-AU', opts);
  const sign = v < 0 ? MINUS : signed && v > 0 ? '+' : '';
  return `${sign}${body}`;
}

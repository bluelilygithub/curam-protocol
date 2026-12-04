// Charts in chat answers (docs/chat-figures.md "Charts"). ONE catalog of chart types: it writes the model's instructions
// (chartGuidance, read by the server through import()) and checks what the model wrote (checkChart, used by the browser), so the two
// cannot drift. Adding a chart type is one entry in CHART_TYPES plus its drawing in AnswerChart.jsx. Pure: no React, no DOM.

const FORMATS = ['number', 'percent', 'money'];

// Field kinds, each with the limits that both the instructions and the checks use.
//   labels  : category or date names            { min, max }
//   series  : [{ name, values }] (null = missing) { min, max }  (values line up with labels)
//   values  : one number per label, all above 0  (shares of a whole)
//   signed  : one number per label, may be negative
//   items   : [{ label, value (text), sub?, tone? }] { min, max }
export const CHART_TYPES = {
  columns: {
    use: 'one value per category or period (sales by month, population by country)',
    draws: 'vertical columns',
    fields: { labels: { min: 2, max: 24 }, series: { min: 1, max: 1 } },
    example: { type: 'columns', title: 'Rainfall by month, Brisbane', note: 'Long-term monthly averages', source: 'Bureau of Meteorology, as quoted above', format: 'number', labels: ['Jan', 'Feb', 'Mar'], series: [{ name: 'Rainfall (mm)', values: [150, 164, 137] }] },
  },
  grouped: {
    use: 'two to four series compared side by side across the same categories (this year against last year)',
    draws: 'grouped columns',
    fields: { labels: { min: 2, max: 16 }, series: { min: 2, max: 4 } },
    example: { type: 'grouped', title: 'Revenue and costs by quarter', source: 'The figures you pasted', format: 'money', currency: 'AUD', labels: ['Q1', 'Q2'], series: [{ name: 'Revenue', values: [120000, 135000] }, { name: 'Costs', values: [90000, 97000] }] },
  },
  trend: {
    use: 'one value changing over time (a price, a rate, a count across years or months)',
    draws: 'a filled line',
    fields: { labels: { min: 3, max: 60 }, series: { min: 1, max: 1 } },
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
    fields: { labels: { min: 1, max: 24 }, signed: {} },
    example: { type: 'gainloss', title: 'Change on last year', source: 'The two reports you attached', format: 'percent', labels: ['Sales', 'Margin', 'Staff costs'], values: [6.2, -1.4, 3.0] },
  },
  stats: {
    use: 'two to four headline numbers worth seeing at a glance (totals, averages, a key ratio)',
    draws: 'a row of figure tiles',
    fields: { items: { min: 1, max: 4 } },
    example: { type: 'stats', title: 'The loan at a glance', source: 'Your loan figures above', items: [{ label: 'Monthly repayment', value: '$3,780' }, { label: 'Total interest', value: '$611,000', sub: 'over 30 years' }, { label: 'Rate change', value: '+0.25%', sub: '+$95 a month', tone: 'loss' }] },
  },
};

const LIMITS = { title: 100, note: 200, source: 200, label: 60, value: 24, sub: 60 };

function fieldText(kind, f) {
  if (kind === 'labels') return `"labels": ${f.min}-${f.max} short names (each up to ${LIMITS.label} characters)`;
  if (kind === 'series') {
    return f.max === 1
      ? '"series": exactly 1 { "name", "values" }, one number per label (null where unknown)'
      : `"series": ${f.min}-${f.max} of { "name", "values" }, each with one number per label (null where unknown)`;
  }
  if (kind === 'values') return '"values": one number per label, all above 0';
  if (kind === 'signed') return '"values": one number per label, negative for down';
  if (kind === 'items') return `"items": ${f.min}-${f.max} of { "label", "value" (the figure as you want it shown, up to ${LIMITS.value} characters), "sub"? (a short line under it), "tone"? ("gain" | "loss", only when the sub-line or value has a sign) }`;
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
- "title": up to ${LIMITS.title} characters
- "note": optional, one line (up to ${LIMITS.note} characters), e.g. the period or what the values mean
- "source": required, where the numbers came from in plain words (up to ${LIMITS.source} characters)
- "format": ${FORMATS.map((f) => `"${f}"`).join(' | ')} (percent values are written as 12.5 for 12.5%); with "money", optional "currency" (3-letter code, default AUD). Not used by "stats".
- plus the fields of its type:
${types}

Write plain JSON (double quotes, no comments, no trailing commas). Use the same names for things as your text does. In your text call it "the chart"; never mention JSON or code.`;
}

// ── Checking what the model wrote ──────────────────────────────────────────────────────────────────────────

const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Check a parsed ```chart object against the catalog. Returns { ok: true, chart } (only known fields, trimmed) or { ok: false, error }.
 * Unknown top-level fields are ignored, as OpenUI does; anything wrong in a known field fails the whole chart (shown as code instead).
 */
export function checkChart(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Not a chart object' };
  const t = CHART_TYPES[raw.type];
  if (!t) return { ok: false, error: `Unknown chart type "${raw.type}"` };
  if (!isText(raw.title, LIMITS.title)) return { ok: false, error: 'Title missing or too long' };
  if (raw.note != null && !isText(raw.note, LIMITS.note)) return { ok: false, error: 'Note too long' };
  if (!isText(raw.source, LIMITS.source)) return { ok: false, error: 'Source missing or too long' };
  const chart = { type: raw.type, title: raw.title.trim(), note: raw.note ? raw.note.trim() : null, source: raw.source.trim() };
  if (raw.type !== 'stats') {
    const format = raw.format == null ? 'number' : raw.format;
    if (!FORMATS.includes(format)) return { ok: false, error: `Unknown format "${raw.format}"` };
    if (raw.currency != null && !(typeof raw.currency === 'string' && /^[A-Z]{3}$/.test(raw.currency))) return { ok: false, error: 'Currency must be a 3-letter code' };
    chart.format = format;
    chart.currency = format === 'money' ? (raw.currency || 'AUD') : null;
  }
  for (const [kind, f] of Object.entries(t.fields)) {
    if (kind === 'labels') {
      const l = raw.labels;
      if (!Array.isArray(l) || l.length < f.min || l.length > f.max || !l.every((x) => isText(x, LIMITS.label))) {
        return { ok: false, error: `Labels must be ${f.min}-${f.max} short names` };
      }
      chart.labels = l.map((x) => x.trim());
    } else if (kind === 'series') {
      const s = raw.series;
      const n = (raw.labels || []).length;
      if (!Array.isArray(s) || s.length < f.min || s.length > f.max) return { ok: false, error: `Needs ${f.min === f.max ? f.min : `${f.min}-${f.max}`} series` };
      for (const one of s) {
        if (!one || !isText(one.name, LIMITS.label)) return { ok: false, error: 'Each series needs a short name' };
        if (!Array.isArray(one.values) || one.values.length !== n || !one.values.every((v) => v === null || isNum(v))) {
          return { ok: false, error: `Series "${one.name}" needs one number per label` };
        }
        if (!one.values.some(isNum)) return { ok: false, error: `Series "${one.name}" has no numbers` };
      }
      chart.series = s.map((one) => ({ name: one.name.trim(), values: [...one.values] }));
    } else if (kind === 'values' || kind === 'signed') {
      const v = raw.values;
      const n = (raw.labels || []).length;
      if (!Array.isArray(v) || v.length !== n || !v.every(isNum)) return { ok: false, error: 'Needs one number per label' };
      if (kind === 'values' && !v.every((x) => x > 0)) return { ok: false, error: 'Every part must be above 0' };
      chart.values = [...v];
    } else if (kind === 'items') {
      const it = raw.items;
      if (!Array.isArray(it) || it.length < f.min || it.length > f.max) return { ok: false, error: `Needs ${f.min}-${f.max} figures` };
      for (const x of it) {
        if (!x || !isText(x.label, LIMITS.label) || !isText(x.value, LIMITS.value)) return { ok: false, error: 'Each figure needs a label and a value' };
        if (x.sub != null && !isText(x.sub, LIMITS.sub)) return { ok: false, error: 'Sub-line too long' };
        if (x.tone != null && !['gain', 'loss'].includes(x.tone)) return { ok: false, error: 'Tone must be gain or loss' };
      }
      chart.items = it.map((x) => ({ label: x.label.trim(), value: x.value.trim(), sub: x.sub ? x.sub.trim() : null, tone: x.tone || null }));
    }
  }
  return { ok: true, chart };
}

/** Read the text of a ```chart block. state: 'ready' | 'drawing' (still arriving) | 'invalid' (show as code). */
export function readChart(code, { streaming = false } = {}) {
  const text = String(code || '').trim();
  if (text.length > 20000) return { state: 'invalid', error: 'Too long' };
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

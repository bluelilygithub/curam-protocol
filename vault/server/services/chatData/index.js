'use strict';

// Charts from the person's own Vault data in chat (docs/chat-figures.md "Charts from your Finance and Shares data").
// Two read-only chat tools: vault_finance and vault_shares. Each offers a FIXED list of views (no free queries) and fetches through the
// tool's own code, so a chart shows the same numbers as the Finance and Shares screens:
//   Finance: routes/finance.js runReport (the in-process report runner the FY pack uses)
//   Shares:  services/sharesChartData.getChartData (what the Charts tab calls)
// Results are trimmed to what a chart needs. Offered only with the chatFigures flag AND the finance / shares feature
// (chat.js decides); every call uses the signed-in person's id, never one from the model.

const { getLogger } = require('../../middleware/requestContext');

const MAX_CALLS = 2;      // per reply, e.g. two views to compare
const MAX_ROWS = 12;      // categories, clients, holdings: the rest are summed as "Other"
const MAX_POINTS = 60;    // points over time
const MAX_MOVES = 24;     // per-holding returns and day moves (a gain/loss chart takes up to 24)
// These caps must fit the chart catalog (client/src/components/charts/answerCharts.mjs); chatData.test.js fails if they do not.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const num = (v) => (v == null || v === '' ? 0 : Number(v));

function today() { return new Date().toISOString().slice(0, 10); }
function fyStart(d = today()) {
  const y = Number(d.slice(0, 4));
  const start = Number(d.slice(5, 7)) >= 7 ? y : y - 1;
  return `${start}-07-01`;
}

/** Keep the top rows by a value and sum the rest into one "Other" row (charts stay readable). */
function topRows(rows, key, label, max = MAX_ROWS) {
  const sorted = [...rows].sort((a, b) => Math.abs(num(b[key])) - Math.abs(num(a[key])));
  if (sorted.length <= max) return sorted;
  const kept = sorted.slice(0, max - 1);
  const rest = sorted.slice(max - 1);
  const other = { [label]: `Other (${rest.length})` };
  for (const k of Object.keys(rest[0])) if (k !== label && typeof rest[0][k] === 'number') other[k] = round2(rest.reduce((s, r) => s + num(r[k]), 0));
  return [...kept, other];
}

/** At most MAX_POINTS, evenly spaced, always keeping the last. */
function thin(points, max = MAX_POINTS) {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => points[Math.round(i * step)]);
}

// ── Finance ──────────────────────────────────────────────────────────────────────────────────────────────────

const FINANCE_VIEWS = {
  income_expenses: { text: 'income and expenses per month, last 12 months (from the journal)', range: false },
  bank_balance: { text: 'bank balance at the end of each month, last 12 months', range: false },
  gst_quarters: { text: 'GST collected and GST paid per BAS quarter, last 8 quarters', range: false },
  profit_loss: { text: 'profit and loss for a period: total income, total expenses, net, and the accounts behind them', range: true },
  expenses_by_category: { text: 'expenses by category for a period (ex-GST)', range: true },
  sales_by_client: { text: 'sales by client for a period (ex-GST, with amounts outstanding)', range: true },
  purchases_by_supplier: { text: 'purchases by supplier for a period (ex-GST)', range: true },
};

async function financeView(userId, view, from, to) {
  const runReport = (...a) => require('../../routes/finance').runReport(...a);
  const period = `${from} to ${to}`;
  if (view === 'income_expenses') {
    const { points } = await runReport('chart-income-expense', userId);
    return { period: 'last 12 months', rows: points.map((p) => ({ month: p.month, income: p.income, expenses: p.expense, net: round2(p.income - p.expense) })) };
  }
  if (view === 'bank_balance') {
    const { points } = await runReport('chart-cash-flow', userId);
    const byMonth = new Map();
    for (const p of points) byMonth.set(p.date.slice(0, 7), p.balance); // last movement of each month wins
    return { period: 'last 12 months', rows: [...byMonth].map(([month, balance]) => ({ month, balance })), note: 'Balance after the last bank movement in each month; months with no movement are left out.' };
  }
  if (view === 'gst_quarters') {
    const { points } = await runReport('chart-gst-quarters', userId);
    return { period: 'last 8 BAS quarters', rows: points.map((p) => ({ quarterStarting: p.label, gstCollected: p.gstCollected, gstPaid: p.gstPaid, net: round2(p.gstCollected - p.gstPaid) })) };
  }
  if (view === 'profit_loss') {
    const r = await runReport('profit-loss', userId, { from, to });
    const acct = (list) => topRows((list || []).map((a) => ({ account: a.name, amount: round2(a.amount) })), 'amount', 'account');
    return { period, totals: { income: round2(r.totalIncome), expenses: round2(r.totalExpense), net: round2(r.net ?? (r.totalIncome - r.totalExpense)) }, income: acct(r.income), expenses: acct(r.expenses) };
  }
  const report = { expenses_by_category: ['expenses-by-category', 'category', 'amount'], sales_by_client: ['sales-by-client', 'client', 'subtotal'], purchases_by_supplier: ['purchases-by-supplier', 'supplier', 'amount'] }[view];
  const r = await runReport(report[0], userId, { from, to });
  const [label, value] = [report[1], report[2]];
  const rows = (r.sections?.[0]?.rows || []).map((x) => {
    const row = { [label]: x[label], amountExGst: round2(x[value]) };
    if (x.outstanding != null) row.outstanding = round2(x.outstanding);
    return row;
  });
  return { period, rows: topRows(rows, 'amountExGst', label), total: round2(rows.reduce((s, x) => s + x.amountExGst, 0)) };
}

// ── Shares ───────────────────────────────────────────────────────────────────────────────────────────────────

const SHARES_VIEWS = {
  allocation: { text: 'what each holding is worth now and its share of the holdings (AUD)' },
  returns: { text: 'each holding\'s gain or loss against what was paid (unrealised, % and AUD)' },
  today: { text: "today's move: the holdings against Nasdaq, SOX and ASX 200, and each holding's day change %" },
  value_over_time: { text: 'portfolio value over the chosen range: total, holdings, cost basis (AUD)' },
};
const SHARES_RANGES = ['7d', '30d', '90d', '12m', 'fy', 'all'];

async function sharesView(userId, view, range) {
  const data = await require('../sharesChartData').getChartData(userId, view === 'value_over_time' ? range : '30d');
  const asOf = data.asOf ? String(data.asOf).slice(0, 16).replace('T', ' ') : null;
  const name = (h) => h.symbol;
  // holdings exist but no current prices came back (market data down or not set up): say so, rather than look like an empty portfolio
  const held = (data.holdingPnl || []).length;
  const unpriced = held > 0 && !(data.holdingPnl || []).some((h) => h.valueAud != null);
  const note = unpriced ? `${held} holdings found, but no current prices are available right now, so values and returns cannot be shown.` : held === 0 ? 'No share holdings are recorded in Vault.' : undefined;
  if (view === 'allocation') {
    return { asOf, note, rows: topRows((data.allocation || []).map((h) => ({ holding: name(h), valueAud: round2(h.valueAud), pct: h.pct })), 'valueAud', 'holding') };
  }
  if (view === 'returns') {
    return { asOf, note, rows: (data.holdingPnl || []).filter((h) => h.pnlPct != null).map((h) => ({ holding: name(h), returnPct: round2(h.pnlPct), gainAud: round2(h.pnlAud) })).slice(0, MAX_MOVES) };
  }
  if (view === 'today') {
    return {
      asOf, note,
      benchmarks: (data.benchmarksToday || []).filter((b) => b.pct != null).map((b) => ({ label: b.label, pct: b.pct })),
      holdings: (data.dayMovers || []).map((h) => ({ holding: name(h), dayPct: round2(h.dayChangePct) })).slice(0, MAX_MOVES),
    };
  }
  const points = thin((data.portfolioSnapshots || []).map((s) => ({
    date: String(s.recordedAt instanceof Date ? s.recordedAt.toISOString() : s.recordedAt).slice(0, 10),
    totalAud: round2(s.totalValueAud), holdingsAud: round2(s.holdingsValueAud), costBasisAud: round2(s.costBasisAud),
  })));
  return { range, asOf, rows: points, note: points.length < 3 ? 'Too few stored snapshots in this range for a trend.' : undefined };
}

// ── Tool definitions ─────────────────────────────────────────────────────────────────────────────────────────

const viewList = (views) => Object.entries(views).map(([k, v]) => `${k}: ${v.text}`).join('; ');
const TOOLS = {
  finance: {
    name: 'vault_finance',
    description: `Read the person's own Finance books in Vault (read-only), to chart or discuss them. Views: ${viewList(FINANCE_VIEWS)}. Amounts are AUD.`,
    props: {
      view: { type: 'string', enum: Object.keys(FINANCE_VIEWS), description: 'Which view to read.' },
      from: { type: 'string', description: 'YYYY-MM-DD start, for views over a period. Default: start of the current financial year (1 July).' },
      to: { type: 'string', description: 'YYYY-MM-DD end, for views over a period. Default: today.' },
    },
  },
  shares: {
    name: 'vault_shares',
    description: `Read the person's own share portfolio in Vault (read-only), to chart or discuss it. Views: ${viewList(SHARES_VIEWS)}. Amounts are AUD. Never advice.`,
    props: {
      view: { type: 'string', enum: Object.keys(SHARES_VIEWS), description: 'Which view to read.' },
      range: { type: 'string', enum: SHARES_RANGES, description: 'For value_over_time only. Default 90d.' },
    },
  },
};

const anthropicDefinitions = (kinds) => kinds.map((k) => ({
  name: TOOLS[k].name, description: TOOLS[k].description,
  input_schema: { type: 'object', properties: TOOLS[k].props, required: ['view'], additionalProperties: false },
}));
const geminiDeclarations = (kinds) => kinds.map((k) => ({
  name: TOOLS[k].name, description: TOOLS[k].description,
  parameters: {
    type: 'OBJECT', required: ['view'],
    properties: Object.fromEntries(Object.entries(TOOLS[k].props).map(([p, d]) => [p, { type: 'STRING', description: d.description, ...(d.enum ? { enum: d.enum } : {}) }])),
  },
}));
const names = (kinds) => kinds.map((k) => TOOLS[k].name);

/** Which data tools this person gets: only with figures and charts on, and only for the tools they can open. */
function enabledKinds({ figures, finance, shares }) {
  if (!figures) return [];
  return [...(finance ? ['finance'] : []), ...(shares ? ['shares'] : [])];
}

function guidance(kinds) {
  if (!kinds.length) return '';
  const what = kinds.map((k) => (k === 'finance' ? 'their Finance books (vault_finance)' : 'their share portfolio (vault_shares)')).join(' and ');
  return `YOUR DATA IN VAULT
You can read ${what} with a tool, read-only. When the person asks about their own figures (how their income or spending went, where their money goes, how their shares are doing), call the tool for the view that answers it, then explain and, when it helps, draw a chart from what it returned. Use only the numbers the tool returned: never estimate or fill gaps. Put "Your Vault Finance data" or "Your Vault Shares data" and the period or as-of time in the chart's source. If the tool returns no rows or an error, say so plainly instead of drawing. At most ${MAX_CALLS} data calls per reply. For shares, describe and explain; never give buy, sell or hold advice.`;
}

/** Check the model's arguments. Returns { ok, view, from?, to?, range? } or { ok: false, error }. */
function checkArgs(kind, args) {
  const a = args && typeof args === 'object' ? args : {};
  if (kind === 'finance') {
    if (!FINANCE_VIEWS[a.view]) return { ok: false, error: `Unknown view. Use one of: ${Object.keys(FINANCE_VIEWS).join(', ')}.` };
    const from = a.from || fyStart();
    const to = a.to || today();
    if (!DATE_RE.test(from) || !DATE_RE.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) return { ok: false, error: 'Dates must be YYYY-MM-DD.' };
    if (from > to) return { ok: false, error: '"from" is after "to".' };
    if (Date.parse(to) - Date.parse(from) > 6 * 366 * 86400000) return { ok: false, error: 'At most six years at a time.' };
    return { ok: true, view: a.view, from, to };
  }
  if (!SHARES_VIEWS[a.view]) return { ok: false, error: `Unknown view. Use one of: ${Object.keys(SHARES_VIEWS).join(', ')}.` };
  const range = a.range || '90d';
  if (!SHARES_RANGES.includes(range)) return { ok: false, error: `Range must be one of: ${SHARES_RANGES.join(', ')}.` };
  return { ok: true, view: a.view, range };
}

/** Run a reply's data calls ({ name, args }) for this person; at most MAX_CALLS, the rest refused. Results in call order. */
async function runToolCalls(calls, userId, kinds, { finance = financeView, shares = sharesView } = {}) {
  const results = [];
  for (let i = 0; i < calls.length; i += 1) {
    const kind = kinds.find((k) => TOOLS[k].name === calls[i].name);
    if (!kind) { results.push({ ok: false, error: 'Not available.' }); continue; }
    if (i >= MAX_CALLS) { results.push({ ok: false, error: `At most ${MAX_CALLS} data calls per reply.` }); continue; }
    const args = checkArgs(kind, calls[i].args);
    if (!args.ok) { results.push(args); continue; }
    try {
      const data = kind === 'finance' ? await finance(userId, args.view, args.from, args.to) : await shares(userId, args.view, args.range);
      results.push({ ok: true, source: kind === 'finance' ? 'Vault Finance' : 'Vault Shares', view: args.view, currency: 'AUD', ...data });
    } catch (err) {
      getLogger().warn({ err: err.message, view: args.view }, '[chatData] view failed');
      results.push({ ok: false, error: 'That data could not be read just now.' });
    }
  }
  return results;
}

module.exports = {
  TOOLS, FINANCE_VIEWS, SHARES_VIEWS, MAX_CALLS, MAX_ROWS, MAX_POINTS, MAX_MOVES,
  enabledKinds, guidance, names, anthropicDefinitions, geminiDeclarations, checkArgs, runToolCalls,
  _internal: { topRows, thin, fyStart, financeView, sharesView },
};

// node client/src/components/charts/answerCharts.test.mjs
import assert from 'node:assert/strict';
import { CHART_TYPES, chartGuidance, checkChart, readChart, formatValue } from './answerCharts.mjs';

// The catalog agrees with itself: every type's example passes the checks, and the instructions name every type with its example.
const guidance = chartGuidance();
for (const [name, t] of Object.entries(CHART_TYPES)) {
  const r = checkChart(t.example);
  assert.ok(r.ok, `${name} example fails its own checks: ${r.error}`);
  assert.ok(guidance.includes(`- "${name}"`), `${name} missing from the instructions`);
  assert.ok(guidance.includes(JSON.stringify(t.example)), `${name} example missing from the instructions`);
}

const base = { type: 'columns', title: 'T', source: 'S', labels: ['a', 'b'], series: [{ name: 'n', values: [1, null] }] };
assert.equal(checkChart(base).ok, true);
assert.equal(checkChart(base).chart.format, 'number');
assert.equal(checkChart({ ...base, extra: 1 }).ok, true, 'unknown top-level fields are ignored');
assert.equal('extra' in checkChart({ ...base, extra: 1 }).chart, false);
// refused
assert.equal(checkChart({ ...base, type: 'pie3d' }).ok, false);
assert.equal(checkChart({ ...base, source: '' }).ok, false, 'source is required');
assert.equal(checkChart({ ...base, labels: ['a'] , series: [{ name: 'n', values: [1] }] }).ok, false, 'too few labels is broken data');
assert.equal(checkChart({ ...base, series: [{ name: 'n', values: [1] }] }).ok, false, 'values must line up with labels');
assert.equal(checkChart({ ...base, series: [{ name: 'n', values: [null, null] }] }).ok, false, 'no numbers at all');
assert.equal(checkChart({ ...base, series: [{ name: 'n', values: [1, '2'] }] }).ok, false, 'text is not a number');
assert.equal(checkChart({ ...base, format: 'bytes' }).ok, false);
assert.equal(checkChart({ ...base, format: 'money', currency: 'aud' }).ok, false);
assert.equal(checkChart({ ...base, format: 'money' }).chart.currency, 'AUD');
// columns and grouped follow the number of series written, rather than refusing
assert.equal(checkChart({ ...base, type: 'grouped' }).chart.type, 'columns');
assert.equal(checkChart({ ...base, series: [base.series[0], { name: 'm', values: [2, 3] }] }).chart.type, 'grouped');
assert.equal(checkChart({ type: 'breakdown', title: 'T', source: 'S', labels: ['a', 'b'], values: [1, 0] }).ok, false, 'breakdown parts above 0');
assert.equal(checkChart({ type: 'gainloss', title: 'T', source: 'S', labels: ['a', 'b'], values: [1, -2] }).ok, true);
assert.equal(checkChart({ type: 'stats', title: 'T', source: 'S', items: [{ label: 'a', value: '1', tone: 'up' }] }).ok, false);
assert.equal(checkChart({ type: 'stats', title: 'T', source: 'S', items: [] }).ok, false);

// size never refuses: long text is cut, long lists are shortened with a line saying so
const many = (n) => Array.from({ length: n }, (_, i) => i + 1);
const long = checkChart({ ...base, title: 'x'.repeat(300), labels: ['a'.repeat(90), 'b'] });
assert.equal(long.ok, true);
assert.equal(long.chart.title.length, 100);
assert.ok(long.chart.labels[0].endsWith('…'));
assert.deepEqual(checkChart(base).chart.shortened, []);
// the owner's live chart: portfolio against an index, two lines on one trend
const twoLines = checkChart({ type: 'trend', title: 'Portfolio vs SOX', source: 'S', format: 'number', labels: ['Oct 1', 'Oct 7', 'Oct 13'], series: [{ name: 'Your Portfolio', values: [100, 98, 95.3] }, { name: 'SOX Index', values: [100, 96.3, 89.9] }] });
assert.equal(twoLines.ok, true);
assert.equal(twoLines.chart.series.length, 2);
const bigTrend = checkChart({ type: 'trend', title: 'T', source: 'S', labels: many(400).map(String), series: [{ name: 'a', values: many(400) }, { name: 'b', values: many(400) }] }).chart;
assert.equal(bigTrend.labels.length, 120);
assert.equal(bigTrend.series[1].values.length, 120);
assert.deepEqual([bigTrend.labels[0], bigTrend.labels[119]], ['1', '400'], 'first and last kept');
assert.equal(bigTrend.shortened.length, 1);
const eightSeries = checkChart({ type: 'trend', title: 'T', source: 'S', labels: ['a', 'b'], series: many(8).map((i) => ({ name: `s${i}`, values: [i, i] })) }).chart;
assert.equal(eightSeries.series.length, 6);
const donut = checkChart({ type: 'breakdown', title: 'T', source: 'S', labels: many(20).map((i) => `p${i}`), values: many(20) }).chart;
assert.equal(donut.labels.length, 12);
assert.equal(donut.labels[11], 'Other (9)');
assert.equal(donut.values.reduce((a, b) => a + b, 0), 210, 'the total is unchanged');
const moves = checkChart({ type: 'gainloss', title: 'T', source: 'S', labels: many(50).map(String), values: many(50).map((i) => (i % 2 ? -i : i)) }).chart;
assert.equal(moves.values.length, 30);
assert.ok(moves.values.every((v) => Math.abs(v) > 20), 'the largest moves are the ones kept');
const cols = checkChart({ ...base, labels: many(100).map(String), series: [{ name: 'n', values: many(100) }] }).chart;
assert.ok(cols.labels.length <= 40 && cols.labels.length > 30);
assert.equal(checkChart({ type: 'stats', title: 'T', source: 'S', items: many(9).map((i) => ({ label: `l${i}`, value: String(i) })) }).chart.items.length, 6);

// reading a block
assert.equal(readChart(JSON.stringify(base)).state, 'ready');
assert.equal(readChart('{"type":"columns","ti', { streaming: true }).state, 'drawing');
assert.equal(readChart('{"type":"columns","ti').state, 'invalid');
assert.equal(readChart(JSON.stringify({ ...base, source: '' })).state, 'invalid');

// wording
assert.equal(formatValue(1234.5), '1,235');
assert.equal(formatValue(12.345), '12.35');
assert.equal(formatValue(12.5, { format: 'percent' }), '12.5%');
assert.equal(formatValue(-1.4, { format: 'percent' }, { signed: true }), '−1.4%');
assert.equal(formatValue(6.2, { format: 'percent' }, { signed: true }), '+6.2%');
assert.equal(formatValue(2400, { format: 'money', currency: 'AUD' }), '$2,400');
assert.equal(formatValue(1500000, {}, { compact: true }), '1.5M');
assert.equal(formatValue(null), '—');

console.log('answerCharts tests passed');

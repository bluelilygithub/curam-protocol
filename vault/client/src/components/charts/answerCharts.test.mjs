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
assert.equal(checkChart({ ...base, labels: ['a'] , series: [{ name: 'n', values: [1] }] }).ok, false, 'too few labels');
assert.equal(checkChart({ ...base, series: [{ name: 'n', values: [1] }] }).ok, false, 'values must line up with labels');
assert.equal(checkChart({ ...base, series: [{ name: 'n', values: [null, null] }] }).ok, false, 'no numbers at all');
assert.equal(checkChart({ ...base, series: [{ name: 'n', values: [1, '2'] }] }).ok, false, 'text is not a number');
assert.equal(checkChart({ ...base, format: 'bytes' }).ok, false);
assert.equal(checkChart({ ...base, format: 'money', currency: 'aud' }).ok, false);
assert.equal(checkChart({ ...base, format: 'money' }).chart.currency, 'AUD');
assert.equal(checkChart({ ...base, type: 'grouped' }).ok, false, 'grouped needs 2+ series');
assert.equal(checkChart({ type: 'breakdown', title: 'T', source: 'S', labels: ['a', 'b'], values: [1, 0] }).ok, false, 'breakdown parts above 0');
assert.equal(checkChart({ type: 'gainloss', title: 'T', source: 'S', labels: ['a', 'b'], values: [1, -2] }).ok, true);
assert.equal(checkChart({ type: 'stats', title: 'T', source: 'S', items: [{ label: 'a', value: '1', tone: 'up' }] }).ok, false);
assert.equal(checkChart({ type: 'stats', title: 'T', source: 'S', items: [] }).ok, false);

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

'use strict';
// node server/services/chatData/chatData.test.js   (no database: the views are stubbed)
const assert = require('assert');
const d = require('./index');

let failed = 0;
const check = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { failed += 1; console.log(`  FAIL ${name}: ${e.message}`); } };

(async () => {
  await check('tools only with figures on, and only for the tools the person can open', () => {
    assert.deepStrictEqual(d.enabledKinds({ figures: false, finance: true, shares: true }), []);
    assert.deepStrictEqual(d.enabledKinds({ figures: true, finance: true, shares: false }), ['finance']);
    assert.deepStrictEqual(d.enabledKinds({ figures: true, finance: false, shares: true }), ['shares']);
    assert.deepStrictEqual(d.names(['finance', 'shares']), ['vault_finance', 'vault_shares']);
    assert.strictEqual(d.guidance([]), '');
    assert.ok(d.guidance(['shares']).includes('vault_shares') && !d.guidance(['shares']).includes('vault_finance'));
  });

  await check('definitions: fixed view lists, no user id or free query anywhere', () => {
    for (const def of [...d.anthropicDefinitions(['finance', 'shares']), ...d.geminiDeclarations(['finance', 'shares'])]) {
      const props = (def.input_schema || def.parameters).properties;
      assert.ok(props.view.enum.length > 0);
      assert.ok(!Object.keys(props).some((k) => /user|sql|query|id$/i.test(k)), def.name);
    }
    assert.strictEqual(d.anthropicDefinitions(['finance'])[0].input_schema.additionalProperties, false);
  });

  await check('arguments are checked before anything is read', () => {
    assert.strictEqual(d.checkArgs('finance', { view: 'drop table' }).ok, false);
    assert.strictEqual(d.checkArgs('finance', { view: 'profit_loss', from: '2026-13-01' }).ok, false);
    assert.strictEqual(d.checkArgs('finance', { view: 'profit_loss', from: '2026-06-01', to: '2026-01-01' }).ok, false);
    assert.strictEqual(d.checkArgs('finance', { view: 'profit_loss', from: '2010-01-01', to: '2026-01-01' }).ok, false, 'six years max');
    const def = d.checkArgs('finance', { view: 'profit_loss' });
    assert.ok(def.ok && /-07-01$/.test(def.from) && def.to >= def.from, 'defaults to this financial year');
    assert.strictEqual(d.checkArgs('shares', { view: 'returns', range: 'forever' }).ok, false);
    assert.strictEqual(d.checkArgs('shares', { view: 'value_over_time' }).range, '90d');
  });

  await check('financial year start', () => {
    assert.strictEqual(d._internal.fyStart('2026-12-04'), '2026-07-01');
    assert.strictEqual(d._internal.fyStart('2026-03-31'), '2025-07-01');
  });

  await check('calls run for the signed-in person only, in order, at most two, failures reported plainly', async () => {
    const seen = [];
    const finance = async (userId, view, from, to) => { seen.push(['finance', userId, view]); if (view === 'gst_quarters') throw new Error('boom'); return { period: `${from} to ${to}`, rows: [{ month: '2026-11', income: 1 }] }; };
    const shares = async (userId, view, range) => { seen.push(['shares', userId, view, range]); return { rows: [] }; };
    const results = await d.runToolCalls([
      { name: 'vault_finance', args: { view: 'income_expenses', userId: 999 } },
      { name: 'vault_finance', args: { view: 'gst_quarters' } },
      { name: 'vault_shares', args: { view: 'returns' } },
      { name: 'vault_finance', args: { view: 'nope' } },
    ], 7, ['finance', 'shares'], { finance, shares });
    assert.strictEqual(results.length, 4);
    assert.ok(results[0].ok && results[0].source === 'Vault Finance' && results[0].rows.length === 1);
    assert.deepStrictEqual(results[1], { ok: false, error: 'That data could not be read just now.' });
    assert.strictEqual(results[2].ok, false, 'third call refused (two per reply)');
    assert.strictEqual(results[3].ok, false);
    assert.deepStrictEqual(seen.map((s) => s[1]), [7, 7], 'the model cannot pick whose data: always the signed-in id');
  });

  await check('a tool the person was not given is refused', async () => {
    const results = await d.runToolCalls([{ name: 'vault_shares', args: { view: 'returns' } }], 7, ['finance'], { shares: async () => { throw new Error('must not run'); } });
    assert.strictEqual(results[0].ok, false);
  });

  await check('long lists keep the top rows and sum the rest as Other; long series are thinned', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ category: `c${i}`, amountExGst: 20 - i }));
    const top = d._internal.topRows(rows, 'amountExGst', 'category');
    assert.strictEqual(top.length, 12);
    assert.strictEqual(top[11].category, 'Other (9)');
    assert.strictEqual(top[11].amountExGst, 45); // 9+8+...+1
    const pts = Array.from({ length: 200 }, (_, i) => i);
    const t = d._internal.thin(pts);
    assert.strictEqual(t.length, 60);
    assert.strictEqual(t[59], 199);
  });

  await check('every list the tools return fits the chart that draws it (catalog limits)', async () => {
    const path = require('path');
    const { pathToFileURL } = require('url');
    const { CHART_TYPES } = await import(pathToFileURL(path.join(__dirname, '../../../client/src/components/charts/answerCharts.mjs')).href);
    const max = (t) => CHART_TYPES[t].fields.labels.max;
    assert.ok(d.MAX_ROWS <= max('breakdown'), `breakdown takes ${max('breakdown')}, tools return ${d.MAX_ROWS}`);
    assert.ok(d.MAX_ROWS <= max('columns'), 'columns');
    assert.ok(d.MAX_MOVES <= max('gainloss'), `gainloss takes ${max('gainloss')}, tools return ${d.MAX_MOVES}`);
    assert.ok(d.MAX_POINTS <= max('trend'), 'trend');
  });

  console.log(failed ? `chatData: ${failed} failed` : 'chatData tests passed');
  process.exit(failed ? 1 : 0);
})();

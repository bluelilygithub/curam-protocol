import React, { useMemo } from 'react';
import { useIcon } from '../../providers/IconProvider';
import CodeBlock from '../CodeBlock';
import ChartCard from './ChartCard';
import ColumnChart from './ColumnChart';
import GroupedColumns from './GroupedColumns';
import AreaTrend from './AreaTrend';
import DonutChart from './DonutChart';
import DivergingBars from './DivergingBars';
import StatTile from './StatTile';
import { readChart, formatValue } from './answerCharts.mjs';

// A chart the model put in its reply (```chart block, checked against the catalog in answerCharts.mjs), drawn with the chart kit.
// Anything that fails the checks once the reply has finished is shown as code, as before.
export default function AnswerChart({ code, streaming }) {
  const getIcon = useIcon();
  const read = useMemo(() => readChart(code, { streaming }), [code, streaming]);

  if (read.state === 'invalid') {
    // say why, so a chart that fails its checks is not just a mystery block of data
    return (
      <div className="not-prose my-4">
        <p className="text-xs mb-1.5" style={{ color: 'var(--color-muted)' }}>
          This chart could not be drawn ({read.error || 'unreadable'}). Its data is below.
        </p>
        <CodeBlock language="json" code={String(code || '').replace(/\n$/, '')} />
      </div>
    );
  }
  if (read.state === 'drawing') {
    return (
      <div
        className="not-prose my-4 flex items-center gap-2 rounded-2xl border px-4 py-6 text-xs"
        style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-muted)' }}
      >
        {getIcon('loader', { size: 12, className: 'animate-spin motion-reduce:animate-none' })}
        Drawing a chart…
      </div>
    );
  }
  const c = read.chart;
  return (
    <ChartCard title={c.title} subtitle={c.note} className="not-prose my-4">
      <ChartBody chart={c} />
      {c.shortened.length > 0 && <p className="text-xs" style={{ color: 'var(--color-muted)' }}>Shortened to fit: {c.shortened.join(' ')}</p>}
      <p className="text-xs" style={{ color: 'var(--color-muted)' }}>Source: {c.source}</p>
    </ChartCard>
  );
}

function ChartBody({ chart: c }) {
  const fmt = { format: c.format, currency: c.currency };
  const all = [...(c.series || []).flatMap((s) => s.values), ...(c.values || [])].filter((v) => typeof v === 'number');
  // the kit uses one formatter for axis and tooltip; large numbers go compact (1.2M) so the axis fits
  const compact = Math.max(0, ...all.map(Math.abs)) >= 10000;
  const format = (v) => formatValue(v, fmt, { compact });
  const aria = `${c.title}. Source: ${c.source}`;

  if (c.type === 'columns') {
    const s = c.series[0];
    const points = c.labels.map((x, i) => ({ x, y: s.values[i] }));
    return <ColumnChart points={points} xKey="x" yKey="y" name={s.name} format={format} ariaLabel={aria} />;
  }
  if (c.type === 'grouped' || c.type === 'trend') {
    const series = c.series.map((s, i) => ({ key: `s${i}`, name: s.name }));
    const points = c.labels.map((x, i) => Object.fromEntries([['x', x], ...c.series.map((s, j) => [`s${j}`, s.values[i]])]));
    const Chart = c.type === 'grouped' ? GroupedColumns : AreaTrend;
    return <Chart points={points} xKey="x" series={series} format={format} ariaLabel={aria} />;
  }
  if (c.type === 'breakdown') {
    const total = c.values.reduce((a, b) => a + b, 0);
    const slices = c.labels.map((label, i) => ({ key: `p${i}`, label, pct: (c.values[i] / total) * 100, detail: formatValue(c.values[i], fmt) }));
    return <DonutChart slices={slices} centreValue={formatValue(total, fmt, { compact })} centreLabel="Total" ariaLabel={aria} />;
  }
  if (c.type === 'gainloss') {
    const items = c.labels.map((label, i) => ({ key: `g${i}`, label, value: c.values[i], valueText: formatValue(c.values[i], fmt, { signed: true }) }));
    return <DivergingBars items={items} ariaLabel={aria} />;
  }
  if (c.type === 'stats') {
    return (
      // at most two across: the chat column is narrow even on a wide screen, and four tiles overflow with a big figure
      <div className={`grid gap-3 grid-cols-1 ${c.items.length > 1 ? 'sm:grid-cols-2' : ''}`}>
        {c.items.map((it, i) => <StatTile key={i} label={it.label} value={it.value} sub={it.sub} tone={it.tone} />)}
      </div>
    );
  }
  return null;
}

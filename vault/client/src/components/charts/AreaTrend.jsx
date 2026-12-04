import React from 'react';
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts';
import ChartTooltip from './ChartTooltip';
import { xAxisProps, yAxisProps, gridProps, animationProps, seriesColor, SERIES } from './chartTheme.mjs';

// One series as a soft-filled area, or several as one line each with a legend (series: [{ key, name }], points keyed by them).
// The kit has four series colours, so lines past the fourth repeat a colour dashed. format(v) for the axis and tooltip; xFormat(x) for the dates.
export default function AreaTrend({ points, xKey, yKey, name, series, format = (v) => v, xFormat = (x) => x, height = 220, ariaLabel }) {
  const lines = series || [{ key: yKey, name }];
  const several = lines.length > 1;
  return (
    <div role="img" aria-label={ariaLabel} style={{ height: several ? height + 28 : height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid {...gridProps} />
          <XAxis dataKey={xKey} tickFormatter={xFormat} minTickGap={40} {...xAxisProps} />
          <YAxis tickFormatter={format} domain={['auto', 'auto']} {...yAxisProps} />
          <Tooltip content={<ChartTooltip format={format} labelFormat={xFormat} />} />
          {several && <Legend wrapperStyle={{ fontSize: 12, color: 'var(--color-muted)' }} iconType="plainline" iconSize={14} />}
          {lines.map((s, i) => (
            <Area
              key={s.key} type="monotone" dataKey={s.key} name={s.name} connectNulls={several}
              stroke={seriesColor(i)} strokeWidth={several ? 2 : 2.5} strokeDasharray={i >= SERIES.length ? '6 4' : undefined}
              fill={seriesColor(i)} fillOpacity={several ? 0 : 0.12} {...animationProps()}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

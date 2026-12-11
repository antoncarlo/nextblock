'use client';

import { useState } from 'react';

export type ChartRange = '1M' | '6M' | '1Y' | 'Max';
const RANGE_SECONDS: Record<ChartRange, number> = { '1M': 30 * 86_400, '6M': 182 * 86_400, '1Y': 365 * 86_400, Max: Infinity };

export interface LineSeries {
  label: string;
  points: readonly { t: number; v: number }[];
  dashed?: boolean;
}

/** Line chart in raw SVG, with optional range buttons. Needs at least two points to draw. */
export function LineChart({
  series,
  ranges,
  format = (v) => v.toFixed(4),
}: {
  series: readonly LineSeries[];
  ranges?: readonly ChartRange[];
  format?: (v: number) => string;
}) {
  const [range, setRange] = useState<ChartRange>(ranges?.[ranges.length - 1] ?? 'Max');
  const latest = Math.max(0, ...series.flatMap((s) => s.points.map((p) => p.t)));
  const from = latest - RANGE_SECONDS[range];
  const visible = series.map((s) => ({ ...s, points: s.points.filter((p) => p.t >= from) }));
  const all = visible.flatMap((s) => s.points);

  const w = 720;
  const h = 200;
  const pad = 32;
  const tMin = Math.min(...all.map((p) => p.t));
  const tMax = Math.max(...all.map((p) => p.t));
  const vMin = Math.min(...all.map((p) => p.v));
  const vMax = Math.max(...all.map((p) => p.v));
  const tSpan = tMax - tMin || 1;
  const vSpan = vMax - vMin || Math.abs(vMax) * 0.01 || 1;
  const x = (t: number) => pad + ((t - tMin) / tSpan) * (w - pad * 2);
  const y = (v: number) => h - pad - ((v - vMin) / vSpan) * (h - pad * 2);

  return (
    <div>
      {ranges && ranges.length > 1 && (
        <div className="mb-2 flex justify-end gap-1">
          {ranges.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`glass-btn glass-btn-sm ${r === range ? 'glass-btn-primary' : 'glass-btn-secondary'}`}
            >
              {r}
            </button>
          ))}
        </div>
      )}
      {all.length < 2 ? (
        <p className="py-10 text-center text-sm text-gray-400">Not enough history in this range to draw a line.</p>
      ) : (
        <div className="overflow-x-auto">
          <svg width={w} height={h} role="img" aria-label={series.map((s) => s.label).join(', ')} style={{ maxWidth: '100%' }}>
            <line x1={pad} y1={h - pad} x2={w - pad} y2={h - pad} stroke="#E5E7EB" />
            {visible.map((s, i) => (
              <polyline
                key={s.label}
                points={s.points.map((p) => `${x(p.t)},${y(p.v)}`).join(' ')}
                fill="none"
                stroke={i === 0 ? '#1B3A6B' : '#9CA3AF'}
                strokeWidth={2}
                strokeDasharray={s.dashed ? '5 4' : undefined}
              />
            ))}
            <text x={pad} y={16} fontSize={11} fill="#6B7280">{format(vMax)}</text>
            <text x={pad} y={h - pad + 14} fontSize={11} fill="#6B7280">{format(vMin)}</text>
          </svg>
          <p className="mt-1 text-xs text-gray-500">
            {new Date(tMin * 1000).toLocaleDateString()} → {new Date(tMax * 1000).toLocaleDateString()}
          </p>
        </div>
      )}
    </div>
  );
}

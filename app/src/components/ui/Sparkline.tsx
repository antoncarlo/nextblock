/** The shape of a series, without axes: the figures stand beside it. Needs two points. */
export function Sparkline({ points, label, width = 84, height = 24 }: { points: readonly { t: number; v: number }[]; label: string; width?: number; height?: number }) {
  if (points.length < 2) return null;
  const ts = points.map((p) => p.t);
  const vs = points.map((p) => p.v);
  const t0 = Math.min(...ts);
  const v0 = Math.min(...vs);
  const tSpan = Math.max(...ts) - t0 || 1;
  const vSpan = Math.max(...vs) - v0;
  const x = (t: number) => 2 + ((t - t0) / tSpan) * (width - 4);
  const y = (v: number) => (vSpan === 0 ? height / 2 : height - 2 - ((v - v0) / vSpan) * (height - 4));
  return (
    <svg width={width} height={height} role="img" aria-label={label} className="shrink-0">
      <polyline
        points={points.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')}
        fill="none"
        stroke="#1B3A6B"
        strokeWidth={1.5}
        strokeLinejoin="round"
      />
    </svg>
  );
}

'use client';

const PALETTE = ['#1B3A6B', '#2F7D6D', '#B7873A', '#6B7A90', '#8E6FA8', '#C2594B', '#4F8FBF'];

export interface DonutSlice {
  label: string;
  value: bigint;
}

/** Donut and legend in raw SVG. Shares are computed here, from the values given. */
export function Donut({
  slices,
  format,
  empty = 'Nothing to break down yet',
}: {
  slices: readonly DonutSlice[];
  format: (v: bigint) => string;
  empty?: string;
}) {
  const positive = slices.filter((s) => s.value > 0n);
  const total = positive.reduce((a, s) => a + s.value, 0n);
  if (positive.length === 0 || total === 0n) return <p className="py-8 text-center text-sm text-gray-400">{empty}</p>;

  const size = 160;
  const r = 62;
  const inner = 40;
  const c = size / 2;
  const shares = positive.map((s) => Number((s.value * 1_000_000n) / total) / 1_000_000);
  const START = -Math.PI / 2;

  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg width={size} height={size} role="img" aria-label="Breakdown">
        {positive.length === 1 ? (
          <circle cx={c} cy={c} r={(r + inner) / 2} fill="none" stroke={PALETTE[0]} strokeWidth={r - inner} />
        ) : (
          positive.map((s, i) => {
            const a0 = START + shares.slice(0, i).reduce((x, v) => x + v, 0) * Math.PI * 2;
            const sweep = shares[i] * Math.PI * 2;
            const a1 = a0 + sweep;
            const large = sweep > Math.PI ? 1 : 0;
            const d = [
              `M ${c + r * Math.cos(a0)} ${c + r * Math.sin(a0)}`,
              `A ${r} ${r} 0 ${large} 1 ${c + r * Math.cos(a1)} ${c + r * Math.sin(a1)}`,
              `L ${c + inner * Math.cos(a1)} ${c + inner * Math.sin(a1)}`,
              `A ${inner} ${inner} 0 ${large} 0 ${c + inner * Math.cos(a0)} ${c + inner * Math.sin(a0)}`,
              'Z',
            ].join(' ');
            return (
              <path key={s.label} d={d} fill={PALETTE[i % PALETTE.length]}>
                <title>{`${s.label}: ${(shares[i] * 100).toFixed(1)}%`}</title>
              </path>
            );
          })
        )}
      </svg>
      <ul className="min-w-[200px] flex-1 space-y-2">
        {positive.map((s, i) => (
          <li key={s.label} className="flex items-center justify-between gap-3 text-xs">
            <span className="flex min-w-0 items-center gap-2">
              <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: PALETTE[i % PALETTE.length] }} />
              <span className="truncate text-gray-700">{s.label}</span>
            </span>
            <span className="shrink-0 text-right">
              <span className="font-semibold text-gray-900">{(shares[i] * 100).toFixed(1)}%</span>
              <span className="ml-2 text-gray-400">{format(s.value)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

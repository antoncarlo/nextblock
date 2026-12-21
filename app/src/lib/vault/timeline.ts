/**
 * The geometry of the Cover timeline: one bar per portfolio, as long as its cover, on an
 * axis that runs from the first start to the last end. Pure, smoke-tested in
 * app/scripts/cover-timeline-smoke.ts.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export interface CoverRow {
  id: string;
  name: string;
  /** premium received for the portfolio, USDC 6 decimals */
  premium: bigint;
  /** unix seconds */
  inception: number;
  expiry: number;
}

export interface CoverBar extends CoverRow {
  /** shares of the axis, 0 to 1 */
  left: number;
  width: number;
  /** share of the bar already gone, 0 to 1 */
  gone: number;
}

export interface CoverTimeline {
  start: number;
  end: number;
  bars: CoverBar[];
  /** where today falls on the axis; null when it is outside */
  today: number | null;
  ticks: { at: number; label: string }[];
}

const clamp = (x: number) => Math.max(0, Math.min(1, x));

/** Null when no row has a cover period to draw. */
export function coverTimeline(rows: readonly CoverRow[], now: number): CoverTimeline | null {
  const drawn = rows.filter((r) => r.expiry > r.inception);
  if (drawn.length === 0) return null;
  const start = Math.min(...drawn.map((r) => r.inception));
  const end = Math.max(...drawn.map((r) => r.expiry));
  const span = end - start;
  const bars = drawn
    .map((r) => ({
      ...r,
      left: (r.inception - start) / span,
      width: (r.expiry - r.inception) / span,
      gone: clamp((now - r.inception) / (r.expiry - r.inception)),
    }))
    .sort((a, b) => (a.expiry === b.expiry ? a.inception - b.inception : b.expiry - a.expiry));
  const today = now >= start && now <= end ? (now - start) / span : null;

  // Month marks, at most four between the ends, then the end itself with its year.
  const first = new Date(start * 1000);
  const months: number[] = [];
  for (let y = first.getUTCFullYear(), m = first.getUTCMonth() + 1; ; m++) {
    const t = Date.UTC(y, m, 1) / 1000;
    if (t >= end) break;
    months.push(t);
    if (months.length > 600) break;
  }
  const step = Math.max(1, Math.ceil(months.length / 4));
  const ticks = months
    .filter((_, i) => (i + 1) % step === 0)
    .map((t) => {
      const d = new Date(t * 1000);
      return { at: (t - start) / span, label: d.getUTCMonth() === 0 ? `Jan ${d.getUTCFullYear()}` : MONTHS[d.getUTCMonth()] };
    })
    // A mark that would sit on the end label, or on today's, is left out.
    .filter((tick) => tick.at < 0.9 && (today === null || Math.abs(tick.at - today) > 0.07));
  const last = new Date(end * 1000);
  ticks.push({ at: 1, label: `${MONTHS[last.getUTCMonth()]} ${last.getUTCFullYear()}` });
  return { start, end, bars, today, ticks };
}

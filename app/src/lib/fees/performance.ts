/**
 * The performance fee of a vault, in the words shown to investors. A vault created before
 * the fee existed has no such figure on-chain: it charges none, and is said to.
 * Pure, run by app/scripts/fee-destinations-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */

export interface PerformanceFee {
  /** Share of the gain above the hurdle, in bps; null when the vault has no performance fee function. */
  feeBps: bigint | null;
  /** Yearly hurdle, in bps. */
  hurdleBps: bigint | null;
}

const pct = (bps: bigint) => {
  const v = Number(bps) / 100;
  return `${Number.isInteger(v) ? v.toFixed(0) : v.toFixed(2)}%`;
};

/** Short form for a header: "15% over 6%", or "None". */
export function performanceFeeShort(f: PerformanceFee): string {
  if (f.feeBps === null || f.feeBps === 0n) return 'None';
  return f.hurdleBps && f.hurdleBps > 0n ? `${pct(f.feeBps)} over ${pct(f.hurdleBps)}` : pct(f.feeBps);
}

/** One sentence saying what is charged and when. */
export function performanceFeeNote(f: PerformanceFee): string {
  if (f.feeBps === null) return 'This vault was created before the performance fee existed: it charges none.';
  if (f.feeBps === 0n) return 'This vault charges no performance fee.';
  const hurdle = f.hurdleBps && f.hurdleBps > 0n ? `above a ${pct(f.hurdleBps)} yearly return` : 'on any gain';
  return `${pct(f.feeBps)} of the gain of a share ${hurdle}, and only above its highest price after the last fee: a loss is recovered before a fee is due again. It is already in the share price shown.`;
}

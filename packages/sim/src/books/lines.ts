/**
 * What a book costs by line of business, and how much capital a vault should take for
 * the books it carries. Pure, no network.
 *
 * Rates are annual premium over the limit, for cover that is fully collateralised (the
 * vault holds the whole limit). Each line has its own band: short-tail catastrophe and
 * parametric covers are dear, long-tail and surety covers cheap. A book of D days pays
 * the annual rate times D / 365.
 *
 * TESTNET ASSUMPTIONS, NOT QUOTES. Replace with the company's figures when they come.
 *
 * Author: Anton Carlo Santoro
 */

/** Annual rate on line, low and high, by line of business. */
export const LINE_RATES: Record<string, readonly [number, number]> = {
  'Property cat': [0.1, 0.2],
  Cyber: [0.09, 0.16],
  Agriculture: [0.08, 0.14],
  'Flight delay': [0.1, 0.16],
  Marine: [0.06, 0.12],
  Aviation: [0.05, 0.1],
  Casualty: [0.05, 0.09],
  Surety: [0.04, 0.07],
};

/** Annual rate for `line`, `u` in [0, 1) picking a point of its band. */
export function annualRate(line: string, u: number): number {
  const band = LINE_RATES[line];
  if (!band) throw new Error(`no rate for line ${line}`);
  const x = Math.min(Math.max(u, 0), 1);
  return band[0] + (band[1] - band[0]) * x;
}

/** Premium for a book of `coverage` over `days`, in the same unit as coverage. */
export function bookPremium(line: string, u: number, coverage: number, days: number): number {
  return coverage * annualRate(line, u) * (days / 365);
}

/**
 * Share of a vault's capital that should be on cover: the rest is the liquidity buffer
 * (redemptions, claims in flight).
 */
export const UTILISATION_TARGET_BPS = 8_000n;

/**
 * Capital a vault can still take: what its live books need (their cover over the target
 * utilisation) less what it already holds. Money beyond that earns no premium and only
 * thins the return of everyone in the vault.
 */
export function capitalHeadroom(assets: bigint, liveCoverage: bigint, targetBps = UTILISATION_TARGET_BPS): bigint {
  if (targetBps <= 0n) return 0n;
  const wanted = (liveCoverage * 10_000n) / targetBps;
  return wanted > assets ? wanted - assets : 0n;
}

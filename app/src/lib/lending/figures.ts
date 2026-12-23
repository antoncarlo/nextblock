/**
 * The figures of a lending market that are not read as they are: what lenders earn, and
 * what a lender's shares are worth. Pure, so they run in app/scripts/lending-flow-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */
export const YEAR_SECONDS = 365 * 24 * 60 * 60;
const WAD = 1e18;
/** The market's virtual supply shares and assets. */
const VIRTUAL_SHARES = 1_000_000n;
const VIRTUAL_ASSETS = 1n;

/** An open government bond: it earns the difference in a straight line between the two dates. */
export interface OpenBond {
  cost: bigint;
  face: bigint;
  boughtAt: bigint;
  maturity: bigint;
}

/** USDC the open bonds earn in a second, in raw units. A bond past its maturity earns nothing. */
export function bondIncomePerSecond(bonds: readonly OpenBond[], now: number): number {
  return bonds.reduce((sum, b) => {
    const term = Number(b.maturity - b.boughtAt);
    return term > 0 && now < Number(b.maturity) && b.face > b.cost ? sum + Number(b.face - b.cost) / term : sum;
  }, 0);
}

/**
 * What a lender earns in a year at the rates of this moment, as a share of one: the interest
 * borrowers pay and the income of the bonds, less the fee of the platform, spread over all
 * that is supplied. It changes with every loan.
 */
export function lendApy(m: {
  supplied: bigint;
  borrowed: bigint;
  baseRatePerSecondWad: bigint;
  slopePerSecondWad: bigint;
  protocolFeeBps: bigint;
  bondIncome: number;
}): number {
  if (m.supplied <= 0n) return 0;
  const used = Number(m.borrowed) / Number(m.supplied);
  const rate = (Number(m.baseRatePerSecondWad) + Number(m.slopePerSecondWad) * used) / WAD;
  const perSecond = (used * rate + m.bondIncome / Number(m.supplied)) * (1 - Number(m.protocolFeeBps) / 10_000);
  return Math.expm1(perSecond * YEAR_SECONDS);
}

/** USDC a lender's supply shares are worth, rounded down as the market does. */
export function suppliedAssets(shares: bigint, totalAssets: bigint, totalShares: bigint): bigint {
  return shares === 0n ? 0n : (shares * (totalAssets + VIRTUAL_ASSETS)) / (totalShares + VIRTUAL_SHARES);
}

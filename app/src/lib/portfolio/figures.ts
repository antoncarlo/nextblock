/**
 * Figures of the investor Portfolio, computed from chain reads and indexed flows.
 * Pure (no network, no React), so it runs under `node --experimental-strip-types`
 * (app/scripts/portfolio-figures-smoke.ts). Amounts are USDC with 6 decimals.
 *
 * Author: Anton Carlo Santoro
 */

const USDC_UNIT = 1_000_000n;
const DAY = 86_400;
const YEAR = 365 * DAY;

/** A movement of USDC between the investor and the protocol. Deposits go in, the rest come back. */
export interface Flow {
  kind: 'deposit' | 'withdraw' | 'queuePaid' | 'pastPremium';
  assets: bigint;
  timestamp: number;
}

const isIn = (f: Flow) => f.kind === 'deposit';

/**
 * Gain since the first deposit: what the position is worth now, plus what came back
 * (withdrawals, queue payments, past premium), less what was deposited. Null with no deposit.
 */
export function gainSinceFirstDeposit(
  flows: readonly Flow[],
  currentValue: bigint,
): { gain: bigint; deposited: bigint; returned: bigint } | null {
  const deposited = flows.filter(isIn).reduce((s, f) => s + f.assets, 0n);
  if (deposited === 0n) return null;
  const returned = flows.filter((f) => !isIn(f)).reduce((s, f) => s + f.assets, 0n);
  return { gain: currentValue + returned - deposited, deposited, returned };
}

/**
 * Modified Dietz return from the first deposit to `now`, annualised. Null before 30 days of
 * history, when the time-weighted capital is not positive, or with no deposit: a figure
 * annualised over a few days says more about the formula than about the investment.
 */
export function annualisedReturn(flows: readonly Flow[], currentValue: bigint, now: number): number | null {
  const deposits = flows.filter(isIn);
  if (deposits.length === 0) return null;
  const start = Math.min(...deposits.map((f) => f.timestamp));
  const period = now - start;
  if (period < 30 * DAY) return null;
  let net = 0;
  let weighted = 0;
  for (const f of flows) {
    const amount = Number(f.assets) / 1e6;
    const signed = isIn(f) ? amount : -amount;
    net += signed;
    weighted += signed * ((now - f.timestamp) / period);
  }
  if (weighted <= 0) return null;
  const r = (Number(currentValue) / 1e6 - net) / weighted;
  if (r <= -1) return -1;
  return Math.pow(1 + r, YEAR / period) - 1;
}

export type HealthFactor = { kind: 'noPrice' } | { kind: 'noDebt' } | { kind: 'value'; hf: number };

/**
 * Health of a loan: collateral value at the liquidation LTV, over the debt. Above 1 the loan is
 * safe. Without a published price there is nothing to say; without debt there is no ratio.
 */
export function healthFactor(collateralValueUsdc: bigint | null, borrowed: bigint, liqLtvBps: bigint): HealthFactor {
  if (collateralValueUsdc === null) return { kind: 'noPrice' };
  if (borrowed === 0n) return { kind: 'noDebt' };
  const limit = (collateralValueUsdc * liqLtvBps) / 10_000n;
  return { kind: 'value', hf: Number(limit) / Number(borrowed) };
}

/**
 * Share of the shares requested in an epoch that the free buffer would pay if it were settled
 * now, between 0 and 1. An estimate: the buffer and the requests change until settlement.
 */
export function estimatedFill(
  freeAssets: bigint,
  requestedShares: bigint,
  assetsPerShare: bigint,
  shareUnit: bigint,
): number | null {
  if (requestedShares === 0n) return null;
  const requestedAssets = (requestedShares * assetsPerShare) / shareUnit;
  if (requestedAssets === 0n) return 1;
  if (freeAssets >= requestedAssets) return 1;
  return Number(freeAssets) / Number(requestedAssets);
}

export type RequestStatus = 'Queued' | 'Claimable' | 'Partial' | 'Claimed';

/** Where a redemption request stands, from the epoch's settlement and the LP's claim. */
export function requestStatus(r: {
  settled: boolean;
  claimed: boolean;
  sharesRequested: bigint;
  sharesReturned: bigint;
}): RequestStatus {
  if (!r.settled) return 'Queued';
  if (!r.claimed) return 'Claimable';
  return r.sharesReturned > 0n ? 'Partial' : 'Claimed';
}

/** KYC expiry against now: none set, expired, within 30 days, or fine. */
export function kycNotice(expiry: number, now: number): 'expired' | 'soon' | 'ok' | 'none' {
  if (expiry === 0) return 'none';
  if (expiry < now) return 'expired';
  if (expiry - now <= 30 * DAY) return 'soon';
  return 'ok';
}

/**
 * Price of one share over time, in USDC: assets over shares at each deposit or withdrawal,
 * then today's price. Flat between events, which is said where it is shown. Events with no
 * shares give no price and are skipped.
 */
export function sharePriceSeries(
  events: readonly { timestamp: number; assets: bigint; shares: bigint }[],
  now: number,
  currentPrice: bigint,
  shareUnit: bigint,
): { t: number; price: number }[] {
  const points = events
    .filter((e) => e.shares > 0n)
    .map((e) => ({ t: e.timestamp, price: Number((e.assets * shareUnit * 1_000_000n) / e.shares / USDC_UNIT) / 1e6 }))
    .sort((a, b) => a.t - b.t);
  points.push({ t: now, price: Number(currentPrice) / 1e6 });
  return points;
}

export type LookThroughDimension = 'lineOfBusiness' | 'jurisdiction' | 'cedant' | 'vault';

export interface Holding {
  vault: string;
  shares: bigint;
  totalSupply: bigint;
  lines: readonly { line: bigint; lineOfBusiness: string; jurisdiction: string; cedant: string }[];
}

/**
 * What the investor is exposed to through the vaults it holds: each line of each vault, times
 * the investor's share of that vault's supply, grouped by one dimension, largest first.
 */
export function lookThrough(holdings: readonly Holding[], dim: LookThroughDimension): { label: string; value: bigint }[] {
  const totals = new Map<string, bigint>();
  for (const h of holdings) {
    if (h.shares === 0n || h.totalSupply === 0n) continue;
    for (const l of h.lines) {
      const part = (l.line * h.shares) / h.totalSupply;
      if (part === 0n) continue;
      const label = dim === 'vault' ? h.vault : l[dim] || 'Unspecified';
      totals.set(label, (totals.get(label) ?? 0n) + part);
    }
  }
  return [...totals.entries()]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0));
}

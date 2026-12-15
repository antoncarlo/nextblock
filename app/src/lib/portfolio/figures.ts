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

export type HealthFactor = { kind: 'unknown' } | { kind: 'noPrice' } | { kind: 'noDebt' } | { kind: 'value'; hf: number };

/**
 * Health of a loan: collateral value at the liquidation LTV, over the debt. Above 1 the loan is
 * safe. Without a published price there is nothing to say; without debt there is no ratio.
 * `undefined` collateral value (still loading) or a liquidation LTV of 0 (not read) say nothing.
 */
export function healthFactor(collateralValueUsdc: bigint | null | undefined, borrowed: bigint, liqLtvBps: bigint): HealthFactor {
  if (collateralValueUsdc === undefined || liqLtvBps === 0n) return { kind: 'unknown' };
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

/** What one strategy holds in one vault, as the strategy contract counts it. */
export interface StrategyVaultPosition {
  vaultName: string;
  /** nbRV in the strategy's wallet */
  balance: bigint;
  /** a Reduce is lodged in the vault's queue */
  requestOpen: boolean;
  /** the epoch of that Reduce has settled */
  settled: boolean;
  /** nbRV lodged, while the epoch is open */
  requested: bigint;
  /** nbRV that come back unpaid, once the epoch has settled */
  returned: bigint;
  vaultSupply: bigint;
  lines: Holding['lines'];
}

/**
 * nbRV the strategy is still exposed through: its balance, plus shares lodged in an open
 * epoch (at risk until settled), plus shares a settled epoch returns. The USDC a settled
 * epoch pays is cash, not exposure. Same count as StrategyVault.positionValue.
 */
export function strategyExposureShares(p: Pick<StrategyVaultPosition, 'balance' | 'requestOpen' | 'settled' | 'requested' | 'returned'>): bigint {
  if (!p.requestOpen) return p.balance;
  return p.balance + (p.settled ? p.returned : p.requested);
}

/**
 * The investor's exposure through one strategy, as holdings the look-through reads: for each
 * vault the strategy holds, the investor's share of the strategy (nbST held over nbST supply)
 * times the nbRV the strategy is exposed through.
 */
export function throughStrategy(
  userShares: bigint,
  strategySupply: bigint,
  strategyName: string,
  positions: readonly StrategyVaultPosition[],
): Holding[] {
  if (userShares === 0n || strategySupply === 0n) return [];
  return positions
    .map((p) => ({
      vault: `${p.vaultName} (via ${strategyName})`,
      shares: (userShares * strategyExposureShares(p)) / strategySupply,
      totalSupply: p.vaultSupply,
      lines: p.lines,
    }))
    .filter((h) => h.shares > 0n && h.totalSupply > 0n);
}

/** History from the indexer is used for gain and return only when it is there and current. */
export function historyUsable(state: 'idle' | 'loading' | 'ready' | 'unavailable', stale: boolean): boolean {
  return state === 'ready' && !stale;
}

/**
 * Everything the investor owns: shares held, what sits in the queue, and shares posted as
 * collateral in the lending market. Collateral without a published price cannot be valued:
 * the total is then marked incomplete rather than silently lower.
 */
export function portfolioTotal(input: {
  held: readonly bigint[];
  inQueue: bigint;
  collateralShares: bigint;
  collateralValue: bigint | null;
}): { total: bigint; complete: boolean } {
  const base = input.held.reduce((s, v) => s + v, 0n) + input.inQueue;
  if (input.collateralShares === 0n) return { total: base, complete: true };
  if (input.collateralValue === null) return { total: base, complete: false };
  return { total: base + input.collateralValue, complete: true };
}

/** What the requests table says when it has no row. */
export function requestsEmptyMessage(state: 'idle' | 'loading' | 'ready' | 'unavailable'): string {
  return state === 'unavailable'
    ? 'The indexer is not answering, so earlier requests cannot be listed. A request in the current epoch is still shown from the chain.'
    : 'No redemption request yet. Requests above the free buffer appear here from the moment they are signed.';
}

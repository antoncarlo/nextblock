/**
 * Every exit queue at once: the wallet's request in each RedemptionQueue (one per vault and one
 * per strategy, resolved through ComplianceRegistry.exitQueue), and the strategies' own exits
 * from the vaults they hold. Pure, run by app/scripts/exit-queues-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */

export type ExitProductKind = 'vault' | 'strategy';

/** What the chain says about one wallet in one queue. */
export interface QueueReads {
  currentEpochId: bigint;
  /** the earlier epoch read for this wallet, from lastEpochToRead; null when there is none */
  lastEpoch: bigint | null;
  requestedNow: bigint;
  requestedLast: bigint;
  lastSettled: boolean;
  lastClaimed: boolean;
  /** previewClaim of the last epoch: assets paid and shares returned */
  previewAssets: bigint;
  previewShares: bigint;
}

export type ExitState = 'none' | 'queued' | 'claimable';

export interface ExitPosition {
  state: ExitState;
  epochId: bigint | null;
  shares: bigint;
  /** USDC the claim pays, known once the epoch is settled */
  claimableAssets: bigint;
  /** shares that come back unpaid at the claim */
  returnedShares: bigint;
}

/**
 * Which earlier epoch to read for a wallet. A queue that keeps one open request per LP names
 * it (lastRequestEpoch); an earlier queue does not answer, and the epoch just before the
 * current one is read instead, as the single-queue view does.
 */
export function lastEpochToRead(currentEpochId: bigint, lastRequestEpoch: bigint | null): bigint | null {
  if (lastRequestEpoch !== null) return lastRequestEpoch < currentEpochId ? lastRequestEpoch : null;
  return currentEpochId > 0n ? currentEpochId - 1n : null;
}

/**
 * The open request of the wallet in a queue. A request in the current epoch is queued. An
 * earlier one is queued until its epoch settles, claimable until collected, and gone after.
 */
export function exitPosition(r: QueueReads): ExitPosition {
  if (r.requestedNow > 0n) {
    return { state: 'queued', epochId: r.currentEpochId, shares: r.requestedNow, claimableAssets: 0n, returnedShares: 0n };
  }
  const last = r.lastEpoch;
  if (last === null || last >= r.currentEpochId || r.requestedLast === 0n) {
    return { state: 'none', epochId: null, shares: 0n, claimableAssets: 0n, returnedShares: 0n };
  }
  if (!r.lastSettled) {
    return { state: 'queued', epochId: last, shares: r.requestedLast, claimableAssets: 0n, returnedShares: 0n };
  }
  if (r.lastClaimed) return { state: 'none', epochId: null, shares: 0n, claimableAssets: 0n, returnedShares: 0n };
  return { state: 'claimable', epochId: last, shares: r.requestedLast, claimableAssets: r.previewAssets, returnedShares: r.previewShares };
}

/** Where a queued request stands in its epoch, and what the free buffer would pay it now. */
export interface QueueStanding {
  /** the request's part of everything asked in its epoch, in bps */
  epochShareBps: number | null;
  /** USDC the request would receive if the epoch settled now; an estimate */
  payableNow: bigint | null;
}

/**
 * Settlement is pro-rata: every request of an epoch gets the same fraction, free buffer over
 * value asked. So the request's place in the epoch is its share of the total, and what it
 * would be paid now is its value times that fraction.
 */
export function queueStanding(
  shares: bigint,
  epochTotalShares: bigint,
  freeAssets: bigint | null,
  value: bigint | null,
): QueueStanding {
  const epochShareBps = epochTotalShares > 0n && shares > 0n ? Number((shares * 10_000n) / epochTotalShares) : null;
  if (freeAssets === null || value === null || epochTotalShares === 0n || shares === 0n) return { epochShareBps, payableNow: null };
  // value of everything asked in the epoch, at the same price as this request
  const askedValue = (value * epochTotalShares) / shares;
  if (askedValue === 0n || freeAssets >= askedValue) return { epochShareBps, payableNow: value };
  return { epochShareBps, payableNow: (value * freeAssets) / askedValue };
}

/** One row of the strategies' exits: a Reduce still open in a vault's queue. */
export interface StrategyExitRow {
  strategy: string;
  strategyName: string;
  vault: string;
  epochId: bigint;
  shares: bigint;
}

/** Latest Reduce orders (requests and claims), for the history under the open ones. */
export interface StrategyExitEvent {
  id: string;
  strategy: string;
  strategyName: string;
  vault: string;
  kind: 'REDUCE_REQUEST' | 'REDUCE_CLAIM';
  epochId: bigint | null;
  shares: bigint | null;
  assets: bigint | null;
  timestamp: number;
  txHash: string;
}

export const STRATEGY_EXITS_QUERY = `query StrategyExits {
  _meta { block { number timestamp } hasIndexingErrors }
  strategyPositions(first: 500, where: { requestOpen: true }) {
    strategy { id name } vault openEpochId openShares
  }
  strategyOrders(first: 100, orderBy: timestamp, orderDirection: desc, where: { kind_in: ["REDUCE_REQUEST", "REDUCE_CLAIM"] }) {
    id strategy { id name } vault kind epochId shares assets timestamp txHash
  }
}`;

type Raw = Record<string, unknown>;
const uint = (v: unknown): bigint | null => (typeof v === 'string' && /^\d+$/.test(v) ? BigInt(v) : null);
const rows = (v: unknown): Raw[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Raw[]) : []);
const strat = (r: Raw): { id: string; name: string } | null => {
  const s = r.strategy as Raw | undefined;
  return s && typeof s.id === 'string' ? { id: s.id, name: typeof s.name === 'string' ? s.name : '' } : null;
};

/** Open Reduce requests; a row without a readable epoch or share count is dropped. */
export function parseOpenStrategyExits(raw: unknown): StrategyExitRow[] {
  const out: StrategyExitRow[] = [];
  for (const r of rows(raw)) {
    const s = strat(r);
    const epochId = uint(r.openEpochId);
    const shares = uint(r.openShares);
    if (!s || typeof r.vault !== 'string' || epochId === null || shares === null || shares === 0n) continue;
    out.push({ strategy: s.id, strategyName: s.name, vault: r.vault, epochId, shares });
  }
  return out;
}

export function parseStrategyExitEvents(raw: unknown): StrategyExitEvent[] {
  const out: StrategyExitEvent[] = [];
  for (const r of rows(raw)) {
    const s = strat(r);
    const ts = uint(r.timestamp);
    if (!s || typeof r.vault !== 'string' || ts === null || typeof r.txHash !== 'string' || typeof r.id !== 'string') continue;
    if (r.kind !== 'REDUCE_REQUEST' && r.kind !== 'REDUCE_CLAIM') continue;
    out.push({
      id: r.id,
      strategy: s.id,
      strategyName: s.name,
      vault: r.vault,
      kind: r.kind,
      epochId: uint(r.epochId),
      shares: uint(r.shares),
      assets: uint(r.assets),
      timestamp: Number(ts),
      txHash: r.txHash,
    });
  }
  return out.sort((a, b) => b.timestamp - a.timestamp);
}

/** Shares of a vault's current epoch asked by strategies, next to those asked by LPs. */
export function strategyShareOfEpoch(open: readonly StrategyExitRow[], vault: string, epochId: bigint): bigint {
  const v = vault.toLowerCase();
  return open.filter((r) => r.vault.toLowerCase() === v && r.epochId === epochId).reduce((s, r) => s + r.shares, 0n);
}

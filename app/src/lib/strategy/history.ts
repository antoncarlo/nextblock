/**
 * What one nbST has been worth over time, and the track record that follows from it. The
 * points are contract reads the indexer stores every hour (StrategyNavPoint) and at the end
 * of each UTC day (StrategyNavDay). Pure (no network, no React); run by
 * app/scripts/strategy-history-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */

/** v: USDC per whole nbST. */
export interface NavPoint {
  t: number;
  v: number;
}

interface RawValue {
  timestamp: string;
  totalAssets: string;
  totalSupply: string;
}

export interface RawStrategyHistory {
  id: string;
  /** when the strategy opened to subscriptions; null for a draft */
  publishedAt: string | null;
  navDays: RawValue[];
  navPoints: RawValue[];
  /** the first subscription ever, the price the strategy opened at */
  flows: { timestamp: string; assets: string; shares: string }[];
}

/** Enough for 2.7 years of days; hours cover the last week. */
export const STRATEGY_HISTORY_QUERY = `query StrategyHistory($ids: [ID!]!) {
  strategies(first: 100, where: { id_in: $ids }) {
    id
    publishedAt
    navDays(first: 1000, orderBy: timestamp, orderDirection: desc) { timestamp totalAssets totalSupply }
    navPoints(first: 168, orderBy: timestamp, orderDirection: desc) { timestamp totalAssets totalSupply }
    flows(first: 1, orderBy: timestamp, orderDirection: asc, where: { kind: "DEPOSIT" }) { timestamp assets shares }
  }
  _meta { block { number timestamp } hasIndexingErrors }
}`;

/** USDC (6 decimals) over nbST (18 decimals), keeping 12 decimals. Null when nothing is issued. */
export function pricePerShare(assets: bigint, shares: bigint): number | null {
  if (shares <= 0n) return null;
  return Number((assets * 10n ** 24n) / shares) / 1e12;
}

/**
 * The price series: the first subscription, every indexed point, then today's value read from
 * the chain. One point per instant, oldest first. Nothing is interpolated.
 */
export function navSeries(raw: RawStrategyHistory | undefined, live: { t: number; nav: bigint; supply: bigint } | null): NavPoint[] {
  const at = new Map<number, number>();
  const add = (t: number, assets: bigint, shares: bigint) => {
    const v = pricePerShare(assets, shares);
    if (v !== null) at.set(t, v);
  };
  for (const f of raw?.flows ?? []) add(Number(f.timestamp), BigInt(f.assets), BigInt(f.shares));
  for (const p of [...(raw?.navDays ?? []), ...(raw?.navPoints ?? [])]) add(Number(p.timestamp), BigInt(p.totalAssets), BigInt(p.totalSupply));
  const points = [...at.entries()].map(([t, v]) => ({ t, v })).sort((a, b) => a.t - b.t);
  if (live) {
    const v = pricePerShare(live.nav, live.supply);
    const last = points[points.length - 1];
    if (v !== null && (!last || live.t > last.t)) points.push({ t: live.t, v });
  }
  return points;
}

/** Below this many days a yearly rate would be an extrapolation, so none is given. */
export const MIN_DAYS_FOR_APY = 30;

export interface TrackRecord {
  /** last value over first, minus one */
  sinceStart: number;
  days: number;
  /** compounded yearly rate of sinceStart; null before MIN_DAYS_FOR_APY */
  apy: number | null;
  /** largest fall from an earlier peak, 0 or negative */
  maxDrawdown: number;
  from: number;
}

/** Null with fewer than two points. */
export function trackRecord(points: readonly NavPoint[]): TrackRecord | null {
  if (points.length < 2 || !(points[0].v > 0)) return null;
  const first = points[0];
  const last = points[points.length - 1];
  const sinceStart = last.v / first.v - 1;
  const days = (last.t - first.t) / 86_400;
  let peak = first.v;
  let maxDrawdown = 0;
  for (const p of points) {
    if (p.v > peak) peak = p.v;
    maxDrawdown = Math.min(maxDrawdown, p.v / peak - 1);
  }
  const apy = days >= MIN_DAYS_FOR_APY ? Math.pow(1 + sinceStart, 365 / days) - 1 : null;
  return { sinceStart, days, apy, maxDrawdown, from: first.t };
}

/** "+3.08%"; a movement too small for two decimals is not shown as zero. */
export function signedPct(r: number): string {
  const p = r * 100;
  if (p !== 0 && Math.abs(p) < 0.005) return p > 0 ? '<+0.01%' : '>-0.01%';
  return `${p > 0 ? '+' : ''}${p.toFixed(2)}%`;
}

export const NEW_DAYS = 14;
export const REPRICED_DAYS = 7;
/** A change this large between two hourly reads is a jump, not accrual. */
export const REPRICED_MIN = 0.05;
/** Two reads further apart than this are not "an hour": the indexer missed some. */
const MAX_GAP_SECONDS = 2 * 3_600;

/** Published less than NEW_DAYS ago. */
export function isNew(raw: RawStrategyHistory | undefined, now: number): boolean {
  if (!raw?.publishedAt || now <= 0) return false;
  return now - Number(raw.publishedAt) < NEW_DAYS * 86_400;
}

export interface Repricing {
  /** when the new value was read */
  t: number;
  /** relative change between the two reads */
  change: number;
}

/**
 * The latest jump of at least REPRICED_MIN, up or down, between two consecutive hourly reads
 * in the last REPRICED_DAYS. The opening price is not an hourly read and is not compared.
 */
export function lastRepricing(raw: RawStrategyHistory | undefined, now: number): Repricing | null {
  if (!raw || now <= 0) return null;
  const since = now - REPRICED_DAYS * 86_400;
  const points = navSeries({ ...raw, flows: [], navDays: [] }, null);
  for (let i = points.length - 1; i > 0; i--) {
    const a = points[i - 1];
    const b = points[i];
    if (b.t < since) return null;
    if (b.t - a.t > MAX_GAP_SECONDS || !(a.v > 0)) continue;
    const change = b.v / a.v - 1;
    if (Math.abs(change) >= REPRICED_MIN) return { t: b.t, change };
  }
  return null;
}

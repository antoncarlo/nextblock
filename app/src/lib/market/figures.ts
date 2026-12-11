/**
 * Figures of the Market page (I-1): status of each vault, the hero totals, and the
 * filtering and grouping of the vault table. Pure, framework-free, smoke-tested in
 * app/scripts/market-figures-smoke.ts.
 *
 * A vault whose reads failed carries null figures: it stays in the table as "not read"
 * and is never summed into a total as if it held nothing.
 *
 * Author: Anton Carlo Santoro
 */

export type MarketStatus = 'live' | 'curation' | 'paused' | 'unknown';

export const STATUS_ORDER: readonly MarketStatus[] = ['live', 'curation', 'paused', 'unknown'];

export interface MarketRow {
  address: `0x${string}`;
  name: string;
  status: MarketStatus;
  /** totalAssets, USDC 6 decimals; null when not read. */
  tvl: bigint | null;
  /** depositCap; 0 means no cap; null when not read. */
  cap: bigint | null;
  /** Cash not reserved for lines, claims, unearned premium or fees; null when not read. */
  freeBuffer: bigint | null;
  /** The buffer floor set on the vault, in bps; null when not read. */
  bufferBps: bigint | null;
  /** Lines of business of the portfolios the vault holds a line on. */
  lines: string[];
  jurisdictions: string[];
  /** Portfolios with a line from this vault; null when not read. */
  portfolios: number | null;
  manager: `0x${string}`;
  dedicatedCedant: `0x${string}`;
}

/** Paused wins over everything; an unread flag makes the status unknown. */
export function vaultStatus(s: { paused: boolean | null; awaitingCuration: boolean | null }): MarketStatus {
  if (s.paused === true) return 'paused';
  if (s.paused === null || s.awaitingCuration === null) return 'unknown';
  return s.awaitingCuration ? 'curation' : 'live';
}

export interface MarketTotals {
  /** Sum over the vaults read; null when none was read. */
  tvl: bigint | null;
  read: number;
  total: number;
  /** Room left under the deposit caps of the capped vaults; null when no read vault is capped. */
  capacityOpen: bigint | null;
  /** Read vaults with no deposit cap. */
  uncapped: number;
  live: number;
}

export function marketTotals(rows: readonly MarketRow[]): MarketTotals {
  let tvl = 0n;
  let read = 0;
  let open = 0n;
  let capped = 0;
  let uncapped = 0;
  for (const r of rows) {
    if (r.tvl === null) continue;
    read += 1;
    tvl += r.tvl;
    if (r.cap === null) continue;
    if (r.cap === 0n) {
      uncapped += 1;
    } else {
      capped += 1;
      if (r.cap > r.tvl) open += r.cap - r.tvl;
    }
  }
  return {
    tvl: read > 0 ? tvl : null,
    read,
    total: rows.length,
    capacityOpen: capped > 0 ? open : null,
    uncapped,
    live: rows.filter((r) => r.status === 'live').length,
  };
}

/** Share of the deposit cap in use; null with no cap or no reading. */
export function capUsage(tvl: bigint | null, cap: bigint | null): number | null {
  if (tvl === null || cap === null || cap === 0n) return null;
  return Number(tvl) / Number(cap);
}

/** Free buffer as a share of the vault's assets; null for an empty or unread vault. */
export function freeBufferShare(free: bigint | null, tvl: bigint | null): number | null {
  if (free === null || tvl === null || tvl === 0n) return null;
  return Number(free) / Number(tvl);
}

const uniqueSorted = (xs: string[]) =>
  [...new Set(xs.map((x) => x.trim()).filter((x) => x.length > 0))].sort((a, b) => a.localeCompare(b));

export function filterOptions(rows: readonly MarketRow[]): { lines: string[]; jurisdictions: string[] } {
  return {
    lines: uniqueSorted(rows.flatMap((r) => r.lines)),
    jurisdictions: uniqueSorted(rows.flatMap((r) => r.jurisdictions)),
  };
}

export interface MarketFilter {
  line?: string;
  jurisdiction?: string;
  status?: MarketStatus;
}

export function filterMarket(rows: readonly MarketRow[], f: MarketFilter): MarketRow[] {
  return rows.filter(
    (r) =>
      (!f.line || r.lines.includes(f.line)) &&
      (!f.jurisdiction || r.jurisdictions.includes(f.jurisdiction)) &&
      (!f.status || r.status === f.status),
  );
}

export function groupByStatus(rows: readonly MarketRow[]): { status: MarketStatus; rows: MarketRow[] }[] {
  return STATUS_ORDER.map((status) => ({ status, rows: rows.filter((r) => r.status === status) })).filter(
    (g) => g.rows.length > 0,
  );
}

/** A count from a capped query says it may be more. */
export function whitelistedLabel(count: number, cap: number): string {
  return count >= cap ? `${cap}+` : String(count);
}

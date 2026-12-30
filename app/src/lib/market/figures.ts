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

import { unearnedLater, vaultYield } from '../vault/yield.ts';

export type MarketStatus = 'live' | 'curation' | 'paused' | 'unknown';

/** How a claim on a portfolio is decided: by a parametric trigger, or assessed and approved. */
export type MarketVerification = 'parametric' | 'assessed';

export const VERIFICATION_LABEL: Record<MarketVerification, string> = { parametric: 'Parametric', assessed: 'Assessed' };

/** Bands of the expected yield filter; `max` is exclusive, null means no upper bound. */
export const YIELD_BANDS = [
  { id: 'lt5', label: 'under 5%', min: 0, max: 0.05 },
  { id: '5to10', label: '5–10%', min: 0.05, max: 0.1 },
  { id: '10to20', label: '10–20%', min: 0.1, max: 0.2 },
  { id: 'gt20', label: 'over 20%', min: 0.2, max: null },
] as const;
export type YieldBand = (typeof YIELD_BANDS)[number]['id'];

export const STATUS_ORDER: readonly MarketStatus[] = ['live', 'curation', 'paused', 'unknown'];

export interface MarketRow {
  address: `0x${string}`;
  name: string;
  status: MarketStatus;
  /** totalAssets, USDC 6 decimals; null when not read. */
  tvl: bigint | null;
  /** entryAssets: what the deposit cap is measured against (totalAssets plus claim reserves). */
  entry: bigint | null;
  /** depositCap; 0 means no cap; null when not read. */
  cap: bigint | null;
  /** Cash not reserved for lines, claims, unearned premium or fees; null when not read. */
  freeBuffer: bigint | null;
  /** The buffer floor set on the vault, in bps; null when not read. */
  bufferBps: bigint | null;
  /** Lines of business of the portfolios the vault holds a line on; null when not read. */
  lines: string[] | null;
  jurisdictions: string[] | null;
  /** Portfolios with a line from this vault; null when not read. */
  portfolios: number | null;
  /** The syndicate; the zero address when none curates the vault; null when not read. */
  manager: `0x${string}` | null;
  dedicatedCedant: `0x${string}` | null;
  /**
   * Yearly yield the premium already received gives on the vault's capital if no claim is
   * paid: the vault page's expected figure, with each premium taken as paid at the start
   * of its cover. Null when a read it needs failed.
   */
  expectedYield: number | null;
  /** How claims are decided on the portfolios the vault holds a line on; null when not read. */
  verification: MarketVerification[] | null;
  /** Premium the vault has received for its investors, and the part already earned; null when a read failed. */
  premiumReceived: bigint | null;
  premiumEarned: bigint | null;
  /** When the last cover that paid a premium ends, unix seconds; null with none or when not read. */
  coverUntil: number | null;
}

/** What the chain answered for one vault; null where a read failed. */
export interface MarketReads {
  address: `0x${string}`;
  /** getVaultInfo tuple. */
  info: readonly unknown[] | null;
  /** getVaultAccounting tuple. */
  accounting: readonly bigint[] | null;
  entry: bigint | null;
  awaitingCuration: boolean | null;
  dedicatedCedant: `0x${string}` | null;
  paused: boolean | null;
  /** getAllocatedPortfolios: ids that have or had a line. */
  allocated: readonly bigint[] | null;
  /** portfolioAllocation per allocated id; null where the read failed. */
  lineAmounts: Map<bigint, bigint | null>;
  /** Descriptors of the portfolios loaded from the registry. */
  portfolios: Map<bigint, { lineOfBusiness: string; jurisdiction: string; inception?: number; expiry?: number }>;
  /** portfolioPremium per allocated id; null where the read failed. Absent: not read at all. */
  premiums?: Map<bigint, bigint | null>;
  /** parametricEligible per allocated id; null where the read failed. Absent: not read at all. */
  parametric?: Map<bigint, boolean | null>;
  /** Seconds; needed for the expected yield. */
  now?: number;
  /** When the figures were read, seconds: the premium earned since then is worked out. Absent: just now. */
  readAt?: number;
}

/**
 * One table row from the reads of one vault. A read that failed leaves its figure null,
 * so the table says "not read" instead of "no syndicate" or "no line".
 */
export function decodeMarketRow(r: MarketReads): MarketRow {
  let held: number | null = r.allocated ? 0 : null;
  let lines: string[] | null = r.allocated ? [] : null;
  let geo: string[] | null = r.allocated ? [] : null;
  for (const id of r.allocated ?? []) {
    const amount = r.lineAmounts.get(id);
    if (amount === null || amount === undefined) {
      held = null;
      lines = null;
      geo = null;
      break;
    }
    if (amount === 0n) continue;
    held = (held ?? 0) + 1;
    const p = r.portfolios.get(id);
    if (!p) {
      lines = null;
      geo = null;
    } else if (lines && geo) {
      lines.push(p.lineOfBusiness);
      geo.push(p.jurisdiction);
    }
  }
  const premium = premiumOf(r);
  return {
    expectedYield: premium ? premium.yield.expectedAnnualized : null,
    premiumReceived: premium ? premium.yield.premiumReceived : null,
    premiumEarned: premium ? premium.yield.premiumEarned : null,
    coverUntil: premium ? premium.coverUntil : null,
    verification: verificationOf(r),
    address: r.address,
    name: r.info ? String(r.info[0]) : '',
    status: vaultStatus({ paused: r.paused, awaitingCuration: r.awaitingCuration }),
    tvl: r.info ? (r.info[2] as bigint) : null,
    entry: r.entry,
    cap: r.accounting ? r.accounting[7] : null,
    freeBuffer: r.accounting ? r.accounting[5] : null,
    bufferBps: r.info ? (r.info[5] as bigint) : null,
    lines: lines ? [...new Set(lines)] : null,
    jurisdictions: geo ? [...new Set(geo)] : null,
    portfolios: held,
    manager: r.info ? (r.info[1] as `0x${string}`) : null,
    dedicatedCedant: r.dedicatedCedant,
  };
}

/** The premium figures of the vault page, from the market's own reads; null when one is missing. */
function premiumOf(r: MarketReads): { yield: ReturnType<typeof vaultYield>; coverUntil: number | null } | null {
  if (!r.allocated || !r.premiums || !r.info || !r.accounting || !r.now) return null;
  const lines = [];
  for (const id of r.allocated) {
    const line = r.lineAmounts.get(id);
    const premium = r.premiums.get(id);
    const p = r.portfolios.get(id);
    if (line === null || line === undefined || premium === null || premium === undefined) return null;
    if (premium === 0n) continue;
    if (!p || p.inception === undefined || p.expiry === undefined) return null;
    lines.push({ portfolioId: id, line, premiumReceived: premium, inception: p.inception, expiry: p.expiry, collections: null });
  }
  const coverUntil = lines.reduce<number | null>((max, l) => (max === null || l.expiry > max ? l.expiry : max), null);
  const unearned = r.readAt === undefined ? r.accounting[1]! : unearnedLater({ lines, unearned: r.accounting[1]!, readAt: r.readAt, now: r.now });
  return { yield: vaultYield({ lines, unearnedOnChain: unearned, capital: r.info[2] as bigint, now: r.now }), coverUntil };
}

/** Parametric, assessed or both, over the portfolios the vault holds a line on. */
function verificationOf(r: MarketReads): MarketVerification[] | null {
  if (!r.allocated || !r.parametric) return null;
  const kinds = new Set<MarketVerification>();
  for (const id of r.allocated) {
    const line = r.lineAmounts.get(id);
    if (line === null || line === undefined) return null;
    if (line === 0n) continue;
    const flag = r.parametric.get(id);
    if (flag === null || flag === undefined) return null;
    kinds.add(flag ? 'parametric' : 'assessed');
  }
  return [...kinds].sort();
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
  /** Room left under the deposit caps of the capped vaults that take deposits (not paused),
   *  measured as the contract does: cap minus entry assets. Null when no such vault is read. */
  capacityOpen: bigint | null;
  /** Read vaults with no deposit cap. */
  uncapped: number;
  /** Vaults whose TVL was read but whose cap or entry assets were not. */
  capUnread: number;
  live: number;
}

export function marketTotals(rows: readonly MarketRow[]): MarketTotals {
  let tvl = 0n;
  let read = 0;
  let open = 0n;
  let capped = 0;
  let uncapped = 0;
  let capUnread = 0;
  for (const r of rows) {
    if (r.tvl === null) continue;
    read += 1;
    tvl += r.tvl;
    if (r.cap === 0n) {
      uncapped += 1;
      continue;
    }
    if (r.cap === null || r.entry === null) {
      capUnread += 1;
      continue;
    }
    if (r.status === 'paused') continue;
    capped += 1;
    if (r.cap > r.entry) open += r.cap - r.entry;
  }
  return {
    tvl: read > 0 ? tvl : null,
    read,
    total: rows.length,
    capacityOpen: capped > 0 ? open : null,
    uncapped,
    capUnread,
    live: rows.filter((r) => r.status === 'live').length,
  };
}

/** Share of the deposit cap in use, against entry assets as the contract measures it; null with no cap or no reading. */
export function capUsage(entry: bigint | null, cap: bigint | null): number | null {
  if (entry === null || cap === null || cap === 0n) return null;
  return Number(entry) / Number(cap);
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
    lines: uniqueSorted(rows.flatMap((r) => r.lines ?? [])),
    jurisdictions: uniqueSorted(rows.flatMap((r) => r.jurisdictions ?? [])),
  };
}

export type MarketSort = 'yield' | 'tvl' | 'buffer' | 'name';

export interface MarketFilter {
  line?: string;
  jurisdiction?: string;
  status?: MarketStatus;
  verification?: MarketVerification;
  /** Band of the expected yield; a vault whose yield was not read matches no band. */
  yield?: YieldBand;
  /** Free text over the vault name, its address and its syndicate's address. */
  q?: string;
  sort?: MarketSort;
}

export function filterMarket(rows: readonly MarketRow[], f: MarketFilter): MarketRow[] {
  const q = f.q?.trim().toLowerCase() ?? '';
  const kept = rows.filter(
    (r) =>
      (!f.line || (r.lines ?? []).includes(f.line)) &&
      (!f.jurisdiction || (r.jurisdictions ?? []).includes(f.jurisdiction)) &&
      (!f.status || r.status === f.status) &&
      (!f.verification || (r.verification ?? []).includes(f.verification)) &&
      (!f.yield || inBand(r.expectedYield, f.yield)) &&
      (!q || r.name.toLowerCase().includes(q) || r.address.toLowerCase().includes(q) || (r.manager ?? '').toLowerCase().includes(q)),
  );
  return sortMarket(kept, f.sort ?? 'tvl');
}

function inBand(y: number | null, band: YieldBand): boolean {
  const b = YIELD_BANDS.find((x) => x.id === band);
  return y !== null && !!b && y >= b.min && (b.max === null || y < b.max);
}

/** Largest first for amounts, alphabetical for names; an unread figure goes last. */
export function sortMarket(rows: readonly MarketRow[], sort: MarketSort): MarketRow[] {
  const key = (r: MarketRow): bigint | number | null => (sort === 'yield' ? r.expectedYield : sort === 'tvl' ? r.tvl : r.freeBuffer);
  return [...rows].sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name);
    const x = key(a);
    const y = key(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return x === y ? 0 : x > y ? -1 : 1;
  });
}

/** How many strategies hold each vault, keyed by lowercase vault address. */
export function heldByCount(strategies: readonly { heldVaults: readonly string[] | null }[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const s of strategies) for (const v of s.heldVaults ?? []) m.set(v.toLowerCase(), (m.get(v.toLowerCase()) ?? 0) + 1);
  return m;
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

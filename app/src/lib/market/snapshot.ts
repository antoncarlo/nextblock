/**
 * The ready copy of the Market: what the server read from the chain, once, for every visitor.
 *
 * The figures of a vault change only when something happens in it, so the copy is read again
 * for a vault only after an event of that vault, and in full once an hour. A page never reads
 * the chain to show the Market. A reading that fails changes nothing: the last good entry of a
 * vault stays, with the time it was read.
 *
 * Pure (no network, no React); run by app/scripts/market-snapshot-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */
import { decodeMarketRow, type MarketRow } from './figures.ts';
import type { LeveragedVault } from './cards.ts';
import type { StrategyRow } from '../strategy/figures.ts';

type Addr = `0x${string}`;

/** The count of approved investors stops here; the label then reads "1000+". */
export const INVESTORS_CAP = 1_000;

/** One portfolio a vault has, or had, a line on. */
export interface SnapshotLine {
  id: bigint;
  /** null only where the contract itself refused to answer */
  amount: bigint | null;
  premium: bigint | null;
  parametric: boolean | null;
  underwrites: boolean | null;
  portfolio: { lineOfBusiness: string; jurisdiction: string; cedant: Addr; inception: number; expiry: number } | null;
}

/** The block a reading was made at, and its time in unix seconds. */
interface ReadAt {
  block: number;
  at: number;
}

export interface VaultEntry extends ReadAt {
  address: Addr;
  /** getVaultInfo and getVaultAccounting tuples */
  info: readonly unknown[] | null;
  accounting: readonly bigint[] | null;
  awaitingCuration: boolean | null;
  dedicatedCedant: Addr | null;
  allocated: readonly bigint[] | null;
  entry: bigint | null;
  paused: boolean | null;
  /** how long one window of the exit queue lasts, seconds; null without a queue */
  exitWindow: number | null;
  /** whether an independent NAV attestation answers for the vault */
  attested: boolean;
  lines: SnapshotLine[];
}

export interface StrategyEntry extends ReadAt {
  address: Addr;
  row: StrategyRow;
  /** the expected return of its published sheet, when the sheet matches the mandate's hash */
  sheetYield: number | null;
}

export interface LeverageEntry extends ReadAt {
  address: Addr;
  position: LeveragedVault;
}

/** What one reading of the chain gives. */
export interface MarketReading {
  /** in the order of the factory */
  vaults: VaultEntry[];
  strategies: StrategyEntry[];
  leverage: LeverageEntry | null;
}

export interface MarketSnapshot extends MarketReading {
  /** unix seconds up to which every figure is known to be current */
  checkedAt: number;
  /** portfolios on cover, whole registry; null without the indexer */
  onCover: number | null;
  /** approved investors; null without the indexer */
  investors: number | null;
}

// --- Over the wire ---

const BIG = /^bigint:(-?\d+)$/;

/** JSON with the big integers kept exact. */
export function encodeSnapshot(value: unknown): string {
  return JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? `bigint:${v}` : v));
}

export function decodeSnapshot<T>(text: string): T {
  return JSON.parse(text, (_, v) => {
    const m = typeof v === 'string' ? BIG.exec(v) : null;
    return m ? BigInt(m[1]!) : v;
  }) as T;
}

// --- Merging ---

const key = (a: string) => a.toLowerCase();

/**
 * The entries of both lists, the later reading of each address winning. The order of `base`
 * is kept and addresses new in `next` go last, so nothing moves and nothing is dropped.
 */
export function newest<T extends ReadAt & { address: Addr }>(base: readonly T[], next: readonly T[]): T[] {
  const later = new Map(next.map((e) => [key(e.address), e]));
  const seen = new Set<string>();
  const out = base.map((e) => {
    seen.add(key(e.address));
    const n = later.get(key(e.address));
    return n && n.block >= e.block ? n : e;
  });
  for (const e of next) if (!seen.has(key(e.address))) out.push(e);
  return out;
}

export function mergeReading(base: MarketReading, next: MarketReading): MarketReading {
  const leverage = !base.leverage ? next.leverage : next.leverage && next.leverage.block >= base.leverage.block ? next.leverage : base.leverage;
  return { vaults: newest(base.vaults, next.vaults), strategies: newest(base.strategies, next.strategies), leverage };
}

/** What the page keeps after an update: never less than it already had. */
export function mergeSnapshot(previous: MarketSnapshot | undefined, next: MarketSnapshot): MarketSnapshot {
  if (!previous) return next;
  return {
    ...mergeReading(previous, next),
    checkedAt: Math.max(previous.checkedAt, next.checkedAt),
    onCover: next.onCover ?? previous.onCover,
    investors: next.investors ?? previous.investors,
  };
}

// --- What changed ---

/** An event as the indexer records it. */
export interface MarketEvent {
  vault: string | null;
  portfolioId: string | null;
  blockNumber: string;
}

/** Everything the indexer has seen since the copy was read. */
export interface MarketChanges {
  vaults: readonly { id: string }[];
  strategies: readonly { id: string }[];
  events: readonly MarketEvent[];
}

export interface StaleEntry {
  address: string;
  kind: 'vault' | 'strategy' | 'leverage';
  /** the block the new reading must have reached */
  block: number;
}

/**
 * The entries to read again: those with an event later than their reading, a vault holding a
 * portfolio that had one, a strategy or a leveraged position over a vault that had one, and
 * the vaults and strategies the copy does not have yet. Latest events first.
 */
export function staleEntries(copy: MarketReading, changes: MarketChanges): StaleEntry[] {
  const last = new Map<string, number>();
  const touch = (address: string, block: number) => {
    if (block > (last.get(key(address)) ?? 0)) last.set(key(address), block);
  };
  const holders = new Map<string, string[]>();
  for (const v of copy.vaults) for (const id of v.allocated ?? []) holders.set(String(id), [...(holders.get(String(id)) ?? []), v.address]);
  for (const e of changes.events) {
    const block = Number(e.blockNumber);
    if (e.vault) touch(e.vault, block);
    if (e.portfolioId) for (const v of holders.get(e.portfolioId) ?? []) touch(v, block);
  }

  const out: StaleEntry[] = [];
  const known = new Set<string>();
  for (const v of copy.vaults) {
    known.add(key(v.address));
    const block = last.get(key(v.address)) ?? 0;
    if (block > v.block) out.push({ address: v.address, kind: 'vault', block });
  }
  const under = (held: readonly string[]) => Math.max(0, ...held.map((h) => last.get(key(h)) ?? 0));
  for (const s of copy.strategies) {
    known.add(key(s.address));
    const block = Math.max(last.get(key(s.address)) ?? 0, under(s.row.heldVaults ?? []));
    if (block > s.block) out.push({ address: s.address, kind: 'strategy', block });
  }
  if (copy.leverage?.position.vault) {
    const block = under([copy.leverage.position.vault]);
    if (block > copy.leverage.block) out.push({ address: copy.leverage.address, kind: 'leverage', block });
  }
  for (const v of changes.vaults) if (!known.has(key(v.id))) out.push({ address: v.id, kind: 'vault', block: last.get(key(v.id)) ?? 0 });
  for (const s of changes.strategies) if (!known.has(key(s.id))) out.push({ address: s.id, kind: 'strategy', block: last.get(key(s.id)) ?? 0 });
  return out.sort((a, b) => b.block - a.block);
}

/**
 * What a transaction touched, from the logs of its receipt: the vaults and strategies that
 * wrote a log or are named in one, and whatever holds one of those vaults.
 */
export function touchedBy(
  copy: MarketReading,
  logs: readonly { address: string; topics: readonly string[] }[],
): { vaults: Addr[]; strategies: Addr[]; leverage: boolean } {
  const named = new Set<string>();
  for (const l of logs) {
    named.add(key(l.address));
    for (const t of l.topics) if (t.length === 66) named.add(`0x${key(t).slice(26)}`);
  }
  const vaults = copy.vaults.filter((v) => named.has(key(v.address))).map((v) => v.address);
  const hit = new Set(vaults.map(key));
  const strategies = copy.strategies
    .filter((s) => named.has(key(s.address)) || (s.row.heldVaults ?? []).some((h) => hit.has(key(h))))
    .map((s) => s.address);
  const under = copy.leverage?.position.vault;
  return { vaults, strategies, leverage: Boolean(copy.leverage && (named.has(key(copy.leverage.address)) || (under && hit.has(key(under))))) };
}

/** The block after which an event may not be in the copy yet. */
export function oldestBlock(copy: MarketReading): number {
  const blocks = [...copy.vaults, ...copy.strategies, ...(copy.leverage ? [copy.leverage] : [])].map((e) => e.block);
  return blocks.length > 0 ? Math.min(...blocks) : 0;
}

// --- For the page ---

/**
 * The row of one vault. What grows by the day (the premium earned, the yield still to come) is
 * worked out for `now` from the figures read; before the clock is known, for the time of reading.
 */
export function rowOf(e: VaultEntry, now: number): MarketRow {
  return decodeMarketRow({
    address: e.address,
    info: e.info,
    accounting: e.accounting,
    entry: e.entry,
    awaitingCuration: e.awaitingCuration,
    dedicatedCedant: e.dedicatedCedant,
    paused: e.paused,
    allocated: e.allocated,
    lineAmounts: new Map(e.lines.map((l) => [l.id, l.amount])),
    premiums: new Map(e.lines.map((l) => [l.id, l.premium])),
    parametric: new Map(e.lines.map((l) => [l.id, l.parametric])),
    portfolios: new Map(e.lines.flatMap((l) => (l.portfolio ? [[l.id, l.portfolio] as const] : []))),
    readAt: e.at,
    now: Math.max(now, e.at),
  });
}

/** The lines a vault holds now, with who and what each one covers. */
export function linesHeld(e: VaultEntry | undefined): { line: bigint; lineOfBusiness: string; jurisdiction: string; cedant: Addr }[] {
  return (e?.lines ?? []).flatMap((l) =>
    l.amount && l.portfolio
      ? [{ line: l.amount, lineOfBusiness: l.portfolio.lineOfBusiness, jurisdiction: l.portfolio.jurisdiction, cedant: l.portfolio.cedant }]
      : [],
  );
}

/** The window every one of these vaults pays exits at, in seconds; null when they differ or one has none. */
export function commonExitWindow(entries: readonly VaultEntry[]): number | null {
  const first = entries[0]?.exitWindow ?? null;
  return first !== null && first > 0 && entries.every((e) => e.exitWindow === first) ? first : null;
}

/**
 * The order the cards are shown in. It is set once for each choice of the reader (view, filter,
 * sort) and kept while the figures change: a card new to the page goes last.
 */
export function keepOrder(previous: readonly string[], sorted: readonly string[]): string[] {
  const now = new Set(sorted);
  const before = new Set(previous);
  return [...previous.filter((a) => now.has(a)), ...sorted.filter((a) => !before.has(a))];
}

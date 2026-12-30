/**
 * The cards of the Market: one shape for a vault and for a strategy, built from the rows the
 * page already reads. Pure, smoke-tested in app/scripts/market-cards-smoke.ts.
 *
 * A figure that was not read stays null and its block is left out of the card: nothing is
 * filled in.
 */
import { formatShare } from '../nb/format.ts';
import { freeBufferShare, type MarketRow, type MarketSort } from './figures.ts';
import type { StrategyRow } from '../strategy/figures.ts';

const ZERO = '0x0000000000000000000000000000000000000000';

export type CardTone = 'positive' | 'neutral' | 'danger';

export interface MarketCard {
  kind: 'vault' | 'strategy' | 'leverage';
  /** for a leveraged vault: how many times the deposit the position aims to hold; null when not read */
  leverage?: number | null;
  address: `0x${string}`;
  href: string;
  name: string;
  /** lines of business, main one first; null when not read */
  lines: string[] | null;
  /** portfolios on cover for a vault, vaults held for a strategy */
  holds: number | null;
  status: { label: string; tone: CardTone };
  /** yearly, as a share of one; null when not read. A strategy's comes from its attested sheet, set by the page. */
  expectedYield: number | null;
  tvl: bigint | null;
  /** the Syndicate's address; null when not read or when there is none yet */
  syndicate: `0x${string}` | null;
  /** share of the premium received that is already earned, and when the last cover ends */
  premium: { earned: number; until: number } | null;
  /** free cash and the floor, as shares of the capital */
  exit: { free: number; floor: number | null } | null;
}

const VAULT_STATUS: Record<MarketRow['status'], MarketCard['status']> = {
  live: { label: 'Live', tone: 'positive' },
  curation: { label: 'No Syndicate yet', tone: 'neutral' },
  paused: { label: 'Paused', tone: 'danger' },
  unknown: { label: 'Not read', tone: 'neutral' },
};

const STRATEGY_STATUS: Record<StrategyRow['status'], MarketCard['status']> = {
  live: { label: 'Live', tone: 'positive' },
  funding: { label: 'In funding', tone: 'neutral' },
  refunding: { label: 'Refunding', tone: 'neutral' },
  draft: { label: 'Draft', tone: 'neutral' },
  unknown: { label: 'Not read', tone: 'neutral' },
};

export function vaultCard(r: MarketRow): MarketCard {
  const free = freeBufferShare(r.freeBuffer, r.tvl);
  const earned =
    r.premiumReceived !== null && r.premiumEarned !== null && r.premiumReceived > 0n && r.coverUntil !== null
      ? Number((r.premiumEarned * 10_000n) / r.premiumReceived) / 10_000
      : null;
  return {
    kind: 'vault',
    address: r.address,
    href: `/app/vault/${r.address}`,
    name: r.name,
    lines: r.lines,
    holds: r.portfolios,
    status: VAULT_STATUS[r.status],
    expectedYield: r.expectedYield,
    tvl: r.tvl,
    syndicate: r.manager === null || r.manager === ZERO ? null : r.manager,
    premium: earned === null ? null : { earned, until: r.coverUntil as number },
    exit: free === null ? null : { free, floor: r.bufferBps === null ? null : Number(r.bufferBps) / 10_000 },
  };
}

/** A strategy's lines are those of the vaults it holds, in the order it holds them. */
export function strategyCard(s: StrategyRow, vaults: readonly MarketRow[]): MarketCard {
  const byAddress = new Map(vaults.map((v) => [v.address.toLowerCase(), v]));
  let lines: string[] | null = s.heldVaults ? [] : null;
  for (const held of s.heldVaults ?? []) {
    const own = byAddress.get(held.toLowerCase())?.lines;
    if (!own) {
      lines = null;
      break;
    }
    lines!.push(...own);
  }
  const free = s.idle !== null && s.nav !== null && s.nav > 0n ? Number((s.idle * 10_000n) / s.nav) / 10_000 : null;
  return {
    kind: 'strategy',
    address: s.address,
    href: `/app/strategy/${s.address}`,
    name: s.name ?? '',
    lines: lines ? [...new Set(lines)] : null,
    holds: s.heldVaults ? s.heldVaults.length : null,
    status: STRATEGY_STATUS[s.status],
    expectedYield: null,
    tvl: s.nav,
    syndicate: s.syndicate === ZERO ? null : s.syndicate,
    premium: null,
    exit: free === null ? null : { free, floor: s.mandate ? s.mandate.bufferFloorBps / 10_000 : null },
  };
}

/** What the page reads from the leveraged position of the deployment. */
export interface LeveragedVault {
  address: `0x${string}`;
  /** the vault under the position */
  vault: `0x${string}` | null;
  totalAssets: bigint | null;
  /** the loan-to-value the position is kept at, in basis points */
  targetLtvBps: bigint | null;
}

/** A position kept at a loan-to-value of L holds 1 / (1 - L) times what was put in: 50% is 2x. */
export function targetMultiple(targetLtvBps: bigint | null): number | null {
  if (targetLtvBps === null || targetLtvBps <= 0n || targetLtvBps >= 10_000n) return null;
  return Math.round((10_000 / (10_000 - Number(targetLtvBps))) * 10) / 10;
}

/** "2x", "2.5x" */
export function multipleText(multiple: number): string {
  return `${Number.isInteger(multiple) ? multiple : multiple.toFixed(1)}x`;
}

/**
 * A leveraged vault: the same vault, held with borrowed money. Its lines and its Syndicate
 * are those of the vault under it. No yield is stated: none is read for the position.
 */
export function leverageCard(m: LeveragedVault, vaults: readonly MarketRow[]): MarketCard {
  const under = m.vault ? vaults.find((v) => v.address.toLowerCase() === m.vault!.toLowerCase()) : undefined;
  const multiple = targetMultiple(m.targetLtvBps);
  return {
    kind: 'leverage',
    address: m.address,
    href: '/app/multiply',
    name: under ? (multiple === null ? `${under.name}, leveraged` : `${under.name} ${multipleText(multiple)}`) : 'Multiply',
    lines: under ? under.lines : null,
    holds: null,
    status: under ? VAULT_STATUS[under.status] : VAULT_STATUS.unknown,
    expectedYield: null,
    tvl: m.totalAssets,
    syndicate: !under || under.manager === null || under.manager === ZERO ? null : under.manager,
    premium: null,
    exit: null,
    leverage: multiple,
  };
}

/** "Aviation +4": the main line and how many more. */
export function mainLines(lines: readonly string[] | null): string | null {
  if (lines === null) return null;
  if (lines.length === 0) return 'None yet';
  return lines.length === 1 ? lines[0] : `${lines[0]} +${lines.length - 1}`;
}

/** The expected yield as shown. A vault with no capital was read: it has no yield to state yet. */
export function yieldText(c: Pick<MarketCard, 'kind' | 'expectedYield' | 'tvl'>): string {
  if (c.expectedYield !== null) return formatShare(c.expectedYield, 2);
  if (c.kind === 'leverage') return 'Not stated';
  return c.tvl === 0n ? 'None yet' : 'Not read';
}

/** Free text over the name, the address and the Syndicate (its name when one is published). */
export function searchCards(cards: readonly MarketCard[], q: string, syndicateName: (c: MarketCard) => string | null): MarketCard[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [...cards];
  return cards.filter(
    (c) =>
      c.name.toLowerCase().includes(needle) ||
      c.address.toLowerCase().includes(needle) ||
      (c.syndicate ?? '').toLowerCase().includes(needle) ||
      (syndicateName(c) ?? '').toLowerCase().includes(needle),
  );
}

/** Largest first for figures, alphabetical for names; what was not read goes last. */
export function sortCards(cards: readonly MarketCard[], sort: MarketSort): MarketCard[] {
  const key = (c: MarketCard): number | bigint | null =>
    sort === 'yield' ? c.expectedYield : sort === 'tvl' ? c.tvl : c.exit ? c.exit.free : null;
  return [...cards].sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name);
    const x = key(a);
    const y = key(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return x === y ? 0 : x > y ? -1 : 1;
  });
}

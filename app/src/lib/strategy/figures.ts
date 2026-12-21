/**
 * Figures of the strategies (I-2, S-1..S-6): status, mandate, NAV per nbST, funding,
 * buffer, the order check of the syndicate and the publication checklist. Pure,
 * framework-free, smoke-tested in app/scripts/strategy-figures-smoke.ts.
 *
 * The order check mirrors StrategyVault.allocate to the wei: what it accepts here the
 * contract accepts, what it refuses the contract refuses, so the ticket never sends a
 * transaction that is known to revert. A read that failed leaves a figure null, never zero.
 *
 * Author: Anton Carlo Santoro
 */

export type StrategyStatus = 'draft' | 'funding' | 'live' | 'refunding' | 'unknown';

/** Order of StrategyVault.Status. */
const STATUS_BY_INDEX: readonly StrategyStatus[] = ['draft', 'funding', 'live', 'refunding'];

export const STRATEGY_STATUS_LABEL: Record<StrategyStatus, string> = {
  draft: 'Draft',
  funding: 'Collecting deposits',
  live: 'Live',
  refunding: 'Giving deposits back',
  unknown: 'Not read',
};

export const BPS = 10_000n;
export const MAX_HELD_VAULTS = 10;
export const MAX_MANAGEMENT_FEE_BPS = 200;
export const MAX_PERFORMANCE_FEE_BPS = 2_000;
const ZERO_HASH = '0x0000000000000000000000000000000000000000000000000000000000000000';

export interface Mandate {
  maxWeightBps: number;
  bufferFloorBps: number;
  maxVaults: number;
  managementFeeBps: number;
  performanceFeeBps: number;
  /** seconds */
  fundingPeriod: bigint;
  softCap: bigint;
  hardCap: bigint;
  sheetHash: `0x${string}`;
}

export interface StrategyRow {
  address: `0x${string}`;
  name: string | null;
  symbol: string | null;
  syndicate: `0x${string}` | null;
  status: StrategyStatus;
  mandate: Mandate | null;
  /** totalAssets, USDC 6 decimals */
  nav: bigint | null;
  /** cash in the price (booked cash plus released profit) */
  idle: bigint | null;
  /** nbST supply, 18 decimals */
  supply: bigint | null;
  heldVaults: readonly `0x${string}`[] | null;
  fundingDeadline: bigint | null;
  /** true once the simulation report is attested; null when not read */
  simulationAttested: boolean | null;
  /** a held vault is paused or has a claim undecided: no entry, no exit */
  exitsHeld: boolean | null;
}

export function statusFromIndex(i: unknown): StrategyStatus {
  return typeof i === 'number' && i >= 0 && i < STATUS_BY_INDEX.length ? STATUS_BY_INDEX[i] : 'unknown';
}

/** The mandate tuple as viem returns it (an object with named fields). */
export function decodeMandate(raw: unknown): Mandate | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : NaN);
  const b = (v: unknown) => (typeof v === 'bigint' ? v : typeof v === 'number' ? BigInt(v) : null);
  const out = {
    maxWeightBps: n(m.maxWeightBps),
    bufferFloorBps: n(m.bufferFloorBps),
    maxVaults: n(m.maxVaults),
    managementFeeBps: n(m.managementFeeBps),
    performanceFeeBps: n(m.performanceFeeBps),
    fundingPeriod: b(m.fundingPeriod),
    softCap: b(m.softCap),
    hardCap: b(m.hardCap),
    sheetHash: m.sheetHash as `0x${string}`,
  };
  if (
    [out.maxWeightBps, out.bufferFloorBps, out.maxVaults, out.managementFeeBps, out.performanceFeeBps].some(Number.isNaN) ||
    out.fundingPeriod === null || out.softCap === null || out.hardCap === null || typeof out.sheetHash !== 'string'
  ) {
    return null;
  }
  return out as Mandate;
}

/** USDC per 1 nbST (1e18 units), 6 decimals; null when the strategy holds nothing to divide. */
export function sharePrice(nav: bigint | null, supply: bigint | null): bigint | null {
  if (nav === null || supply === null || supply === 0n) return null;
  return (nav * 10n ** 18n) / supply;
}

/** Share of the soft cap raised, in bps, capped at 100%. */
export function fundingProgressBps(nav: bigint | null, softCap: bigint | undefined): number | null {
  if (nav === null || !softCap) return null;
  const bps = (nav * BPS) / softCap;
  return Number(bps > BPS ? BPS : bps);
}

/** USDC still accepted before the hard cap. */
export function capacityLeft(nav: bigint | null, hardCap: bigint | undefined): bigint | null {
  if (nav === null || hardCap === undefined) return null;
  return nav >= hardCap ? 0n : hardCap - nav;
}

/** Cash as a share of NAV, in bps. */
export function cashShareBps(idle: bigint | null, nav: bigint | null): number | null {
  if (idle === null || nav === null || nav === 0n) return null;
  return Number((idle * BPS) / nav);
}

/** Weight of a position in NAV, in bps. */
export function weightBps(value: bigint | null, nav: bigint | null): number | null {
  if (value === null || nav === null || nav === 0n) return null;
  return Number((value * BPS) / nav);
}

const ceilDiv = (a: bigint, b: bigint) => (a === 0n ? 0n : (a - 1n) / b + 1n);

export interface OrderInput {
  status: StrategyStatus;
  nav: bigint;
  idle: bigint;
  /** current value of the strategy's position in the target vault */
  position: bigint;
  /** whether the target vault is already held */
  held: boolean;
  heldCount: number;
  amount: bigint;
  mandate: Mandate;
  /** the target vault is paused or has a claim undecided */
  vaultHeld: boolean;
  isVault: boolean;
}

export type OrderRefusal =
  | 'not-live'
  | 'zero'
  | 'not-a-vault'
  | 'vault-held'
  | 'too-many-vaults'
  | 'max-weight'
  | 'buffer-floor';

export interface OrderCheck {
  fits: boolean;
  refusals: OrderRefusal[];
  weightLimit: bigint;
  wouldHold: bigint;
  floor: bigint;
  idleAfter: bigint;
  weightAfterBps: number;
}

/** StrategyVault.allocate, check by check. */
export function checkIncrease(o: OrderInput): OrderCheck {
  const refusals: OrderRefusal[] = [];
  if (o.status !== 'live') refusals.push('not-live');
  if (o.amount === 0n) refusals.push('zero');
  if (!o.isVault) refusals.push('not-a-vault');
  if (o.vaultHeld) refusals.push('vault-held');
  if (!o.held && o.heldCount >= o.mandate.maxVaults) refusals.push('too-many-vaults');
  const wouldHold = o.position + o.amount;
  const weightLimit = (o.nav * BigInt(o.mandate.maxWeightBps)) / BPS;
  if (wouldHold > weightLimit) refusals.push('max-weight');
  const floor = ceilDiv(o.nav * BigInt(o.mandate.bufferFloorBps), BPS);
  const idleAfter = o.idle > o.amount ? o.idle - o.amount : 0n;
  if (o.amount > o.idle || idleAfter < floor) refusals.push('buffer-floor');
  return {
    fits: refusals.length === 0,
    refusals,
    weightLimit,
    wouldHold,
    floor,
    idleAfter,
    weightAfterBps: o.nav === 0n ? 0 : Number((wouldHold * BPS) / o.nav),
  };
}

export const REFUSAL_TEXT: Record<OrderRefusal, string> = {
  'not-live': 'The strategy is not live yet. Orders open once it has collected the amount it needs to start.',
  zero: 'Enter an amount.',
  'not-a-vault': 'Not a NextBlock vault.',
  'vault-held': 'The vault is paused or has a claim awaiting a decision.',
  'too-many-vaults': 'The strategy already holds as many vaults as its terms allow.',
  'max-weight': 'Above the most the terms allow in one vault.',
  'buffer-floor': 'Free cash would fall below the floor set in the terms.',
};

/** Largest Increase the mandate allows in a vault now (0 when none). */
export function maxIncrease(o: Omit<OrderInput, 'amount'>): bigint {
  if (o.status !== 'live' || !o.isVault || o.vaultHeld) return 0n;
  if (!o.held && o.heldCount >= o.mandate.maxVaults) return 0n;
  const weightLimit = (o.nav * BigInt(o.mandate.maxWeightBps)) / BPS;
  const byWeight = weightLimit > o.position ? weightLimit - o.position : 0n;
  const floor = ceilDiv(o.nav * BigInt(o.mandate.bufferFloorBps), BPS);
  const byCash = o.idle > floor ? o.idle - floor : 0n;
  return byWeight < byCash ? byWeight : byCash;
}

export interface MandateDraft {
  name: string;
  symbol: string;
  maxWeightBps: number;
  bufferFloorBps: number;
  maxVaults: number;
  managementFeeBps: number;
  performanceFeeBps: number;
  fundingDays: number;
  softCap: bigint;
  hardCap: bigint;
  feeRecipient: string;
}

/** The constructor's rules, in words, so the builder refuses what the chain would. */
export function validateMandate(d: MandateDraft): string[] {
  const e: string[] = [];
  if (!d.name.trim()) e.push('Name the strategy.');
  if (!d.symbol.trim()) e.push('Give the share a symbol.');
  if (!/^0x[0-9a-fA-F]{40}$/.test(d.feeRecipient) || /^0x0{40}$/.test(d.feeRecipient)) e.push('Enter the fee recipient address.');
  if (!(d.maxWeightBps > 0 && d.maxWeightBps <= 10_000)) e.push('Maximum weight per vault must be above 0% and at most 100%.');
  if (!(d.bufferFloorBps >= 0 && d.bufferFloorBps <= 10_000)) e.push('The floor of free cash must be between 0% and 100%.');
  if (!(Number.isInteger(d.maxVaults) && d.maxVaults >= 1 && d.maxVaults <= MAX_HELD_VAULTS)) e.push(`Vaults held: from 1 to ${MAX_HELD_VAULTS}.`);
  if (!(d.managementFeeBps >= 0 && d.managementFeeBps <= MAX_MANAGEMENT_FEE_BPS)) e.push('Management fee: at most 2% a year.');
  if (!(d.performanceFeeBps >= 0 && d.performanceFeeBps <= MAX_PERFORMANCE_FEE_BPS)) e.push('Performance fee: at most 20%.');
  if (!(Number.isInteger(d.fundingDays) && d.fundingDays >= 1)) e.push('Funding period: at least one day.');
  if (d.softCap <= 0n) e.push('Set the amount needed to start.');
  if (d.hardCap < d.softCap) e.push('The largest size cannot be below the amount needed to start.');
  if (d.maxWeightBps + d.bufferFloorBps > 10_000 * d.maxVaults) {
    e.push('With a single vault, the most in one vault and the floor of free cash together cannot exceed 100%.');
  }
  return e;
}

/** Smallest number of vaults a fully invested strategy needs under the mandate. */
export function minimumVaults(maxWeightBps: number, bufferFloorBps: number): number {
  if (maxWeightBps <= 0) return Infinity;
  return Math.ceil((10_000 - bufferFloorBps) / maxWeightBps);
}

export interface Wiring {
  whitelisted: boolean | null;
  kycValid: boolean | null;
  queueBound: boolean | null;
}

export interface ChecklistItem {
  id: 'mandate' | 'kyc' | 'queue' | 'simulation';
  label: string;
  done: boolean | null;
  owner: string;
}

/** What must be true before Publish: the mandate, the governance wiring, the simulation. */
export function publicationChecklist(row: Pick<StrategyRow, 'mandate' | 'simulationAttested'>, w: Wiring): ChecklistItem[] {
  return [
    { id: 'mandate', label: 'Terms recorded on chain', done: row.mandate === null ? null : row.mandate.sheetHash !== ZERO_HASH, owner: 'Syndicate' },
    {
      id: 'kyc',
      label: 'Strategy verified as a holder of vaults',
      done: w.whitelisted === null || w.kycValid === null ? null : w.whitelisted && w.kycValid,
      owner: 'NextBlock verification',
    },
    { id: 'queue', label: 'Exit queue opened', done: w.queueBound, owner: 'governance, after a one-day wait' },
    { id: 'simulation', label: 'Simulation confirmed', done: row.simulationAttested, owner: 'the risk model' },
  ];
}

export function canPublish(items: readonly ChecklistItem[], status: StrategyStatus): boolean {
  return status === 'draft' && items.every((i) => i.done === true);
}

export interface CompareRow {
  label: string;
  values: string[];
  /** the strategies differ on this row */
  differs: boolean;
  /** they differ in kind (tail risk, concentration, settlement), not just in degree */
  kind: boolean;
}

const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;

/** Side by side on what the mandates fix on-chain. */
export function compareMandates(rows: readonly StrategyRow[]): CompareRow[] {
  const ms = rows.map((r) => r.mandate);
  const line = (label: string, f: (m: Mandate) => string, kind: boolean): CompareRow => {
    const values = ms.map((m) => (m ? f(m) : 'Not read'));
    const differs = new Set(values).size > 1;
    return { label, values, differs, kind: kind && differs };
  };
  return [
    line('Most in one vault', (m) => pct(m.maxWeightBps), true),
    line('Floor of free cash', (m) => pct(m.bufferFloorBps), false),
    line('Vaults held, at most', (m) => String(m.maxVaults), true),
    line('Yearly fee', (m) => `${pct(m.managementFeeBps)} a year`, false),
    line('Fee on gains', (m) => pct(m.performanceFeeBps), false),
  ];
}

/** Which strategies a state filter keeps; 'all' keeps every one. */
export type StrategyFilter = StrategyStatus | 'all';

/** Rows kept by a state filter. */
export function filterStrategies(rows: readonly StrategyRow[], filter: StrategyFilter): StrategyRow[] {
  return filter === 'all' ? [...rows] : rows.filter((r) => r.status === filter);
}

/** How many strategies are in each state, for the filter chips. */
export function countByStatus(rows: readonly StrategyRow[]): Record<StrategyFilter, number> {
  const out: Record<StrategyFilter, number> = { all: rows.length, draft: 0, funding: 0, live: 0, refunding: 0, unknown: 0 };
  for (const r of rows) out[r.status] += 1;
  return out;
}

/** How the strategies page orders the list. */
export type StrategySort = 'aum' | 'capacity' | 'cash' | 'vaults' | 'name';

/** Rows in the chosen order, largest first for figures; a figure not read goes last. */
export function sortStrategies(rows: readonly StrategyRow[], by: StrategySort): StrategyRow[] {
  const key = (r: StrategyRow): bigint | null => {
    switch (by) {
      case 'aum':
        return r.nav;
      case 'capacity':
        return capacityLeft(r.nav, r.mandate?.hardCap);
      case 'cash': {
        const s = cashShareBps(r.idle, r.nav);
        return s === null ? null : BigInt(s);
      }
      case 'vaults':
        return r.heldVaults ? BigInt(r.heldVaults.length) : null;
      default:
        return null;
    }
  };
  const out = [...rows];
  if (by === 'name') {
    return out.sort((a, b) => {
      if (a.name === null && b.name === null) return 0;
      if (a.name === null) return 1;
      if (b.name === null) return -1;
      return a.name.localeCompare(b.name);
    });
  }
  return out.sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return x > y ? -1 : x < y ? 1 : 0;
  });
}

/** Figures across the published strategies, for the strategies page header. */
export function strategyTotals(rows: readonly StrategyRow[]): { live: number; funding: number; aum: bigint; capacity: bigint; vaults: number } {
  const published = rows.filter((r) => r.status !== 'draft');
  const vaults = new Set<string>();
  for (const r of published) for (const v of r.heldVaults ?? []) vaults.add(v.toLowerCase());
  return {
    live: published.filter((r) => r.status === 'live').length,
    funding: published.filter((r) => r.status === 'funding').length,
    aum: published.reduce((s, r) => s + (r.nav ?? 0n), 0n),
    capacity: published.reduce((s, r) => s + (capacityLeft(r.nav, r.mandate?.hardCap) ?? 0n), 0n),
    vaults: vaults.size,
  };
}

/** S-3: a position against the mandate's maximum weight per vault. */
export type LimitState = 'over' | 'near' | 'within';

/**
 * Over: above the maximum weight (it can happen without an order, when other positions lose
 * value or cash leaves; the contract then refuses any further Increase in that vault). Near:
 * at 90% of the maximum or more. Unknown inputs: null.
 */
export function limitState(weight: number | null, maxWeightBps: number | null | undefined): LimitState | null {
  if (weight === null || maxWeightBps === null || maxWeightBps === undefined || maxWeightBps <= 0) return null;
  if (weight > maxWeightBps) return 'over';
  if (weight * 10 >= maxWeightBps * 9) return 'near';
  return 'within';
}

/** S-2: who and where a vault covers, from its lines, largest line first. */
export function exposureSummary(lines: readonly { line: bigint; cedant: string; jurisdiction: string }[]): { cedants: number; jurisdictions: string[] } {
  const live = lines.filter((l) => l.line > 0n);
  const cedants = new Set(live.map((l) => l.cedant.toLowerCase()));
  const byJurisdiction = new Map<string, bigint>();
  for (const l of live) {
    const j = l.jurisdiction || 'Unspecified';
    byJurisdiction.set(j, (byJurisdiction.get(j) ?? 0n) + l.line);
  }
  const jurisdictions = [...byJurisdiction.entries()].sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0)).map(([j]) => j);
  return { cedants: cedants.size, jurisdictions };
}

/** S-2 chip: what the mandate and the vault say about adding this vault now. */
export type PipelineFit = 'fits' | 'review' | 'blocked';

export interface PipelineFitInput {
  status: StrategyStatus;
  nav: bigint;
  idle: bigint;
  mandate: Mandate;
  /** value of the strategy's position in the vault, 0 when none */
  position: bigint;
  /** the strategy already holds the vault */
  held: boolean;
  heldCount: number;
  /** the vault is paused or has a claim undecided */
  vaultHeld: boolean;
  /** what the vault still accepts from the strategy (maxDeposit) */
  open: bigint;
}

export interface PipelineFitResult {
  fit: PipelineFit;
  reason: string;
  /** largest Increase the contract accepts now, also bounded by what the vault takes */
  max: bigint;
}

/**
 * The chip of a pipeline row, from the same checks StrategyVault.allocate runs and from what
 * the vault accepts. Blocked: nothing the syndicate does now opens it (the vault is paused or
 * has a claim undecided, takes no deposit from the strategy, or the mandate holds its maximum
 * number of vaults). Review: the vault is acceptable, but no Increase goes through now (the
 * strategy is not live, the position is at the weight cap, or the cash is at the floor).
 * Fits: an Increase goes through now, up to max. No model figure enters the chip.
 */
export function pipelineFit(i: PipelineFitInput): PipelineFitResult {
  if (i.vaultHeld) return { fit: 'blocked', reason: 'The vault is paused or has a claim awaiting a decision.', max: 0n };
  if (i.open === 0n) return { fit: 'blocked', reason: 'The vault takes no deposit from this strategy now.', max: 0n };
  if (!i.held && i.heldCount >= i.mandate.maxVaults) {
    return { fit: 'blocked', reason: 'The strategy already holds as many vaults as its terms allow.', max: 0n };
  }
  if (i.status !== 'live') return { fit: 'review', reason: 'Orders open when the strategy is live.', max: 0n };
  const weightLimit = (i.nav * BigInt(i.mandate.maxWeightBps)) / BPS;
  if (i.position >= weightLimit) return { fit: 'review', reason: 'The position is at the maximum weight per vault.', max: 0n };
  const max = maxIncrease({ ...i, isVault: true });
  if (max === 0n) return { fit: 'review', reason: 'Free cash is at its floor. New deposits or a reduction free it.', max: 0n };
  const bounded = max < i.open ? max : i.open;
  return { fit: 'fits', reason: 'An increase goes through now within the terms.', max: bounded };
}

export function groupStrategies(rows: readonly StrategyRow[]): { title: string; status: StrategyStatus; rows: StrategyRow[] }[] {
  const order: StrategyStatus[] = ['live', 'funding', 'refunding', 'draft', 'unknown'];
  const titles: Record<StrategyStatus, string> = {
    live: 'Live',
    funding: 'Collecting deposits',
    refunding: 'Closed, giving deposits back',
    draft: 'Drafts',
    unknown: 'Not read',
  };
  return order
    .map((s) => ({ title: titles[s], status: s, rows: rows.filter((r) => r.status === s) }))
    .filter((g) => g.rows.length > 0);
}

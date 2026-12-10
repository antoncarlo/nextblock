/**
 * The connected wallet's own activity, from the protocol subgraph: deposits, withdrawals,
 * redemption requests and claims, and past-premium payments. Pure parser (no network),
 * run by app/scripts/wallet-activity-smoke.ts. A row with an unreadable number is dropped:
 * an unknown amount is not a zero amount.
 *
 * Author: Anton Carlo Santoro
 */
import type { Flow } from './figures.ts';

export type ActivityKind = 'deposit' | 'withdraw' | 'request' | 'claim' | 'pastPremium';

export interface ActivityItem {
  kind: ActivityKind;
  vault?: string;
  assets?: bigint;
  shares?: bigint;
  epochId?: bigint;
  timestamp: number;
  txHash: string;
}

export interface WalletActivity {
  items: ActivityItem[];
  flows: Flow[];
}

/** The subgraph query: the wallet as owner of vault flows, as LP of the queue, as payee. */
export function walletActivityQuery(withPastPremium: boolean): string {
  const pastPremium = withPastPremium
    ? `pastPremiumPayments(first: 1000, orderBy: timestamp, orderDirection: desc, where: { holder: $owner }) { amount timestamp txHash }`
    : '';
  return `query WalletActivity($owner: Bytes!, $lp: String!) {
  _meta { block { number timestamp } hasIndexingErrors }
  vaultDeposits(first: 1000, orderBy: timestamp, orderDirection: desc, where: { owner: $owner }) { vault { id } assets shares timestamp txHash }
  vaultWithdrawals(first: 1000, orderBy: timestamp, orderDirection: desc, where: { owner: $owner }) { vault { id } assets shares timestamp txHash }
  redemptionRequests(first: 1000, orderBy: timestamp, orderDirection: desc, where: { lp: $lp }) { epoch { epochId } shares timestamp txHash }
  redemptionClaims(first: 1000, orderBy: timestamp, orderDirection: desc, where: { lp: $lp }) { epoch { epochId } assetsPaid sharesReturned timestamp txHash }
  ${pastPremium}
}`;
}

type Row = Record<string, unknown>;

function bigOf(v: unknown): bigint | null {
  if (typeof v !== 'string' || !/^\d+$/.test(v)) return null;
  return BigInt(v);
}
function list(v: unknown): Row[] {
  return Array.isArray(v) ? (v.filter((r) => r && typeof r === 'object') as Row[]) : [];
}
function base(r: Row): { timestamp: number; txHash: string } | null {
  const ts = bigOf(r.timestamp);
  if (ts === null || typeof r.txHash !== 'string') return null;
  return { timestamp: Number(ts), txHash: r.txHash };
}
function vaultOf(r: Row): string | undefined {
  const v = r.vault as Row | undefined;
  return v && typeof v.id === 'string' ? v.id : undefined;
}
function epochOf(r: Row): bigint | null {
  const e = r.epoch as Row | undefined;
  return e ? bigOf(e.epochId) : null;
}

export function parseWalletActivity(raw: unknown): WalletActivity {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Row;
  const items: ActivityItem[] = [];
  const flows: Flow[] = [];

  for (const [key, kind] of [['vaultDeposits', 'deposit'], ['vaultWithdrawals', 'withdraw']] as const) {
    for (const r of list(d[key])) {
      const b = base(r);
      const assets = bigOf(r.assets);
      const shares = bigOf(r.shares);
      if (!b || assets === null || shares === null) continue;
      items.push({ kind, vault: vaultOf(r), assets, shares, ...b });
      flows.push({ kind, assets, timestamp: b.timestamp });
    }
  }
  for (const r of list(d.redemptionRequests)) {
    const b = base(r);
    const shares = bigOf(r.shares);
    const epochId = epochOf(r);
    if (!b || shares === null || epochId === null) continue;
    items.push({ kind: 'request', shares, epochId, ...b });
  }
  for (const r of list(d.redemptionClaims)) {
    const b = base(r);
    const assets = bigOf(r.assetsPaid);
    const shares = bigOf(r.sharesReturned);
    const epochId = epochOf(r);
    if (!b || assets === null || shares === null || epochId === null) continue;
    items.push({ kind: 'claim', assets, shares, epochId, ...b });
    flows.push({ kind: 'queuePaid', assets, timestamp: b.timestamp });
  }
  for (const r of list(d.pastPremiumPayments)) {
    const b = base(r);
    const assets = bigOf(r.amount);
    if (!b || assets === null) continue;
    items.push({ kind: 'pastPremium', assets, ...b });
    flows.push({ kind: 'pastPremium', assets, timestamp: b.timestamp });
  }

  items.sort((x, y) => y.timestamp - x.timestamp);
  return { items, flows };
}

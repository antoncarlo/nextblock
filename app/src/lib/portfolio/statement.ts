/**
 * The investor's statement: every movement of one month, its totals, and the same rows as a
 * CSV file. Pure, run by app/scripts/statement-smoke.ts. Months are calendar months in UTC,
 * so a statement reads the same wherever it is opened.
 *
 * Author: Anton Carlo Santoro
 */

export type StatementKind =
  | 'deposit'
  | 'withdraw'
  | 'request'
  | 'claim'
  | 'pastPremium'
  | 'strategyDeposit'
  | 'strategyWithdraw';

export interface StatementRow {
  kind: StatementKind;
  /** vault or strategy name, or the epoch for a queue row */
  product: string;
  /** USDC moved, when the movement carries it */
  assets: bigint | null;
  shares: bigint | null;
  timestamp: number;
  txHash: string;
}

export const STATEMENT_LABEL: Record<StatementKind, string> = {
  deposit: 'Deposit into a vault',
  withdraw: 'Withdrawal from a vault',
  request: 'Redemption request',
  claim: 'Redemption collected',
  pastPremium: 'Past premium received',
  strategyDeposit: 'Subscription to a strategy',
  strategyWithdraw: 'Redemption from a strategy',
};

/** "2026-12" for a time in seconds, in UTC. */
export function monthOf(timestamp: number): string {
  return new Date(timestamp * 1000).toISOString().slice(0, 7);
}

/** Months that have at least one movement, newest first. */
export function statementMonths(rows: readonly StatementRow[]): string[] {
  return [...new Set(rows.map((r) => monthOf(r.timestamp)))].sort().reverse();
}

export interface StatementTotals {
  /** USDC the investor put in: vault deposits and strategy subscriptions */
  paidIn: bigint;
  /** USDC the investor received: withdrawals, redemptions collected, strategy redemptions, past premium */
  received: bigint;
  /** received minus paid in */
  net: bigint;
  movements: number;
}

const IN: StatementKind[] = ['deposit', 'strategyDeposit'];
const OUT: StatementKind[] = ['withdraw', 'claim', 'strategyWithdraw', 'pastPremium'];

/** The rows of one month, oldest first, and their totals. A request moves no USDC. */
export function statementFor(rows: readonly StatementRow[], month: string): { rows: StatementRow[]; totals: StatementTotals } {
  const kept = rows.filter((r) => monthOf(r.timestamp) === month).sort((a, b) => a.timestamp - b.timestamp);
  let paidIn = 0n;
  let received = 0n;
  for (const r of kept) {
    if (r.assets === null) continue;
    if (IN.includes(r.kind)) paidIn += r.assets;
    else if (OUT.includes(r.kind)) received += r.assets;
  }
  return { rows: kept, totals: { paidIn, received, net: received - paidIn, movements: kept.length } };
}

/** USDC with six decimals as a plain decimal string, no grouping, for a spreadsheet. */
export function usdcPlain(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const s = (a / 1_000_000n).toString() + '.' + (a % 1_000_000n).toString().padStart(6, '0');
  return neg ? '-' + s : s;
}

function csvField(s: string): string {
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** The month as CSV: one line per movement, then the totals. Shares are given in base units. */
export function statementCsv(month: string, rows: readonly StatementRow[], totals: StatementTotals, wallet: string): string {
  const lines = [
    ['NextBlock statement', month, 'wallet', wallet, 'Base Sepolia testnet'].map(csvField).join(','),
    ['date_utc', 'type', 'product', 'usdc', 'shares_base_units', 'transaction'].join(','),
    ...rows.map((r) =>
      [
        new Date(r.timestamp * 1000).toISOString(),
        STATEMENT_LABEL[r.kind],
        r.product,
        r.assets === null ? '' : usdcPlain(r.assets),
        r.shares === null ? '' : r.shares.toString(),
        r.txHash,
      ]
        .map(csvField)
        .join(','),
    ),
    '',
    ['paid_in_usdc', usdcPlain(totals.paidIn)].join(','),
    ['received_usdc', usdcPlain(totals.received)].join(','),
    ['net_usdc', usdcPlain(totals.net)].join(','),
  ];
  return lines.join('\n') + '\n';
}

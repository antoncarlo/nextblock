/**
 * Monthly statement: months, totals, CSV. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/statement-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { monthOf, statementCsv, statementFor, statementMonths, usdcPlain, type StatementRow } from '../src/lib/portfolio/statement.ts';

const t = (iso: string) => Date.parse(iso) / 1000;
const U = (n: number) => BigInt(n) * 1_000_000n;
const rows: StatementRow[] = [
  { kind: 'deposit', product: 'Vault A', assets: U(1_000), shares: 10n, timestamp: t('2026-11-03T10:00:00Z'), txHash: '0x1' },
  { kind: 'strategyDeposit', product: 'Yield', assets: U(500), shares: 5n, timestamp: t('2026-12-01T00:00:00Z'), txHash: '0x2' },
  { kind: 'request', product: 'Epoch 4', assets: null, shares: 3n, timestamp: t('2026-12-02T00:00:00Z'), txHash: '0x3' },
  { kind: 'claim', product: 'Epoch 4', assets: U(250), shares: 0n, timestamp: t('2026-12-10T00:00:00Z'), txHash: '0x4' },
  { kind: 'pastPremium', product: 'Vault A', assets: 1_500_000n, shares: null, timestamp: t('2026-12-31T23:59:59Z'), txHash: '0x5' },
  { kind: 'withdraw', product: 'Vault "B", Ltd', assets: U(100), shares: 1n, timestamp: t('2026-12-05T00:00:00Z'), txHash: '0x6' },
];

assert.equal(monthOf(t('2026-12-31T23:59:59Z')), '2026-12', 'UTC month, last second');
assert.equal(monthOf(t('2027-01-01T00:00:00Z')), '2027-01');
assert.deepEqual(statementMonths(rows), ['2026-12', '2026-11'], 'newest first');

const dec = statementFor(rows, '2026-12');
assert.equal(dec.rows.length, 5);
assert.deepEqual(dec.rows.map((r) => r.txHash), ['0x2', '0x3', '0x6', '0x4', '0x5'], 'oldest first');
assert.equal(dec.totals.paidIn, U(500));
assert.equal(dec.totals.received, U(100) + U(250) + 1_500_000n, 'a request moves no USDC');
assert.equal(dec.totals.net, dec.totals.received - U(500));
assert.equal(statementFor(rows, '2026-10').rows.length, 0);

assert.equal(usdcPlain(1_500_000n), '1.500000');
assert.equal(usdcPlain(-148_500_000n), '-148.500000');
assert.equal(usdcPlain(0n), '0.000000');

const csv = statementCsv('2026-12', dec.rows, dec.totals, '0xabc');
const lines = csv.trim().split('\n');
assert.match(lines[0], /^NextBlock statement,2026-12,wallet,0xabc/);
assert.equal(lines[1], 'date_utc,type,product,usdc,shares_base_units,transaction');
assert.ok(lines.some((l) => l.includes('"Vault ""B"", Ltd"')), 'quotes and commas are escaped');
assert.ok(lines.some((l) => l.startsWith('2026-12-02T00:00:00.000Z,Redemption request,Epoch 4,,3,0x3')), 'a request has no USDC');
assert.equal(lines.at(-1), 'net_usdc,' + usdcPlain(dec.totals.net));

console.log('statement smoke: all checks passed');

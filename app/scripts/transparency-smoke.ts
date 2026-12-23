/**
 * Transparency states the Market's own figures: same hooks, same total. And the vault
 * table and its file are ranked and written as the page says.
 * Run: node --experimental-strip-types app/scripts/transparency-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { freeCashShare, largestVaults, vaultsCsv } from '../src/lib/transparency/record.ts';
import { marketTotals, type MarketRow } from '../src/lib/market/figures.ts';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const usdc = (n: number) => BigInt(n) * 1_000_000n;

const row = (name: string, tvl: bigint | null, free: bigint | null = null): MarketRow => ({
  address: ('0x' + name.length.toString(16).padStart(40, '0')) as `0x${string}`,
  name,
  status: 'live',
  tvl,
  entry: tvl,
  cap: 0n,
  freeBuffer: free,
  bufferBps: 2_000n,
  lines: [],
  jurisdictions: [],
  portfolios: 3,
  manager: null,
  dedicatedCedant: null,
  expectedYield: null,
  verification: null,
  premiumReceived: null,
  premiumEarned: null,
  coverUntil: null,
});

const rows = [row('Small', usdc(10)), row('Unread vault', null), row('Large "A"', usdc(300), usdc(60)), row('Mid', usdc(40), usdc(4))];
const ranked = largestVaults(rows);
assert.deepEqual(ranked.map((r) => r.name), ['Large "A"', 'Mid', 'Small'], 'largest first, an unread vault is not ranked');
// What is ranked is exactly what the Market adds up.
assert.equal(ranked.reduce((s, r) => s + (r.tvl as bigint), 0n), marketTotals(rows).tvl);

assert.equal(freeCashShare({ freeBuffer: usdc(60), tvl: usdc(300) }), 0.2);
assert.equal(freeCashShare({ freeBuffer: null, tvl: usdc(300) }), null);
assert.equal(freeCashShare({ freeBuffer: usdc(1), tvl: 0n }), null);

const csv = vaultsCsv(ranked).split('\n');
assert.equal(csv[0], 'Vault,Address,TVL (USDC),Free cash (USDC),Free cash (%),Floor (%),Portfolios');
assert.ok(csv[1]!.startsWith('"Large ""A""",0x'), 'a quote in a name is escaped');
assert.ok(csv[1]!.endsWith(',300.00,60.00,20.0,20,3'));
assert.ok(csv[3]!.endsWith(',10.00,,,20,3'), 'a figure not read is left empty, never zero');

// Same source as the Market.
const page = read('../src/app/app/transparency/page.tsx');
const market = read('../src/components/market/MarketScreen.tsx');
// A total that leaves a vault out is not shown as the total.
assert.match(page, /totals\.read === totals\.total/);
for (const hook of ['useVaultAddresses(', 'useMarketVaults(', 'marketTotals(']) {
  assert.ok(page.includes(hook) && market.includes(hook), 'both pages use ' + hook);
}
assert.ok(!/usePlatformSnapshot|platform-metrics/.test(page), 'the older reading of the vaults is gone');
assert.ok(page.includes('nameOf(c.vault)'), 'a claim names its vault as the Market does');

// What the visitor reads.
const dash = new RegExp('[' + String.fromCharCode(8211) + String.fromCharCode(8212) + ']');
const text = page
  .split('\n')
  .filter((l) => !/^\s*(import|\/\/|\*|\/\*)/.test(l))
  .join('\n');
for (const w of [...(text.match(/>[^<>{}]*[A-Za-z][^<>{}]*</g) ?? []), ...(text.match(/'[^'\n]*[a-z] [a-z][^'\n]*'/g) ?? [])]) {
  assert.ok(!/\b(Sentinel|ComplianceRegistry|claims committee|ClaimManager|NavOracle|lens)\b/i.test(w), 'an internal name is shown: ' + w);
  assert.ok(!dash.test(w), 'a dash in the copy: ' + w);
}
for (const label of ["'In vaults'", "'Vaults'", "'Portfolios on cover'", "'Claims on record'", 'Largest vaults', 'Claims record', 'Proofs', 'How to read the labels']) {
  assert.ok(page.includes(label), 'the page has ' + label);
}
assert.ok(!/Verified addresses/.test(page), 'nothing is called verified without a check');

console.log('transparency smoke: ok');

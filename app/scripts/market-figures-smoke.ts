/**
 * Figures of the Market page (I-1). Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/market-figures-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import {
  vaultStatus,
  marketTotals,
  capUsage,
  freeBufferShare,
  filterOptions,
  filterMarket,
  groupByStatus,
  whitelistedLabel,
  type MarketRow,
} from '../src/lib/market/figures.ts';

const U = (n: number) => BigInt(n) * 1_000_000n;
const row = (o: Partial<MarketRow>): MarketRow => ({
  address: '0x0000000000000000000000000000000000000001',
  name: 'V',
  status: 'live',
  tvl: U(0),
  cap: 0n,
  freeBuffer: 0n,
  bufferBps: 2000n,
  lines: [],
  jurisdictions: [],
  portfolios: 0,
  manager: '0x0000000000000000000000000000000000000000',
  dedicatedCedant: '0x0000000000000000000000000000000000000000',
  ...o,
});

// status: paused wins, an unread pause flag is unknown, no syndicate is open for curation
assert.equal(vaultStatus({ paused: true, awaitingCuration: true }), 'paused');
assert.equal(vaultStatus({ paused: null, awaitingCuration: false }), 'unknown');
assert.equal(vaultStatus({ paused: false, awaitingCuration: true }), 'curation');
assert.equal(vaultStatus({ paused: false, awaitingCuration: null }), 'unknown');
assert.equal(vaultStatus({ paused: false, awaitingCuration: false }), 'live');

// totals: a vault not read is not summed as zero; uncapped vaults are counted, not summed
{
  const t = marketTotals([
    row({ tvl: U(100), cap: U(150) }),
    row({ tvl: null, cap: null, status: 'unknown' }),
    row({ tvl: U(50), cap: 0n, status: 'curation' }),
    row({ tvl: U(300), cap: U(200) }), // above its cap: no negative capacity
  ]);
  assert.equal(t.tvl, U(450));
  assert.equal(t.read, 3);
  assert.equal(t.total, 4);
  assert.equal(t.capacityOpen, U(50));
  assert.equal(t.uncapped, 1);
  assert.equal(t.live, 2);
}
{
  const t = marketTotals([row({ tvl: null, cap: null })]);
  assert.equal(t.tvl, null);
  assert.equal(t.capacityOpen, null);
  assert.equal(marketTotals([]).tvl, null);
}
{
  // every read vault uncapped: no open capacity figure, only the count
  const t = marketTotals([row({ tvl: U(1), cap: 0n })]);
  assert.equal(t.capacityOpen, null);
  assert.equal(t.uncapped, 1);
}

// cap usage and free buffer: never NaN
assert.equal(capUsage(U(50), U(100)), 0.5);
assert.equal(capUsage(U(50), 0n), null);
assert.equal(capUsage(null, U(100)), null);
assert.equal(freeBufferShare(U(20), U(100)), 0.2);
assert.equal(freeBufferShare(0n, 0n), null);
assert.equal(freeBufferShare(null, U(100)), null);

// filter options: sorted, unique, blanks dropped
{
  const o = filterOptions([
    row({ lines: ['Property', ''], jurisdictions: ['US'] }),
    row({ lines: ['Marine', 'Property'], jurisdictions: ['DE', 'US', ''] }),
  ]);
  assert.deepEqual(o.lines, ['Marine', 'Property']);
  assert.deepEqual(o.jurisdictions, ['DE', 'US']);
}

// filtering
{
  const rows = [
    row({ name: 'A', lines: ['Property'], jurisdictions: ['US'], status: 'live' }),
    row({ name: 'B', lines: ['Marine'], jurisdictions: ['DE'], status: 'curation' }),
  ];
  assert.deepEqual(filterMarket(rows, {}).map((r) => r.name), ['A', 'B']);
  assert.deepEqual(filterMarket(rows, { line: 'Marine' }).map((r) => r.name), ['B']);
  assert.deepEqual(filterMarket(rows, { jurisdiction: 'US' }).map((r) => r.name), ['A']);
  assert.deepEqual(filterMarket(rows, { status: 'curation' }).map((r) => r.name), ['B']);
  assert.deepEqual(filterMarket(rows, { line: 'Marine', status: 'live' }), []);
}

// grouping: fixed order, empty groups dropped
{
  const g = groupByStatus([
    row({ name: 'P', status: 'paused' }),
    row({ name: 'L', status: 'live' }),
    row({ name: 'C', status: 'curation' }),
    row({ name: 'L2', status: 'live' }),
  ]);
  assert.deepEqual(g.map((x) => x.status), ['live', 'curation', 'paused']);
  assert.deepEqual(g[0].rows.map((r) => r.name), ['L', 'L2']);
  assert.deepEqual(groupByStatus([]), []);
}

// whitelisted LPs: a capped query says so
assert.equal(whitelistedLabel(12, 1000), '12');
assert.equal(whitelistedLabel(1000, 1000), '1000+');

console.log('market-figures smoke: ok');

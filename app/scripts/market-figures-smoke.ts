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
  heldByCount,
  groupByStatus,
  whitelistedLabel,
  decodeMarketRow,
  type MarketRow,
} from '../src/lib/market/figures.ts';

const U = (n: number) => BigInt(n) * 1_000_000n;
const row = (o: Partial<MarketRow>): MarketRow => ({
  address: '0x0000000000000000000000000000000000000001',
  name: 'V',
  status: 'live',
  tvl: U(0),
  entry: U(0),
  cap: 0n,
  freeBuffer: 0n,
  bufferBps: 2000n,
  lines: [],
  jurisdictions: [],
  portfolios: 0,
  manager: '0x0000000000000000000000000000000000000000',
  dedicatedCedant: '0x0000000000000000000000000000000000000000',
  expectedYield: null,
  verification: null,
  premiumReceived: null,
  premiumEarned: null,
  coverUntil: null,
  ...o,
});

// status: paused wins, an unread pause flag is unknown, no syndicate is open for curation
assert.equal(vaultStatus({ paused: true, awaitingCuration: true }), 'paused');
assert.equal(vaultStatus({ paused: null, awaitingCuration: false }), 'unknown');
assert.equal(vaultStatus({ paused: false, awaitingCuration: true }), 'curation');
assert.equal(vaultStatus({ paused: false, awaitingCuration: null }), 'unknown');
assert.equal(vaultStatus({ paused: false, awaitingCuration: false }), 'live');

// totals: a vault not read is not summed as zero; uncapped vaults are counted, not summed;
// open capacity is measured as the contract does (cap minus entry assets) and leaves paused vaults out
{
  const t = marketTotals([
    row({ tvl: U(100), entry: U(100), cap: U(150) }),
    row({ tvl: null, entry: null, cap: null, status: 'unknown' }),
    row({ tvl: U(50), entry: U(50), cap: 0n, status: 'curation' }),
    row({ tvl: U(300), entry: U(300), cap: U(200) }), // above its cap: no negative capacity
  ]);
  assert.equal(t.tvl, U(450));
  assert.equal(t.read, 3);
  assert.equal(t.total, 4);
  assert.equal(t.capacityOpen, U(50));
  assert.equal(t.uncapped, 1);
  assert.equal(t.capUnread, 0);
  assert.equal(t.live, 2);
}
{
  // a claim reserve counts against the cap: entry assets, not totalAssets
  const t = marketTotals([row({ tvl: U(80), entry: U(100), cap: U(150) })]);
  assert.equal(t.capacityOpen, U(50));
  // a paused vault takes no deposit: its room is not open capacity
  const p = marketTotals([row({ tvl: U(10), entry: U(10), cap: U(100), status: 'paused' }), row({ tvl: U(10), entry: U(10), cap: U(30) })]);
  assert.equal(p.capacityOpen, U(20));
  // TVL read but the cap or the entry assets not: counted as unread, not skipped silently
  const u = marketTotals([row({ tvl: U(10), entry: null, cap: U(100) }), row({ tvl: U(10), entry: U(10), cap: null })]);
  assert.equal(u.capUnread, 2);
  assert.equal(u.capacityOpen, null);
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

// a book not read gives no options and matches no line or jurisdiction filter
{
  const rows = [row({ name: 'N', lines: null, jurisdictions: null }), row({ name: 'A', lines: ['Property'], jurisdictions: ['US'] })];
  assert.deepEqual(filterOptions(rows).lines, ['Property']);
  assert.deepEqual(filterMarket(rows, { line: 'Property' }).map((r) => r.name), ['A']);
  assert.deepEqual(filterMarket(rows, {}).map((r) => r.name), ['N', 'A']);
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

// decoding the reads of one vault: what failed is null ("not read"), never a claim
{
  const V = '0x00000000000000000000000000000000000000aa' as const;
  const M = '0x00000000000000000000000000000000000000bb' as const;
  const Z = '0x0000000000000000000000000000000000000000' as const;
  const book = new Map([
    [1n, { lineOfBusiness: 'Property', jurisdiction: 'US' }],
    [2n, { lineOfBusiness: 'Marine', jurisdiction: 'DE' }],
  ]);
  const base = {
    address: V,
    info: ['Core', M, U(100), U(100), 1n, 2000n, 0n, U(20), U(0), 2n] as readonly unknown[],
    accounting: [U(100), 0n, 0n, 0n, U(0), U(20), U(80), U(500)] as readonly bigint[],
    entry: U(100),
    awaitingCuration: false,
    dedicatedCedant: Z,
    paused: false,
    allocated: [1n, 2n] as readonly bigint[],
    lineAmounts: new Map<bigint, bigint | null>([[1n, U(10)], [2n, 0n]]),
    portfolios: book,
  };
  const ok = decodeMarketRow(base);
  assert.equal(ok.name, 'Core');
  assert.equal(ok.manager, M);
  assert.equal(ok.tvl, U(100));
  assert.equal(ok.entry, U(100));
  assert.equal(ok.cap, U(500));
  assert.equal(ok.freeBuffer, U(20));
  assert.equal(ok.portfolios, 1);
  assert.deepEqual(ok.lines, ['Property']);
  assert.deepEqual(ok.jurisdictions, ['US']);
  assert.equal(ok.status, 'live');

  // getVaultInfo failed: no syndicate claim, no TVL
  const noInfo = decodeMarketRow({ ...base, info: null });
  assert.equal(noInfo.manager, null);
  assert.equal(noInfo.tvl, null);
  assert.equal(noInfo.bufferBps, null);
  // dedicatedCedant failed: not read, not "shared"
  assert.equal(decodeMarketRow({ ...base, dedicatedCedant: null }).dedicatedCedant, null);
  // the allocated ids failed: no count, no book
  const noIds = decodeMarketRow({ ...base, allocated: null });
  assert.equal(noIds.portfolios, null);
  assert.equal(noIds.lines, null);
  // one line read failed: the count and the book are not read
  const noLine = decodeMarketRow({ ...base, lineAmounts: new Map([[1n, U(10)], [2n, null]]) });
  assert.equal(noLine.portfolios, null);
  assert.equal(noLine.lines, null);
  // a held portfolio whose descriptors are not loaded: the book is not read, the count is
  const noDesc = decodeMarketRow({ ...base, portfolios: new Map() });
  assert.equal(noDesc.portfolios, 1);
  assert.equal(noDesc.lines, null);
  assert.equal(noDesc.jurisdictions, null);
  // accounting failed: cap and buffer not read
  const noAcc = decodeMarketRow({ ...base, accounting: null });
  assert.equal(noAcc.cap, null);
  assert.equal(noAcc.freeBuffer, null);
}

// Search, sort and "held by".
{
  const mk = (name: string, address: string, tvl: bigint | null, freeBuffer: bigint | null) =>
    ({ address, name, status: 'live', tvl, entry: null, cap: null, freeBuffer, bufferBps: null, lines: [], jurisdictions: [], portfolios: 0, manager: null, dedicatedCedant: null, expectedYield: null, verification: null, premiumReceived: null, premiumEarned: null, coverUntil: null }) as MarketRow;
  const rs = [mk('Beta', '0xb', 5n, 9n), mk('Alpha', '0xa', null, 1n), mk('Gamma', '0xc', 7n, null)];
  assert.deepEqual(filterMarket(rs, {}).map((r) => r.name), ['Gamma', 'Beta', 'Alpha'], 'TVL first, unread last');
  assert.deepEqual(filterMarket(rs, { sort: 'name' }).map((r) => r.name), ['Alpha', 'Beta', 'Gamma']);
  assert.deepEqual(filterMarket(rs, { sort: 'buffer' }).map((r) => r.name), ['Beta', 'Alpha', 'Gamma']);
  assert.deepEqual(filterMarket(rs, { q: 'alp' }).map((r) => r.name), ['Alpha']);
  assert.deepEqual(filterMarket(rs, { q: '0XC' }).map((r) => r.name), ['Gamma'], 'address search ignores case');
  const hb = heldByCount([{ heldVaults: ['0xA', '0xb'] }, { heldVaults: ['0xa'] }, { heldVaults: null }]);
  assert.equal(hb.get('0xa'), 2);
  assert.equal(hb.get('0xb'), 1);
}

// expected yield and how claims are decided, from the market's own reads
{
  const V = '0x00000000000000000000000000000000000000aa' as const;
  const M = '0x00000000000000000000000000000000000000bb' as const;
  const NOW = 1_800_000_000;
  const YEAR = 365 * 86_400;
  const reads = {
    address: V,
    info: ['Core', M, U(1000), U(1000), 1n, 2000n, 0n, U(20), U(0), 2n] as readonly unknown[],
    // 50 of unearned premium on 1000 of capital, half a year left: 10% a year
    accounting: [U(1000), U(50), 0n, 0n, U(0), U(20), U(80), U(500)] as readonly bigint[],
    entry: U(1000),
    awaitingCuration: false,
    dedicatedCedant: '0x0000000000000000000000000000000000000000' as const,
    paused: false,
    allocated: [1n, 2n] as readonly bigint[],
    lineAmounts: new Map<bigint, bigint | null>([[1n, U(400)], [2n, 0n]]),
    premiums: new Map<bigint, bigint | null>([[1n, U(100)], [2n, 0n]]),
    parametric: new Map<bigint, boolean | null>([[1n, true], [2n, false]]),
    now: NOW,
    portfolios: new Map([
      [1n, { lineOfBusiness: 'Property', jurisdiction: 'US', inception: NOW - YEAR / 2, expiry: NOW + YEAR / 2 }],
      [2n, { lineOfBusiness: 'Marine', jurisdiction: 'DE', inception: NOW, expiry: NOW + YEAR }],
    ]),
  };
  const row = decodeMarketRow(reads);
  assert.ok(row.expectedYield !== null && Math.abs(row.expectedYield - 0.1) < 1e-6, `expected 10%, got ${row.expectedYield}`);
  assert.deepEqual(row.verification, ['parametric'], 'only portfolios with a line count');
  assert.deepEqual(filterMarket([row], { yield: '10to20' }).length, 1);
  assert.deepEqual(filterMarket([row], { yield: '5to10' }).length, 0, 'the upper bound is exclusive');
  assert.deepEqual(filterMarket([row], { verification: 'parametric' }).length, 1);
  assert.deepEqual(filterMarket([row], { verification: 'assessed' }).length, 0);

  // a read that failed leaves the figure unread, and an unread figure matches no band
  const noPremium = decodeMarketRow({ ...reads, premiums: new Map<bigint, bigint | null>([[1n, null], [2n, 0n]]) });
  assert.equal(noPremium.expectedYield, null);
  assert.equal(filterMarket([noPremium], { yield: 'lt5' }).length, 0);
  assert.equal(decodeMarketRow({ ...reads, parametric: new Map<bigint, boolean | null>([[1n, null]]) }).verification, null);
  const bare = decodeMarketRow({ ...reads, premiums: undefined, parametric: undefined });
  assert.equal(bare.expectedYield, null);
  assert.equal(bare.verification, null);
  // both kinds, and no premium at all is a yield of zero, not unread
  assert.deepEqual(decodeMarketRow({ ...reads, lineAmounts: new Map<bigint, bigint | null>([[1n, U(400)], [2n, U(1)]]) }).verification, ['assessed', 'parametric']);
  assert.equal(decodeMarketRow({ ...reads, premiums: new Map<bigint, bigint | null>([[1n, 0n], [2n, 0n]]), accounting: [U(1000), 0n, 0n, 0n, U(0), U(20), U(80), U(500)] }).expectedYield, 0);
}

console.log('market-figures smoke: ok');

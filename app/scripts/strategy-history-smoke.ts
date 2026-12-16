/**
 * Strategy value over time and its track record. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/strategy-history-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { MIN_DAYS_FOR_APY, isNew, lastRepricing, navSeries, pricePerShare, signedPct, trackRecord, type RawStrategyHistory } from '../src/lib/strategy/history.ts';

const E18 = 10n ** 18n;
const usdc = (n: number) => String(Math.round(n * 1e6));
const shares = (n: number) => String(BigInt(n) * E18);
const near = (a: number, b: number, m?: string) => assert.ok(Math.abs(a - b) < 1e-9, `${m ?? ''} ${a} vs ${b}`);

const real = pricePerShare(618_543_712_268n, 600_049_986_465_994_541_066_684n)!;
assert.equal(real.toFixed(6), '1.030820', 'a point read on Base Sepolia: the contract converts one nbST to 1.030820');
assert.equal(pricePerShare(5n, 0n), null, 'no nbST, no price');

const raw: RawStrategyHistory = {
  id: '0xa',
  publishedAt: '900',
  flows: [{ timestamp: '1000', assets: usdc(100), shares: shares(100) }],
  // newest first, as the indexer answers; the day's point is also the hour's point
  navDays: [{ timestamp: '90000', totalAssets: usdc(110), totalSupply: shares(100) }],
  navPoints: [
    { timestamp: '90000', totalAssets: usdc(110), totalSupply: shares(100) },
    { timestamp: '5000', totalAssets: usdc(102), totalSupply: shares(100) },
  ],
};
const s = navSeries(raw, { t: 95_000, nav: 99_000_000n, supply: 100n * E18 });
assert.deepEqual(s.map((p) => p.t), [1000, 5000, 90_000, 95_000], 'sorted, no duplicate, live last');
assert.deepEqual(s.map((p) => p.v), [1, 1.02, 1.1, 0.99]);
assert.equal(navSeries(raw, { t: 80_000, nav: 1n, supply: E18 }).length, 3, 'a live read older than the index is dropped');
assert.equal(navSeries(raw, { t: 95_000, nav: 0n, supply: 0n }).length, 3, 'nothing issued: no live point');
assert.deepEqual(navSeries(undefined, null), []);

const tr = trackRecord(s)!;
near(tr.sinceStart, -0.01);
near(tr.maxDrawdown, 0.99 / 1.1 - 1, 'fall from the peak, not from the start');
assert.equal(tr.apy, null, 'one day is never annualised');
assert.equal(trackRecord(s.slice(0, 1)), null);

const D = 86_400;
assert.equal(trackRecord([{ t: 0, v: 1 }, { t: MIN_DAYS_FOR_APY * D - 1, v: 1.01 }])!.apy, null, 'a second short');
near(trackRecord([{ t: 0, v: 1 }, { t: 365 * D, v: 1.08 }])!.apy!, 0.08, 'a year is its own rate');
near(trackRecord([{ t: 0, v: 1 }, { t: 73 * D, v: 1.02 }])!.apy!, 1.02 ** 5 - 1, 'compounded');
assert.equal(trackRecord([{ t: 0, v: 1 }, { t: D, v: 1.1 }])!.maxDrawdown, 0);

assert.equal(signedPct(0.0308), '+3.08%');
assert.equal(signedPct(-0.01), '-1.00%');
assert.equal(signedPct(0), '0.00%');
assert.equal(signedPct(0.00001), '<+0.01%');
assert.equal(signedPct(-0.00001), '>-0.01%');

// NEW: 14 days from the publication
assert.equal(isNew(raw, 900 + 14 * D - 1), true);
assert.equal(isNew(raw, 900 + 14 * D), false);
assert.equal(isNew({ ...raw, publishedAt: null }, 1000), false, 'a draft is not new');
assert.equal(isNew(raw, 0), false, 'no clock yet');

// RE-PRICED: a jump between two hourly reads
const hours = (values: number[], step = 3600): RawStrategyHistory => ({
  id: '0xb',
  publishedAt: '0',
  navDays: [],
  flows: [{ timestamp: '1', assets: usdc(50), shares: shares(100) }],
  navPoints: values.map((v, i) => ({ timestamp: String((i + 1) * step), totalAssets: usdc(v * 100), totalSupply: shares(100) })).reverse(),
});
const drop = lastRepricing(hours([1, 1.0004, 0.8826, 0.8827]), 5 * 3600)!;
assert.equal(drop.t, 3 * 3600, 'when the new value was read');
near(drop.change, 0.8826 / 1.0004 - 1);
assert.ok(lastRepricing(hours([1, 1.06]), 3 * 3600)!.change > 0, 'upwards too');
assert.equal(lastRepricing(hours([1, 1.02, 1.04, 1.06, 1.08]), 6 * 3600), null, 'steady growth is not a jump');
assert.equal(lastRepricing(hours([1, 1.01]), 3 * 3600), null, 'the opening price is not compared');
assert.equal(lastRepricing(hours([1, 0.8], 3 * 3600), 7 * 3600), null, 'three hours apart is not an hour');
assert.equal(lastRepricing(hours([1, 0.8]), 2 * 3600 + 7 * D + 1), null, 'older than seven days');
assert.ok(lastRepricing(hours([1, 0.8]), 2 * 3600 + 7 * D));
assert.equal(lastRepricing(undefined, 1000), null);

console.log('strategy-history-smoke: PASS');

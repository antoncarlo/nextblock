/**
 * The figures of the Portfolio page: gain, annualised return, borrow health, queue fill,
 * request status, KYC notice and the share-price series. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/portfolio-figures-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import {
  strategyExposureShares,
  throughStrategy,
  annualisedReturn,
  estimatedFill,
  gainSinceFirstDeposit,
  healthFactor,
  kycNotice,
  requestStatus,
  sharePriceSeries,
  lookThrough,
  type Flow,
} from '../src/lib/portfolio/figures.ts';
import { canBatchAtomically } from '../src/lib/portfolio/batch.ts';
import { decodePositions } from '../src/lib/portfolio/positions.ts';
import { historyUsable, portfolioTotal, requestsEmptyMessage } from '../src/lib/portfolio/figures.ts';
import { averageSettlementWait, booksShare, holdingsValueSeries, waitText } from '../src/lib/portfolio/figures.ts';

const U = (n: number) => BigInt(n) * 1_000_000n;
const DAY = 86_400;
const T0 = 1_800_000_000;

// --- nothing yet: no figure, never a zero gain ---
assert.equal(gainSinceFirstDeposit([], 0n), null);
assert.equal(annualisedReturn([], 0n, T0), null);

// --- gain: queue payments count as returned, once ---
{
  const flows: Flow[] = [
    { kind: 'deposit', assets: U(100), timestamp: T0 },
    { kind: 'queuePaid', assets: U(40), timestamp: T0 + 10 * DAY },
  ];
  const g = gainSinceFirstDeposit(flows, U(70));
  assert.ok(g);
  assert.equal(g.gain, U(10));
  assert.equal(g.deposited, U(100));
  assert.equal(g.returned, U(40));
}
{
  const flows: Flow[] = [
    { kind: 'deposit', assets: U(100), timestamp: T0 },
    { kind: 'withdraw', assets: U(10), timestamp: T0 + DAY },
    { kind: 'pastPremium', assets: U(2), timestamp: T0 + 2 * DAY },
  ];
  const g = gainSinceFirstDeposit(flows, U(95));
  assert.ok(g);
  assert.equal(g.returned, U(12));
  assert.equal(g.gain, U(7));
}

// --- annualised return: only after 30 days ---
{
  const flows: Flow[] = [{ kind: 'deposit', assets: U(100), timestamp: T0 }];
  assert.equal(annualisedReturn(flows, U(110), T0 + 20 * DAY), null);
  const r = annualisedReturn(flows, U(110), T0 + 365 * DAY);
  assert.ok(r !== null && Math.abs(r - 0.1) < 0.001, `expected ~0.10, got ${r}`);
}

// --- borrow health ---
assert.deepEqual(healthFactor(null, U(10), 8000n), { kind: 'noPrice' });
assert.deepEqual(healthFactor(U(100), 0n, 8000n), { kind: 'noDebt' });
{
  const h = healthFactor(U(100), U(40), 8000n);
  assert.equal(h.kind, 'value');
  assert.ok(h.kind === 'value' && Math.abs(h.hf - 2) < 1e-9);
}

// --- estimated fill of the queue ---
assert.equal(estimatedFill(U(50), 100n * 10n ** 6n, 1_000_000n, 10n ** 6n), 0.5);
assert.equal(estimatedFill(U(500), 100n * 10n ** 6n, 1_000_000n, 10n ** 6n), 1);
assert.equal(estimatedFill(U(50), 0n, 1_000_000n, 10n ** 6n), null);

// --- request status ---
assert.equal(requestStatus({ settled: false, claimed: false, sharesRequested: 10n, sharesReturned: 0n }), 'Queued');
assert.equal(requestStatus({ settled: true, claimed: false, sharesRequested: 10n, sharesReturned: 0n }), 'Claimable');
assert.equal(requestStatus({ settled: true, claimed: true, sharesRequested: 10n, sharesReturned: 5n }), 'Partial');
assert.equal(requestStatus({ settled: true, claimed: true, sharesRequested: 10n, sharesReturned: 0n }), 'Claimed');

// --- KYC notice ---
assert.equal(kycNotice(0, T0), 'none');
assert.equal(kycNotice(T0 + 10 * DAY, T0), 'soon');
assert.equal(kycNotice(T0 - 1, T0), 'expired');
assert.equal(kycNotice(T0 + 60 * DAY, T0), 'ok');

// --- share price series: one point per event plus today ---
{
  const s = sharePriceSeries(
    [
      { timestamp: T0 + DAY, assets: U(105), shares: 100n * 10n ** 6n },
      { timestamp: T0, assets: U(100), shares: 100n * 10n ** 6n },
    ],
    T0 + 3 * DAY,
    1_070_000n,
    10n ** 6n,
  );
  assert.equal(s.length, 3);
  assert.ok(s[0].t < s[1].t && s[1].t < s[2].t, 'ascending in time');
  assert.equal(s[0].price, 1);
  assert.equal(s[2].price, 1.07);
}
// an event with zero shares cannot give a price: it is skipped, not shown as zero
{
  const s = sharePriceSeries([{ timestamp: T0, assets: U(1), shares: 0n }], T0 + DAY, 1_000_000n, 10n ** 6n);
  assert.equal(s.length, 1);
}

// --- look-through: the wallet's share of each vault's lines, grouped ---
{
  const holdings = [
    {
      vault: 'Vault A',
      shares: 25n,
      totalSupply: 100n,
      lines: [
        { line: U(400), lineOfBusiness: 'Property CAT', jurisdiction: 'EU', cedant: '0xc1' },
        { line: U(200), lineOfBusiness: 'Marine', jurisdiction: 'UK', cedant: '0xc2' },
      ],
    },
    { vault: 'Vault B', shares: 0n, totalSupply: 100n, lines: [{ line: U(999), lineOfBusiness: 'Cyber', jurisdiction: 'US', cedant: '0xc3' }] },
    { vault: 'Vault C', shares: 10n, totalSupply: 0n, lines: [{ line: U(5), lineOfBusiness: 'Cyber', jurisdiction: 'US', cedant: '0xc3' }] },
  ];
  const byLine = lookThrough(holdings, 'lineOfBusiness');
  assert.deepEqual(byLine, [
    { label: 'Property CAT', value: U(100) },
    { label: 'Marine', value: U(50) },
  ], 'pro-rata share of each line, largest first; nothing from a vault not held or with no supply');
  assert.deepEqual(lookThrough(holdings, 'vault'), [{ label: 'Vault A', value: U(150) }]);
  assert.deepEqual(lookThrough([], 'cedant'), []);
}

// --- one signature for approve + request: only when the wallet says it can, on this chain ---
assert.equal(canBatchAtomically(undefined, 84532), false);
assert.equal(canBatchAtomically({}, 84532), false);
assert.equal(canBatchAtomically({ 84532: { atomic: { status: 'supported' } } }, 84532), true);
assert.equal(canBatchAtomically({ 84532: { atomic: { status: 'ready' } } }, 84532), true);
assert.equal(canBatchAtomically({ 84532: { atomic: { status: 'unsupported' } } }, 84532), false);
assert.equal(canBatchAtomically({ 8453: { atomic: { status: 'supported' } } }, 84532), false, 'another chain does not count');
assert.equal(canBatchAtomically({ 84532: { atomicBatch: { supported: true } } }, 84532), true, 'the earlier form of the capability');

// --- review fixes (2026-12-10) ---
// #1 a held share is worth what the vault says, never zero
{
  const ok = (result: unknown) => ({ status: 'success' as const, result });
  const [p] = decodePositions(['0x57dC0c76Ac17949B482E5A729DaEebC36e72ACE2'], [
    ok('Balanced'), ok('nbUSDC-BAL'), ok(100n * 10n ** 18n), ok(40n * 10n ** 18n), ok(U(102)),
  ]);
  assert.equal(p.valueUsdc, U(102), 'value is convertToAssets of the balance');
  assert.equal(p.instantRedeemable, 40n * 10n ** 18n);
  assert.equal(p.unreadable, false);
  const [q] = decodePositions(['0x57dC0c76Ac17949B482E5A729DaEebC36e72ACE2'], [
    ok('Balanced'), ok('x'), { status: 'failure' as const }, ok(0n), ok(0n),
  ]);
  assert.equal(q.unreadable, true, 'a failed balance read is unknown, not empty');
}
// #2 a stale indexer gives no gain
assert.equal(historyUsable('ready', false), true);
assert.equal(historyUsable('ready', true), false);
assert.equal(historyUsable('unavailable', false), false);
// #3 shares posted as collateral still belong to the investor
assert.deepEqual(portfolioTotal({ held: [U(100)], inQueue: U(5), collateralShares: 0n, collateralValue: null }), { total: U(105), complete: true });
assert.deepEqual(portfolioTotal({ held: [U(50)], inQueue: 0n, collateralShares: 10n, collateralValue: U(50) }), { total: U(100), complete: true });
assert.deepEqual(portfolioTotal({ held: [U(50)], inQueue: 0n, collateralShares: 10n, collateralValue: null }), { total: U(50), complete: false }, 'collateral without a price: the total is incomplete');
// #4 the requests table does not claim "none" when the indexer is down
assert.match(requestsEmptyMessage('unavailable'), /indexer/i);
assert.match(requestsEmptyMessage('ready'), /No redemption request yet/);
// #5 no health factor while inputs are unknown
assert.deepEqual(healthFactor(undefined, U(10), 8000n), { kind: 'unknown' });
assert.deepEqual(healthFactor(U(100), U(40), 0n), { kind: 'unknown' }, 'an unread liquidation LTV is not 0%');

// --- look-through through strategies ---
{
  const lines = [{ line: U(1_000), lineOfBusiness: 'Marine', jurisdiction: 'US', cedant: '0xc' }];
  const base = { vaultName: 'V1', balance: 600n, requestOpen: false, settled: false, requested: 0n, returned: 0n, vaultSupply: 1_000n, lines };
  assert.equal(strategyExposureShares(base), 600n);
  assert.equal(strategyExposureShares({ ...base, requestOpen: true, requested: 100n }), 700n, 'shares in an open epoch are still at risk');
  assert.equal(strategyExposureShares({ ...base, requestOpen: true, settled: true, requested: 100n, returned: 30n }), 630n, 'a settled epoch: only the returned shares');
  // investor holds 25% of the strategy; the strategy holds 60% of the vault -> 15% of the vault's line
  const hs = throughStrategy(250n, 1_000n, 'Core', [base]);
  assert.equal(hs.length, 1);
  assert.equal(hs[0].vault, 'V1 (via Core)');
  assert.equal(hs[0].shares, 150n);
  const lt = lookThrough(hs, 'lineOfBusiness');
  assert.deepEqual(lt, [{ label: 'Marine', value: U(150) }]);
  assert.deepEqual(throughStrategy(0n, 1_000n, 'Core', [base]), [], 'no nbST, no exposure');
  assert.deepEqual(throughStrategy(250n, 0n, 'Core', [base]), [], 'empty strategy');
  assert.deepEqual(throughStrategy(250n, 1_000n, 'Core', [{ ...base, balance: 0n }]), [], 'a vault the strategy left');
  // direct and indirect exposure to one vault add up
  const direct = [{ vault: 'V1', shares: 100n, totalSupply: 1_000n, lines }];
  assert.deepEqual(lookThrough([...direct, ...hs], 'lineOfBusiness'), [{ label: 'Marine', value: U(250) }]);
}

// time from a request to the settlement of its epoch
{
  assert.equal(averageSettlementWait([]), null, 'no figure rather than zero');
  assert.equal(averageSettlementWait([{ requestedAt: T0, settledAt: 0 }]), null, 'an epoch not settled yet');
  assert.equal(averageSettlementWait([{ requestedAt: 0, settledAt: T0 }]), null, 'a request not indexed yet');
  assert.equal(averageSettlementWait([{ requestedAt: T0, settledAt: T0 + DAY }, { requestedAt: T0, settledAt: T0 + 3 * DAY }, { requestedAt: T0, settledAt: 0 }]), 2 * DAY);
  assert.equal(waitText(90), '2 min');
  assert.equal(waitText(5_400), '1.5 h');
  assert.equal(waitText(3 * DAY), '3.0 days');
}

// the value of today's holdings over time
{
  const E18 = 10n ** 18n;
  const a = { shares: 100n * E18, shareUnit: E18, points: [{ t: 10, price: 1 }, { t: 30, price: 1.1 }] };
  const b = { shares: 50n * E18, shareUnit: E18, points: [{ t: 20, price: 2 }, { t: 40, price: 2.2 }] };
  // starts where both have a price; each product at its last known price
  assert.deepEqual(holdingsValueSeries([a, b]), [
    { t: 20, v: 100 * 1 + 50 * 2 },
    { t: 30, v: 100 * 1.1 + 50 * 2 },
    { t: 40, v: 100 * 1.1 + 50 * 2.2 },
  ]);
  assert.deepEqual(holdingsValueSeries([a]), [{ t: 10, v: 100 }, { t: 30, v: 110.00000000000001 }]);
  assert.deepEqual(holdingsValueSeries([]), []);
  assert.deepEqual(holdingsValueSeries([a, { ...b, points: [] }]), [], 'a product with no price: no line rather than a partial sum');
  assert.deepEqual(holdingsValueSeries([a, { ...b, shares: 0n, points: [] }]), holdingsValueSeries([a]), 'nothing held, nothing counted');
}

// the holder's share of the vaults' books
{
  const v = { shares: 250n, totalSupply: 1_000n, premiumReceived: U(100), unearned: U(40), pendingClaims: U(8), feesOwed: U(4) };
  assert.deepEqual(booksShare([v]), { premiumEarned: U(15), premiumToEarn: U(10), reservedForClaims: U(2), feesOwed: U(1) });
  assert.deepEqual(booksShare([v, v]), { premiumEarned: U(30), premiumToEarn: U(20), reservedForClaims: U(4), feesOwed: U(2) });
  assert.deepEqual(booksShare([{ ...v, totalSupply: 0n }]), { premiumEarned: 0n, premiumToEarn: 0n, reservedForClaims: 0n, feesOwed: 0n });
  // more unearned than received (a read between two updates): earned is zero, never negative
  assert.equal(booksShare([{ ...v, unearned: U(120) }]).premiumEarned, 0n);
  // rounded down, in favour of the vault
  assert.equal(booksShare([{ ...v, shares: 1n, totalSupply: 3n, premiumReceived: 10n, unearned: 0n }]).premiumEarned, 3n);
}

console.log('portfolio-figures smoke: all checks passed');

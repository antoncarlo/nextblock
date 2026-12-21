/**
 * The pages that show what a cedant still owes say what the contract says, and
 * say nothing where the contract does not answer.
 *
 *   node --experimental-strip-types app/scripts/premium-owed-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PREMIUM_TEXT,
  SET_ASIDE_WINDOW,
  claimAfterOffset,
  coverEnded,
  daysSplit,
  firstIdToRead,
  mayKnowWhatIsOwed,
  owedSetAsides,
  poolNamed,
  premiumOwed,
  premiumStanding,
  takesPremium,
} from '../src/lib/premium/owed.ts';

const E6 = 1_000_000n;
const ZERO = '0x0000000000000000000000000000000000000000';
const POOL = '0x1111111111111111111111111111111111111111';
const VAULT = '0x2222222222222222222222222222222222222222';

// --- the standing of a portfolio: the contract's answers, or nothing ---
assert.deepEqual(premiumStanding([100_000n * E6, true, 5n * E6, 2n * E6]), {
  owed: 100_000n * E6,
  unsettled: true,
  setAside: 5n * E6,
  offset: 2n * E6,
});
assert.equal(premiumStanding(undefined), undefined, 'no reads, no standing');
assert.equal(premiumStanding([undefined, undefined, undefined, undefined]), undefined, 'an older deployment answers nothing');
assert.equal(premiumStanding([0n, undefined, 0n, 0n]), undefined, 'half an answer is not shown as paid');
assert.deepEqual(premiumStanding([0n, false, undefined, undefined]), { owed: 0n, unsettled: false, setAside: 0n, offset: 0n });

// --- who is shown what a cedant owes: the company, governance, the committee; no investor ---
const CEDANT = '0xAbCdEfabcdefABCDEFabcdefabcdefABCDEFabcd';
const LP = '0x3333333333333333333333333333333333333333';
assert.equal(mayKnowWhatIsOwed({ viewer: CEDANT.toLowerCase(), cedant: CEDANT }), true, 'the company that owes it');
assert.equal(mayKnowWhatIsOwed({ viewer: LP, cedant: CEDANT }), false, 'an investor is not told');
assert.equal(mayKnowWhatIsOwed({ viewer: undefined, cedant: CEDANT }), false, 'nobody connected');
assert.equal(mayKnowWhatIsOwed({ viewer: LP, cedant: undefined }), false);
assert.equal(mayKnowWhatIsOwed({ viewer: LP, cedant: CEDANT, isOwner: true }), true, 'governance');
assert.equal(mayKnowWhatIsOwed({ viewer: LP, cedant: CEDANT, isCommittee: true }), true, 'the committee that decides the claim');

// --- the rule the contract applies, held against the page ---
assert.equal(premiumOwed(120_000n * E6, 20_000n * E6), 100_000n * E6);
assert.equal(premiumOwed(120_000n * E6, 120_000n * E6), 0n);
assert.equal(premiumOwed(120_000n * E6, 130_000n * E6), 0n, 'never below zero');

// --- a claim paid to a cedant that owes ---
assert.deepEqual(claimAfterOffset(30_000n * E6, 30_000n * E6), { kept: 30_000n * E6, paid: 0n });
assert.deepEqual(claimAfterOffset(30_000n * E6, 10_000n * E6), { kept: 10_000n * E6, paid: 20_000n * E6 });
assert.deepEqual(claimAfterOffset(30_000n * E6, 0n), { kept: 0n, paid: 30_000n * E6 });
assert.deepEqual(claimAfterOffset(30_000n * E6, 99_000n * E6), { kept: 30_000n * E6, paid: 0n }, 'never more than the claim');

// --- which portfolios can be paid ---
assert.equal(poolNamed(POOL), true);
assert.equal(poolNamed(ZERO), false);
assert.equal(poolNamed(undefined), false);
assert.equal(poolNamed('0x12'), false);
assert.equal(takesPremium(2, false), true, 'approved');
assert.equal(takesPremium(3, false), true, 'active');
assert.equal(takesPremium(5, true), true, 'expired, where a pool is named');
assert.equal(takesPremium(5, false), false, 'expired, on a deployment with no pool');
assert.equal(takesPremium(4, true), false, 'paused');
assert.equal(takesPremium(6, true), false, 'rejected');
assert.equal(takesPremium(0, true), false, 'submitted');
assert.equal(coverEnded(1_000n, 999n), false);
assert.equal(coverEnded(1_000n, 1_000n), true);

// --- the division by days ---
assert.deepEqual(daysSplit([40n, 60n]), { past: 40n, future: 60n });
assert.equal(daysSplit(undefined), undefined);
assert.equal(daysSplit([40n]), undefined);
assert.equal(daysSplit(['40', 60n]), undefined);

// --- what the pool owes an address ---
const aside = { vault: VAULT, from: 100, to: 200, portfolioId: 7n, amount: 1_000n * E6, paid: 0n };
const list = owedSetAsides(40n, [aside, 250n * E6, aside, 0n, undefined, 5n, aside, undefined, { ...aside, portfolioId: 8n }, 1n]);
assert.equal(list.length, 2, 'owed nothing, a failed read and a missing amount are left out');
assert.deepEqual(list[0], { id: 40n, vault: VAULT, portfolioId: 7n, from: 100n, to: 200n, amount: 1_000n * E6, paid: 0n, owed: 250n * E6 });
assert.equal(list[1].id, 44n, 'the id follows the position of the read');
assert.equal(list[1].portfolioId, 8n);
assert.deepEqual(owedSetAsides(0n, undefined), []);
assert.equal(firstIdToRead(0n), 0n);
assert.equal(firstIdToRead(SET_ASIDE_WINDOW), 0n);
assert.equal(firstIdToRead(SET_ASIDE_WINDOW + 3n), 3n, 'the latest amounts are the ones asked about');

// --- the pages use the contract's answers and the receipt's status ---
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const pool = read('../src/components/portfolio/PastPremiumPanel.tsx');
assert.ok(pool.includes("functionName: 'owedTo'"), 'what is owed is read from the pool');
assert.ok(pool.includes('useTxOutcome'), 'a payment is confirmed by the receipt status');
assert.ok(pool.includes('outcome.reverted'), 'a refused payment is said');
assert.ok(!/isSuccess/.test(pool), 'a fetched receipt is not a successful transaction');
const route = read('../src/components/portfolio/PremiumRoutePanel.tsx');
assert.ok(route.includes("functionName: 'previewDays'"), 'the division by days is read from the contract');
assert.ok(route.includes('takesPremium('), 'an expired portfolio can be paid where a pool is named');
const claims = read('../src/components/claims/ClaimLifecyclePanel.tsx');
assert.ok(claims.includes("functionName: 'claimOffset'"), 'what a claim keeps is read from the contract');
const hook = read('../src/hooks/usePremiumStanding.ts');
assert.ok(hook.includes('allowFailure: true'), 'a deployment without the views does not break the page');
assert.ok(PREMIUM_TEXT.unsettled.length > 0 && PREMIUM_TEXT.afterTheEnd.length > 0 && PREMIUM_TEXT.offsetNote.length > 0);

// The investor's pages never ask what a cedant owes; the pages that do, ask who is looking first.
for (const page of ['../src/app/app/portfolio/page.tsx', '../src/components/portfolio/PastPremiumPanel.tsx']) {
  const src = read(page);
  assert.ok(!/usePremiumStanding\(|'premiumOwed'|'isUnsettled'|'claimOffset'/.test(src), page + ' says nothing of premium owed');
}
for (const src of [route, claims, read('../src/app/app/syndicates/portfolios/[id]/page.tsx')]) {
  assert.ok(src.includes('mayKnowWhatIsOwed('), 'what is owed is shown only to who may know');
}

console.log('premium-owed smoke: ok');

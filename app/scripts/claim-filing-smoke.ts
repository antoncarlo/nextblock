/**
 * The claim form's reading of the filing rule agrees with ClaimManager: the same cases as
 * contracts/test/ClaimFilingDeadline.t.sol, so the form never promises what the contract
 * will refuse, nor refuses what it would accept.
 *
 *   node --experimental-strip-types app/scripts/claim-filing-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { describeFiling, filingDeadline, judgeFiling, lossTimeFromInput } from '../src/lib/claims/filing.ts';

const DAY = 86_400n;
const inception = 1_800_000_000n;
const expiry = inception + 365n * DAY;
const filingPeriod = 15n * DAY;
const judge = (lossTime: bigint, now: bigint) => judgeFiling({ lossTime, now, inception, expiry, filingPeriod });

// --- while the cover is in force a loss can be claimed, however long ago it happened ---
assert.deepEqual(judge(inception + 10n * DAY, inception + 200n * DAY), { inTime: true, deadline: expiry });
// the cover expires at midnight: a claim filed at midnight is in time
assert.equal(judge(inception + 10n * DAY, expiry).inTime, true);

// --- after expiry an old loss is out of time ---
assert.deepEqual(judge(inception + 10n * DAY, expiry + 1n), { inTime: false, reason: 'too-late', deadline: expiry });
assert.deepEqual(judge(expiry - 30n * DAY, expiry + 400n * DAY), { inTime: false, reason: 'too-late', deadline: expiry });

// --- a recent loss has fifteen days from its date, and not a second more ---
{
  const lossTime = expiry - 2n * DAY;
  const deadline = lossTime + filingPeriod;
  assert.equal(deadline, expiry + 13n * DAY);
  assert.deepEqual(judge(lossTime, deadline), { inTime: true, deadline });
  assert.deepEqual(judge(lossTime, deadline + 1n), { inTime: false, reason: 'too-late', deadline });
}
// a loss in the last instant of the cover has the whole period
assert.equal(judge(expiry, expiry + 15n * DAY).inTime, true);
assert.equal(judge(expiry, expiry + 15n * DAY + 1n).inTime, false);

// --- the loss falls within the cover, and not in the future ---
assert.deepEqual(judge(inception - 1n, inception + 100n * DAY), { inTime: false, reason: 'before-cover' });
assert.deepEqual(judge(expiry + 1n, expiry + 5n * DAY), { inTime: false, reason: 'after-cover' });
assert.deepEqual(judge(inception + 101n * DAY, inception + 100n * DAY), { inTime: false, reason: 'in-the-future' });
assert.equal(judge(inception, inception + DAY).inTime, true, 'the first instant of the cover is within it');
assert.equal(judge(expiry, expiry + 5n * DAY).inTime, true, 'the last instant of the cover is within it');

// --- the deadline is the later of the end of the cover and the loss plus the period ---
assert.equal(filingDeadline(inception, expiry, filingPeriod), expiry);
assert.equal(filingDeadline(expiry - DAY, expiry, filingPeriod), expiry + 14n * DAY);

// --- every verdict is said in words, with the date where there is one ---
const date = (t: bigint) => `day ${(t - inception) / DAY}`;
assert.match(describeFiling(judge(inception + 10n * DAY, inception + 200n * DAY), date, 15), /In time.*day 365/);
assert.match(describeFiling(judge(inception + 10n * DAY, expiry + 1n), date, 15), /Out of time.*15 days.*day 365/);
assert.match(describeFiling(judge(inception - 1n, inception + DAY), date, 15), /before the cover began/);
assert.match(describeFiling(judge(expiry + 1n, expiry + DAY), date, 15), /after the cover ended/);
assert.match(describeFiling(judge(inception + 2n * DAY, inception + DAY), date, 15), /in the future/);

// --- the form's field: a local date and time becomes unix seconds, an empty field nothing ---
assert.equal(lossTimeFromInput(''), null);
assert.equal(lossTimeFromInput('not a date'), null);
assert.equal(lossTimeFromInput('2026-11-30T10:30'), BigInt(Math.floor(new Date('2026-11-30T10:30').getTime() / 1000)));

console.log('claim-filing smoke: ok');

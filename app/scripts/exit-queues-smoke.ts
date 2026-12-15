/**
 * Exit queues across vaults and strategies, and the strategies' own exits. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/exit-queues-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import {
  exitPosition,
  lastEpochToRead,
  queueStanding,
  parseOpenStrategyExits,
  parseStrategyExitEvents,
  strategyShareOfEpoch,
  type QueueReads,
} from '../src/lib/portfolio/queues.ts';

const base: QueueReads = {
  currentEpochId: 5n,
  lastEpoch: null,
  requestedNow: 0n,
  requestedLast: 0n,
  lastSettled: false,
  lastClaimed: false,
  previewAssets: 0n,
  previewShares: 0n,
};

// lastEpochToRead
assert.equal(lastEpochToRead(5n, 3n), 3n);
assert.equal(lastEpochToRead(5n, 5n), null, 'the current epoch is read as requestedNow');
assert.equal(lastEpochToRead(5n, null), 4n, 'an earlier queue falls back to the epoch before');
assert.equal(lastEpochToRead(0n, null), null);

// nothing asked
assert.equal(exitPosition(base).state, 'none');
// asked in the current epoch
let p = exitPosition({ ...base, requestedNow: 7n });
assert.deepEqual([p.state, p.epochId, p.shares], ['queued', 5n, 7n]);
// asked earlier, not settled yet (the keeper is late)
p = exitPosition({ ...base, lastEpoch: 3n, requestedLast: 9n });
assert.deepEqual([p.state, p.epochId, p.shares], ['queued', 3n, 9n]);
// settled, not collected
p = exitPosition({ ...base, lastEpoch: 3n, requestedLast: 9n, lastSettled: true, previewAssets: 600n, previewShares: 2n });
assert.deepEqual([p.state, p.claimableAssets, p.returnedShares], ['claimable', 600n, 2n]);
// collected: gone
assert.equal(exitPosition({ ...base, lastEpoch: 3n, requestedLast: 9n, lastSettled: true, lastClaimed: true }).state, 'none');
// a default 0 with no request in epoch 0 is not a request
assert.equal(exitPosition({ ...base, lastEpoch: 0n }).state, 'none');
// the current epoch wins over a claimable earlier one
assert.equal(exitPosition({ ...base, requestedNow: 1n, lastEpoch: 3n, requestedLast: 9n, lastSettled: true }).state, 'queued');

// strategy exits
const open = parseOpenStrategyExits([
  { strategy: { id: '0xs1', name: 'Core' }, vault: '0xV1', openEpochId: '5', openShares: '100' },
  { strategy: { id: '0xs2', name: 'Cat' }, vault: '0xv1', openEpochId: '5', openShares: '50' },
  { strategy: { id: '0xs3', name: 'Old' }, vault: '0xv1', openEpochId: '4', openShares: '10' },
  { strategy: { id: '0xs4', name: 'Bad' }, vault: '0xv1', openEpochId: null, openShares: '10' },
  { strategy: { id: '0xs5', name: 'Zero' }, vault: '0xv1', openEpochId: '5', openShares: '0' },
  null,
]);
assert.equal(open.length, 3, 'unreadable and empty rows are dropped');
assert.equal(strategyShareOfEpoch(open, '0xV1', 5n), 150n, 'vault match is case-insensitive');
assert.equal(strategyShareOfEpoch(open, '0xv1', 4n), 10n);
assert.equal(strategyShareOfEpoch(open, '0xv2', 5n), 0n);

const ev = parseStrategyExitEvents([
  { id: 'a', strategy: { id: '0xs1', name: 'Core' }, vault: '0xv1', kind: 'REDUCE_REQUEST', epochId: '5', shares: '100', assets: null, timestamp: '10', txHash: '0x1' },
  { id: 'b', strategy: { id: '0xs1', name: 'Core' }, vault: '0xv1', kind: 'REDUCE_CLAIM', epochId: '4', shares: null, assets: '90', timestamp: '20', txHash: '0x2' },
  { id: 'c', strategy: { id: '0xs1', name: 'Core' }, vault: '0xv1', kind: 'INCREASE', assets: '1', timestamp: '30', txHash: '0x3' },
  { id: 'd', strategy: { id: '0xs1', name: 'Core' }, vault: '0xv1', kind: 'REDUCE_CLAIM', timestamp: 'x', txHash: '0x4' },
]);
assert.deepEqual(ev.map((e) => e.id), ['b', 'a'], 'newest first, only Reduce, unreadable time dropped');
assert.equal(ev[0].assets, 90n);
assert.equal(ev[1].assets, null);

// queue standing: pro-rata
{
  // 100 of 400 shares asked, worth 1,000; the epoch asks 4,000 in value, the buffer holds 2,000 -> 50% -> 500
  let s = queueStanding(100n, 400n, 2_000n, 1_000n);
  assert.deepEqual(s, { epochShareBps: 2500, payableNow: 500n });
  s = queueStanding(100n, 400n, 10_000n, 1_000n);
  assert.equal(s.payableNow, 1_000n, 'a buffer larger than the epoch pays in full');
  s = queueStanding(100n, 400n, null, 1_000n);
  assert.deepEqual(s, { epochShareBps: 2500, payableNow: null }, 'no buffer read, no estimate');
  assert.deepEqual(queueStanding(0n, 400n, 2_000n, 1_000n), { epochShareBps: null, payableNow: null });
  assert.deepEqual(queueStanding(100n, 0n, 2_000n, 1_000n), { epochShareBps: null, payableNow: null });
}

console.log('exit-queues-smoke: all assertions passed');

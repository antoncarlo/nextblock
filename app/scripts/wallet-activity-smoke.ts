/**
 * The wallet's own activity, read from the protocol subgraph: rows in time order, queue
 * payments counted as money back, malformed rows dropped rather than shown as zero.
 *
 *   node --experimental-strip-types app/scripts/wallet-activity-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { parseWalletActivity } from '../src/lib/portfolio/activity.ts';

const V = '0x57dc0c76ac17949b482e5a729daeebc36e72ace2';
const raw = {
  vaultDeposits: [
    { vault: { id: V }, assets: '100000000', shares: '100000000', timestamp: '1800000000', txHash: '0xa1' },
    { vault: { id: V }, assets: 'not-a-number', shares: '1', timestamp: '1800000500', txHash: '0xbad' },
  ],
  vaultWithdrawals: [{ vault: { id: V }, assets: '10000000', shares: '9900000', timestamp: '1800000300', txHash: '0xa2' }],
  redemptionRequests: [{ epoch: { epochId: '3' }, shares: '20000000', timestamp: '1800000400', txHash: '0xa3' }],
  redemptionClaims: [{ epoch: { epochId: '3' }, assetsPaid: '40000000', sharesReturned: '0', timestamp: '1800000600', txHash: '0xa4' }],
  pastPremiumPayments: [{ amount: '2000000', timestamp: '1800000700', txHash: '0xa5' }],
};

const a = parseWalletActivity(raw);
assert.deepEqual(
  a.items.map((i) => i.kind),
  ['pastPremium', 'claim', 'request', 'withdraw', 'deposit'],
  'newest first, the malformed deposit dropped',
);
assert.equal(a.items.find((i) => i.kind === 'claim')?.epochId, 3n);
assert.equal(a.items.find((i) => i.txHash === '0xbad'), undefined);

const paid = a.flows.find((f) => f.kind === 'queuePaid');
assert.ok(paid && paid.assets === 40_000_000n, 'a queue claim is money back');
assert.equal(a.flows.filter((f) => f.kind === 'deposit').length, 1);
assert.equal(a.flows.length, 4, 'a request moves shares, not money: it is not a flow');

// an endpoint without the past-premium entity (subgraph v4) still parses
const older = parseWalletActivity({ ...raw, pastPremiumPayments: undefined });
assert.equal(older.items.filter((i) => i.kind === 'pastPremium').length, 0);

// nothing at all
const none = parseWalletActivity({});
assert.equal(none.items.length, 0);
assert.equal(none.flows.length, 0);
assert.equal(parseWalletActivity(null).items.length, 0);

console.log('wallet-activity smoke: all checks passed');

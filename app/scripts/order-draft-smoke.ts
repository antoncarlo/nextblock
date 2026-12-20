/**
 * Orders the syndicate prepared and did not send, kept in the browser. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/order-draft-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { isEmptyOrder, orderDraftKey, parseOrderDrafts, withOrderDraft, withoutOrderDraft, type OrderDraft } from '../src/lib/strategy/orderDraft.ts';

const S = '0x00000000000000000000000000000000000000AA';
const V = '0x00000000000000000000000000000000000000bb';
const key = orderDraftKey(S, V);
assert.equal(key, '0x00000000000000000000000000000000000000aa:0x00000000000000000000000000000000000000bb', 'addresses compare without case');

const d: OrderDraft = { side: 'increase', amount: '1500.5', shares: '', reason: 'above the weight, cover ends in 3 days', savedAt: 1_800_000_000_000 };
const saved = withOrderDraft({}, key, d);
assert.deepEqual(parseOrderDrafts(JSON.stringify(saved)), saved, 'a saved draft reads back unchanged');
assert.deepEqual(withoutOrderDraft(saved, key), {});
assert.deepEqual(withoutOrderDraft(saved, 'other'), saved);
// one draft per strategy and vault: saving again replaces it
assert.equal(withOrderDraft(saved, key, { ...d, amount: '2' })[key]!.amount, '2');

// what is stored is not trusted
assert.deepEqual(parseOrderDrafts(null), {});
assert.deepEqual(parseOrderDrafts('not json'), {});
assert.deepEqual(parseOrderDrafts('[]'), {});
assert.deepEqual(parseOrderDrafts(JSON.stringify({ 'not-a-key': d })), {});
assert.deepEqual(parseOrderDrafts(JSON.stringify({ [key]: { ...d, side: 'sell' } })), {});
assert.deepEqual(parseOrderDrafts(JSON.stringify({ [key]: { ...d, amount: '1e9' } })), {}, 'only plain decimals');
assert.deepEqual(parseOrderDrafts(JSON.stringify({ [key]: { ...d, savedAt: 'yesterday' } })), {});
assert.equal(parseOrderDrafts(JSON.stringify({ [key]: { ...d, reason: 'x'.repeat(900) } }))[key]!.reason.length, 500);

// a ticket with nothing typed is not saved
assert.equal(isEmptyOrder({ side: 'increase', amount: '', shares: '5' }), true);
assert.equal(isEmptyOrder({ side: 'increase', amount: '0', shares: '' }), true);
assert.equal(isEmptyOrder({ side: 'increase', amount: '10', shares: '' }), false);
assert.equal(isEmptyOrder({ side: 'reduce', amount: '10', shares: '' }), true);
assert.equal(isEmptyOrder({ side: 'reduce', amount: '', shares: '0.5' }), false);

console.log('order-draft smoke: all checks passed');

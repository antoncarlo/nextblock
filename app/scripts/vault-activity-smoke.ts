/**
 * A vault's public activity: allowlist, amounts shown only where allowed. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/vault-activity-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { parseVaultActivity, VAULT_ACTIVITY_RULES, VAULT_ACTIVITY_QUERY } from '../src/lib/vault/activity.ts';

const row = (id: string, name: string, ts: string, amount: string | null = '1000') => ({
  id, name, amount, actor: '0xa', portfolioId: '3', claimId: null, timestamp: ts, txHash: '0x' + id,
});

const out = parseVaultActivity([
  row('1', 'Deposit', '100'),
  row('2', 'ClaimOffsetAgainstPremium', '200'),
  row('3', 'ClaimPaid', '300'),
  row('4', 'PortfolioPremiumRecorded', '400', '250'),
  row('5', 'FeeForwardFailed', '500'),
  row('6', 'SomethingNew', '600'),
  row('7', 'Deposit', 'not-a-number'),
  { name: 'Deposit' },
  null,
]);

assert.deepEqual(out.map((r) => r.id), ['4', '1'], 'newest first; only allowlisted, readable rows');
assert.equal(out[0].label, 'Premium received');
assert.equal(out[0].amount, 250n);
assert.equal(out[0].portfolioId, 3n);

// The company-side figures are never in the list.
assert.equal(VAULT_ACTIVITY_RULES.ClaimOffsetAgainstPremium, undefined);
assert.equal(VAULT_ACTIVITY_RULES.ClaimPaid, undefined, 'ClaimPaid carries the gross amount: the vault-side PortfolioClaimPaid is shown instead');
for (const name of ['ClaimSubmitted', 'ClaimApproved', 'ClaimRejected', 'ClaimDisputed']) {
  assert.equal(VAULT_ACTIVITY_RULES[name].amount, false, name + ' shows no amount');
}
const claim = parseVaultActivity([row('9', 'ClaimApproved', '1')]);
assert.equal(claim[0].amount, null);

assert.ok(VAULT_ACTIVITY_QUERY.includes('where: { vault: $vault }'));
assert.ok(VAULT_ACTIVITY_QUERY.includes('_meta'));

console.log('vault-activity-smoke: all assertions passed');

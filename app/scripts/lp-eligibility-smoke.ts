/**
 * The reason an operator is shown for a wallet that cannot hold shares is the condition
 * that actually failed, so the remedy offered is the right one.
 *
 *   node --experimental-strip-types app/scripts/lp-eligibility-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { eligibilityLabel, eligibilityReason, type EligibilityFacts } from '../src/lib/compliance/eligibility.ts';

const eligible: EligibilityFacts = {
  canReceive: true,
  blocked: false,
  whitelisted: true,
  kycExpiry: 1_900_000_000n,
  jurisdictionClosed: false,
};
const refused = (over: Partial<EligibilityFacts>): EligibilityFacts => ({ ...eligible, canReceive: false, ...over });

assert.equal(eligibilityReason(eligible), 'eligible');

// A block is said first: nothing else matters while it stands.
assert.equal(eligibilityReason(refused({ blocked: true, whitelisted: false, kycExpiry: 0n })), 'blocked');
assert.equal(eligibilityReason(refused({ whitelisted: false })), 'not-whitelisted');

// Whitelisted with no KYC date: the state that cost time to diagnose once.
assert.equal(eligibilityReason(refused({ kycExpiry: 0n })), 'kyc-missing');

// Whitelisted, a KYC date on record, and the jurisdiction closed: the jurisdiction is
// what the registry is certain of. It used to be reported as an expired KYC.
assert.equal(eligibilityReason(refused({ jurisdictionClosed: true })), 'jurisdiction-closed');

// No KYC date and a closed jurisdiction: the date first, it is the operator's own step.
assert.equal(eligibilityReason(refused({ kycExpiry: 0n, jurisdictionClosed: true })), 'kyc-missing');

// Refused with everything else in order: the KYC date has lapsed.
assert.equal(eligibilityReason(refused({})), 'kyc-expired');

// A registry with no jurisdiction rule answers nothing, which reads as "not closed".
assert.equal(eligibilityReason(refused({ jurisdictionClosed: false })), 'kyc-expired');

for (const reason of ['eligible', 'blocked', 'not-whitelisted', 'kyc-missing', 'jurisdiction-closed', 'kyc-expired'] as const) {
  assert.ok(eligibilityLabel(reason).length > 0, reason);
}
assert.equal(eligibilityLabel('jurisdiction-closed'), 'jurisdiction closed');

console.log('lp-eligibility smoke: ok');

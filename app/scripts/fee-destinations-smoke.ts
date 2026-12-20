/**
 * The pages that show a fee say where it goes, and say it as the contract would:
 * to the treasury, to the Syndicate of the vault, or nowhere yet.
 *
 *   node --experimental-strip-types app/scripts/fee-destinations-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import {
  heldFeesLabel,
  managementFeeNote,
  premiumSplit,
  protocolFeeLabel,
  treasuryState,
  underwritingFeeLabel,
} from '../src/lib/fees/destinations.ts';

const ZERO = '0x0000000000000000000000000000000000000000';
const SAFE = '0x5aFE5afE5afE5afE5afE5aFe5aFe5Afe5Afe5AfE';
const SYNDICATE = '0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa';
const E6 = 1_000_000n;

// --- the treasury: named, not named, or a contract that has none ---
assert.deepEqual(treasuryState(SAFE), { kind: 'named', address: SAFE }, 'an address is a named treasury');
assert.deepEqual(treasuryState(ZERO), { kind: 'none' }, 'zero means fees are kept where they accrue');
assert.deepEqual(treasuryState(undefined), { kind: 'unknown' }, 'no answer is not a zero');
assert.deepEqual(treasuryState('not an address'), { kind: 'unknown' }, 'a malformed answer is no answer');
assert.deepEqual(treasuryState(42n), { kind: 'unknown' });

// --- the split of a premium: the portfolio's own preview when the contract has one ---
const withSyndicate = premiumSplit([17_700n * E6, 300n * E6, 2_000n * E6, SYNDICATE], [17_700n * E6, 300n * E6, 2_000n * E6]);
assert.deepEqual(withSyndicate, {
  lpQuota: 17_700n * E6,
  protocolFee: 300n * E6,
  underwritingFee: 2_000n * E6,
  syndicate: SYNDICATE,
});

// The two previews disagree exactly when the vault has no Syndicate. The portfolio's is the true one.
const noSyndicate = premiumSplit([19_700n * E6, 300n * E6, 0n, ZERO], [17_700n * E6, 300n * E6, 2_000n * E6]);
assert.deepEqual(
  noSyndicate,
  { lpQuota: 19_700n * E6, protocolFee: 300n * E6, underwritingFee: 0n, syndicate: null },
  'a vault with no Syndicate: no underwriting fee, and the providers keep that part',
);

// A deployment without the portfolio preview answers the plain one only: who is paid is not known.
const older = premiumSplit(undefined, [17_700n * E6, 300n * E6, 2_000n * E6]);
assert.deepEqual(older, {
  lpQuota: 17_700n * E6,
  protocolFee: 300n * E6,
  underwritingFee: 2_000n * E6,
  syndicate: undefined,
});

assert.equal(premiumSplit(undefined, undefined), undefined, 'no answer, no figures');
assert.equal(premiumSplit([1n, 2n], undefined), undefined, 'a short answer is not read as a split');
assert.equal(premiumSplit(['1', '2', '3', SYNDICATE], undefined), undefined, 'amounts that are not amounts are refused');
for (const s of [withSyndicate, noSyndicate, older]) {
  assert.ok(s);
  assert.equal(s.lpQuota + s.protocolFee + s.underwritingFee, 20_000n * E6, 'every split adds up to the premium');
}

// --- the words ---
assert.match(protocolFeeLabel(treasuryState(SAFE)), /sent to the protocol treasury/);
assert.match(protocolFeeLabel(treasuryState(ZERO)), /held by the distributor/);
assert.equal(protocolFeeLabel(treasuryState(undefined)), 'Protocol fee', 'nothing is claimed about where it goes');

assert.match(underwritingFeeLabel(withSyndicate), /sent to the Syndicate of the vault/);
assert.match(underwritingFeeLabel(noSyndicate), /none/);
assert.match(underwritingFeeLabel(noSyndicate), /no Syndicate/);
assert.equal(underwritingFeeLabel(older), 'Underwriting fee');

assert.match(managementFeeNote(treasuryState(SAFE)), /every operation of the vault/);
assert.match(managementFeeNote(treasuryState(ZERO)), /No treasury is named/);
assert.match(managementFeeNote(treasuryState(undefined)), /governance/);

assert.equal(heldFeesLabel(treasuryState(SAFE)), 'held in the vault, not sent yet');
assert.equal(heldFeesLabel(treasuryState(ZERO)), 'held in the vault');
assert.equal(heldFeesLabel(treasuryState(undefined)), 'booked and collectable');

// None of the texts promises a transfer the contract does not make.
for (const text of [
  protocolFeeLabel(treasuryState(ZERO)),
  protocolFeeLabel(treasuryState(undefined)),
  managementFeeNote(treasuryState(ZERO)),
  managementFeeNote(treasuryState(undefined)),
  underwritingFeeLabel(noSyndicate),
  underwritingFeeLabel(older),
]) {
  assert.doesNotMatch(text, /\bsent to\b/, `"${text}" must not say a fee is sent`);
}

// the performance fee, in words
{
  const { performanceFeeShort, performanceFeeNote } = await import('../src/lib/fees/performance.ts');
  assert.equal(performanceFeeShort({ feeBps: 1_500n, hurdleBps: 600n }), '15% over 6%');
  assert.equal(performanceFeeShort({ feeBps: 1_250n, hurdleBps: 0n }), '12.50%');
  assert.equal(performanceFeeShort({ feeBps: 0n, hurdleBps: 600n }), 'None');
  assert.equal(performanceFeeShort({ feeBps: null, hurdleBps: null }), 'None', 'a vault from before the fee charges none');
  assert.match(performanceFeeNote({ feeBps: 1_500n, hurdleBps: 600n }), /15% of the gain of a share above a 6% yearly return/);
  assert.match(performanceFeeNote({ feeBps: 1_500n, hurdleBps: 600n }), /already in the share price/);
  assert.match(performanceFeeNote({ feeBps: null, hurdleBps: null }), /created before the performance fee/);
  assert.match(performanceFeeNote({ feeBps: 0n, hurdleBps: 0n }), /no performance fee/);
}

console.log('fee-destinations-smoke: OK');

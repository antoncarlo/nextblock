/**
 * The page that writes a vault's lines reads the state of a proposal and the limits of a
 * line the way the contracts do, and parses an amount without losing a unit.
 *
 *   node --experimental-strip-types app/scripts/vault-lines-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import {
  ProposalStatus,
  describeLineRefusal,
  lineIsReleasable,
  lineRefusal,
  maxAdditionalLine,
  parseUsdcAmount,
  proposalState,
  usdcAmountText,
} from '../src/lib/vault/lines.ts';

const USDC = (n: number) => BigInt(n) * 1_000_000n;

// --- where a proposal stands ---
{
  const expiresAt = 1_800_000_000n;
  const proposed = { status: ProposalStatus.PROPOSED, expiresAt };
  assert.equal(proposalState(proposed, expiresAt - 1n), 'pending');
  assert.equal(proposalState(proposed, expiresAt), 'pending', 'executable up to its last second, as the contract allows');
  assert.equal(proposalState(proposed, expiresAt + 1n), 'lapsed', 'past its expiry it cannot be executed, marked or not');
  assert.equal(proposalState({ status: ProposalStatus.EXECUTED, expiresAt }, expiresAt + 100n), 'executed');
  assert.equal(proposalState({ status: ProposalStatus.CANCELLED, expiresAt }, 0n), 'cancelled');
  assert.equal(proposalState({ status: ProposalStatus.EXPIRED, expiresAt }, 0n), 'expired');
}

// --- what the vault would refuse ---
{
  const base = { capacity: USDC(860_000), currentLine: USDC(100_000), coverageLimit: USDC(500_000) };
  assert.equal(lineRefusal({ ...base, amount: 0n }), 'no-amount');
  assert.equal(lineRefusal({ ...base, amount: USDC(400_000) }), null, 'up to the cover, to the unit');
  assert.equal(lineRefusal({ ...base, amount: USDC(400_000) + 1n }), 'over-cover');
  assert.equal(lineRefusal({ ...base, capacity: USDC(50_000), amount: USDC(50_000) }), null);
  assert.equal(lineRefusal({ ...base, capacity: USDC(50_000), amount: USDC(50_000) + 1n }), 'over-capacity');
  // Capacity is named first: it is the vault's own limit, whatever the cover.
  assert.equal(lineRefusal({ ...base, capacity: USDC(10), amount: USDC(450_000) }), 'over-capacity');

  assert.equal(maxAdditionalLine(base), USDC(400_000), 'the cover left, when capacity is larger');
  assert.equal(maxAdditionalLine({ ...base, capacity: USDC(30_000) }), USDC(30_000), 'the capacity, when it is smaller');
  assert.equal(maxAdditionalLine({ ...base, currentLine: USDC(500_000) }), 0n, 'nothing once the line equals the cover');
  assert.equal(maxAdditionalLine({ ...base, currentLine: USDC(600_000) }), 0n, 'never negative');
}

// --- a line is released from the page only once the cover has run off ---
{
  const expiryTime = 1_800_000_000n;
  assert.equal(lineIsReleasable({ line: USDC(100_000), expiryTime }, expiryTime - 1n), false, 'cover still running');
  assert.equal(lineIsReleasable({ line: USDC(100_000), expiryTime }, expiryTime), true);
  assert.equal(lineIsReleasable({ line: 0n, expiryTime }, expiryTime + 1n), false, 'nothing to release');
}

// --- an amount typed by a person, exact ---
assert.equal(parseUsdcAmount('100000'), USDC(100_000));
assert.equal(parseUsdcAmount('100,000'), USDC(100_000));
assert.equal(parseUsdcAmount(' 0.000001 '), 1n);
assert.equal(parseUsdcAmount('1234.5'), 1_234_500_000n);
assert.equal(parseUsdcAmount('0.1'), 100_000n, 'no floating point: a tenth is a tenth');
assert.equal(parseUsdcAmount('1.0000001'), null, 'more than six decimals is not a USDC amount');
for (const bad of ['', '-5', '1e6', 'abc', '1.', '.5', '1 000']) {
  assert.equal(parseUsdcAmount(bad), null, JSON.stringify(bad));
}

// --- and back to text, exactly: what "Max" writes in the field is what is then sent ---
for (const amount of [0n, 1n, 100_000n, 1_234_500_000n, USDC(860_000), 999_999_999_999_999_999n]) {
  assert.equal(parseUsdcAmount(usdcAmountText(amount)), amount, amount.toString());
}
assert.equal(usdcAmountText(USDC(400_000)), '400000');
assert.equal(usdcAmountText(1_234_500_000n), '1234.5');
assert.equal(usdcAmountText(1n), '0.000001');

// --- a refusal is said in words, whichever contract refused ---
assert.match(describeLineRefusal('execution reverted: VaultAllocator__PortfolioConcentrationExceeded(3, 5, 4)'), /single portfolio may hold/);
assert.match(describeLineRefusal('VaultAllocator__CedantConcentrationExceeded'), /single Reinsurer may hold/);
assert.match(describeLineRefusal('VaultAllocator__OracleBlocked(0x…)'), /NAV feed/);
assert.match(describeLineRefusal('InsuranceVault__AllocationExceedsCapacity(1, 0)'), /liquidity buffer/);
assert.match(describeLineRefusal('InsuranceVault__AllocationExceedsCoverage(1, 2, 1)'), /cover of the portfolio/);
assert.match(describeLineRefusal('InsuranceVault__Paused()'), /paused by the Sentinel/);
assert.match(describeLineRefusal('VaultAllocator__UnauthorizedRole(0x…, 0x…)'), /Allocator role/);
assert.match(describeLineRefusal('VaultAllocator__ProposalExpired(4, 99)'), /lapsed/);
assert.match(describeLineRefusal('User rejected the request.'), /cancelled/);
assert.equal(describeLineRefusal('something else\nwith details'), 'something else', 'an unknown error is passed through, first line only');

console.log('vault-lines smoke: ok');

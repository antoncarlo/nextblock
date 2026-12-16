/**
 * What a return is made of. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/returns-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { ofBase, openingValue, strategyReturn, vaultReturn, type ReturnParts } from '../src/lib/returns.ts';

const u = (n: number) => BigInt(Math.round(n * 1e6));
const closes = (p: ReturnParts) => assert.equal(p.premiumEarned - p.claims + p.other, p.result, 'the parts add up to the result');

assert.equal(openingValue(406_800n * 10n ** 18n, 18), u(406_800));

// the books of a vault read on Base Sepolia after a claim of 270,000
const hit = { totalAssets: u(137_640), premiumsRecorded: u(165_937), unearnedPremiums: u(165_097), claimsPaid: u(270_000), pendingClaims: 0n };
const v = vaultReturn(hit, u(406_800))!;
closes(v);
assert.equal(v.premiumEarned, u(840));
assert.equal(v.claims, u(270_000));
assert.equal(v.other, 0n, 'nothing but premium and claims moved this vault');
assert.equal(v.premiumToEarn, u(165_097));

// a claim reserved weighs as one paid
const reserved = vaultReturn({ ...hit, claimsPaid: 0n, pendingClaims: u(270_000) }, u(406_800))!;
assert.equal(reserved.claims, v.claims);

// money paid in from outside is never called premium
const gift = vaultReturn({ totalAssets: u(1_400), premiumsRecorded: 0n, unearnedPremiums: 0n, claimsPaid: 0n, pendingClaims: 0n }, u(1_000))!;
assert.equal(gift.premiumEarned, 0n);
assert.equal(gift.other, u(400));

// a strategy holding a quarter of the vault that was hit, and cash
const s = strategyReturn(u(529_590), u(600_000), [{ value: u(137_640) / 4n, vault: hit }])!;
closes(s);
assert.equal(s.claims, u(67_500));
assert.equal(s.premiumEarned, u(210));
assert.equal(s.premiumToEarn, u(165_097) / 4n);

// a vault wiped out gives no part and no division by zero
const gone = strategyReturn(u(90), u(100), [{ value: 0n, vault: { ...hit, totalAssets: 0n } }])!;
closes(gone);
assert.equal(gone.other, -u(10));

assert.equal(vaultReturn(hit, 0n), null, 'no shares, no return');
assert.equal(strategyReturn(0n, 0n, []), null);
assert.equal(ofBase(-u(5), u(100)), -0.05);
console.log('returns smoke: all checks passed');

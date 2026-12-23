/**
 * What the app says of treaties and terms. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/treaty-figures-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  lastRenewalRequest,
  positionState,
  raisedBps,
  smallestCommitment,
  termName,
  treatyStatus,
  weightText,
} from '../src/lib/treaty/figures.ts';

const DAY = 86_400;
const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

assert.deepEqual([0, 90, 180, 270, 365].map((d) => termName(d * DAY)), ['Any time', '3 months', '6 months', '9 months', '12 months']);
assert.equal(termName(20 * DAY), '20 days');
assert.deepEqual([10_000n, 12_500n, 15_000n, 17_500n, 20_000n].map(weightText), ['1', '1.25', '1.5', '1.75', '2']);

assert.equal(raisedBps(20n, 20n), 0);
assert.equal(raisedBps(20n, 5n), 7_500);
assert.equal(raisedBps(20n, 0n), 10_000);
assert.equal(raisedBps(0n, 0n), 0, 'no figure is not a full raise');
assert.equal(raisedBps(3n, 4n), 0);

assert.equal(smallestCommitment(320n, 320n), 10n);
assert.equal(smallestCommitment(321n, 321n), 11n, 'rounded up, as in the contract');
assert.equal(smallestCommitment(320n, 3n), 3n, 'the last one takes what is left');

assert.equal(lastRenewalRequest(1_000n, 90n), 910n);
assert.equal(lastRenewalRequest(10n, 90n), 0n);
assert.equal(positionState(0n, false), 'open');
assert.equal(positionState(5n, false), 'locked');
assert.equal(positionState(5n, true), 'waiting');

// The order of the statuses is the order of the contract.
const sol = read('../../contracts/src/treaty/ITreatyDesk.sol');
const names = sol.slice(sol.indexOf('enum Status'), sol.indexOf('}', sol.indexOf('enum Status')));
const order = [...names.replace(/\/\/.*$/gm, '').matchAll(/^\s+([A-Z][a-z]+),?\s*$/gm)].map((m) => m[1].toLowerCase());
assert.deepEqual(order.map((_, i) => treatyStatus(i)), order);
assert.equal(order.length, 5);
assert.equal(treatyStatus(9), 'none');

// The screens show weights and dates, never a yield: nobody is promised one.
for (const f of ['TermsPanel', 'TreatyPanel', 'StrategyTreaties', 'OpenTreatyPanel']) {
  const text = read(`../src/components/treaty/${f}.tsx`);
  assert.doesNotMatch(text, /\bAPY\b|\bAPR\b|guaranteed|expected return/i, f);
}
console.log('treaty figures: ok');

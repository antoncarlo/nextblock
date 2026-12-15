/**
 * Strategy sheets: figures only from bytes that hash to the mandate. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/strategy-sheet-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { keccak256, toBytes } from 'viem';
import { sheetFigures, sheetMatches, verifiedFigures, publicFigures } from '../src/lib/strategy/sheet.ts';

const text = JSON.stringify({ id: 'yield', name: 'Yield', weights: { V04A: 0.5, V08C: 0.5 }, expectedReturn: 0.144, badYear: -0.76, pAnyHit: 0.33 });
const hash = keccak256(toBytes(text));

assert.equal(sheetMatches(text, hash), true);
assert.equal(sheetMatches(text + ' ', hash), false, 'one byte more is another document');
assert.equal(sheetMatches(text, hash.toUpperCase().replace('0X', '0x')), true, 'hex case does not matter');
assert.deepEqual(verifiedFigures(text, hash)?.expectedReturn, 0.144);
assert.equal(verifiedFigures(text.replace('0.144', '0.35'), hash), null, 'an edited figure is not shown');
assert.equal(sheetFigures('not json'), null);
assert.equal(sheetFigures(JSON.stringify({ expectedReturn: 0.1 })), null, 'no bad year, no figure');
assert.equal(sheetFigures(JSON.stringify({ expectedReturn: 0.1, badYear: -0.5 }))?.pAnyHit, null);

// The sheets shipped with the app are well formed.
const dir = new URL('../public/strategy-sheets/', import.meta.url);
for (const f of readdirSync(dir)) {
  assert.match(f, /^0x[0-9a-f]{40}\.json$/, `${f}: name is the strategy address, lowercase`);
  assert.ok(sheetFigures(readFileSync(new URL(f, dir), 'utf8')), `${f}: states expected return and bad year`);
}

// --- public figures: only from a recognised risk-model attester ---
{
  const f = { expectedReturn: 0.0396, pAnyHit: 0.2, badYear: -0.7426, weights: {} };
  const W = '0x00000000000000000000000000000000000000aa';
  const SIM = '0x9d73590cff3fd20e4a3e9dcc676d1b9a4c536709';
  assert.equal(publicFigures(f, SIM, []), null, 'no recognised attester: nothing public');
  assert.equal(publicFigures(f, SIM, [W]), null, 'attested by someone else: not public');
  assert.equal(publicFigures(f, W.toUpperCase().replace('0X', '0x'), [W]), f, 'the recognised attester, any case');
  assert.equal(publicFigures(f, null, [W]), null, 'not attested');
  assert.equal(publicFigures(null, W, [W]), null, 'no verified sheet');
}

console.log('strategy-sheet smoke: ok');

/**
 * Builder drafts saved to a file and loaded back. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/strategy-draft-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { draftFile, parseDraft, type BuilderDraft } from '../src/lib/strategy/draft.ts';

const d: BuilderDraft = {
  g: { name: 'Core', symbol: 'nbST-CORE', softCap: '100000', hardCap: '5000000', fundingDays: '30', mgmt: '1', perf: '10', floor: '20', feeRecipient: '0xabc' },
  risk: { maxWeight: '35', maxVaults: '6' },
  sheet: {
    appetite: { targetLossRatio: '55', apyMin: '', apyMax: '', maxPmlPerEvent: '10' },
    universe: { lines: ['Marine'], jurisdictions: ['US', 'IT'], perils: 'wind', verification: ['On-chain'], minCedantRating: 'A-' },
    diversification: { maxPerPeril: '40', maxPerGeography: '50', maxPerCedant: '30', exclusions: '' },
  },
};

const text = draftFile(d, new Date('2026-12-15T10:00:00Z'));
assert.deepEqual(parseDraft(text), d, 'a saved draft loads back unchanged');
assert.match(text, /"savedAt": "2026-12-15T10:00:00.000Z"/);
assert.equal(parseDraft('not json'), null);
assert.equal(parseDraft(JSON.stringify({ kind: 'something-else', version: 1 })), null, 'only a strategy draft');
assert.equal(parseDraft(JSON.stringify({ kind: 'nextblock-strategy-draft', version: 2 })), null, 'an unknown version is refused');

// Wrong types and unknown fields do not reach the form.
const odd = parseDraft(JSON.stringify({ kind: 'nextblock-strategy-draft', version: 1, g: { name: 42, symbol: 'X', extra: 'y' }, sheet: { universe: { lines: ['A', 3, null] } } }));
assert.ok(odd);
assert.equal(odd!.g.name, '');
assert.equal(odd!.g.symbol, 'X');
assert.equal((odd!.g as Record<string, unknown>).extra, undefined);
assert.deepEqual(odd!.sheet.universe.lines, ['A']);
assert.equal(odd!.risk.maxWeight, '');

console.log('strategy-draft smoke: all checks passed');

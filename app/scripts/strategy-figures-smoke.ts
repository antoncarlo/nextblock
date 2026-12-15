/**
 * Figures of the strategies. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/strategy-figures-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import {
  statusFromIndex,
  decodeMandate,
  sharePrice,
  fundingProgressBps,
  capacityLeft,
  checkIncrease,
  maxIncrease,
  validateMandate,
  minimumVaults,
  publicationChecklist,
  canPublish,
  compareMandates,
  groupStrategies,
  filterStrategies,
  countByStatus,
  pipelineFit,
  limitState,
  exposureSummary,
  sortStrategies,
  strategyTotals,
  type Mandate,
  type StrategyRow,
} from '../src/lib/strategy/figures.ts';

const U = (n: number) => BigInt(n) * 1_000_000n;
const H = ('0x' + '11'.repeat(32)) as `0x${string}`;
const mandate: Mandate = {
  maxWeightBps: 5000,
  bufferFloorBps: 2000,
  maxVaults: 4,
  managementFeeBps: 100,
  performanceFeeBps: 1000,
  fundingPeriod: 30n * 86400n,
  softCap: U(100_000),
  hardCap: U(1_000_000),
  sheetHash: H,
};

// status: the enum order of StrategyVault.Status; anything else is not read
assert.equal(statusFromIndex(0), 'draft');
assert.equal(statusFromIndex(2), 'live');
assert.equal(statusFromIndex(3), 'refunding');
assert.equal(statusFromIndex(7), 'unknown');
assert.equal(statusFromIndex(undefined), 'unknown');

// mandate: named tuple decoded, a broken one refused
assert.deepEqual(decodeMandate({ ...mandate, maxWeightBps: 5000 }), mandate);
assert.equal(decodeMandate({ maxWeightBps: 1 }), null);
assert.equal(decodeMandate(null), null);

// price per nbST: 18-decimal shares over 6-decimal USDC
assert.equal(sharePrice(U(100_000), 100_000n * 10n ** 18n), U(1));
assert.equal(sharePrice(U(1), 0n), null);
assert.equal(fundingProgressBps(U(50_000), U(100_000)), 5000);
assert.equal(fundingProgressBps(U(150_000), U(100_000)), 10000);
assert.equal(capacityLeft(U(1_200_000), U(1_000_000)), 0n);

// order check mirrors the contract tests: 100k NAV, 50% weight, 20% floor
const base = { status: 'live' as const, nav: U(100_000), idle: U(100_000), position: 0n, held: false, heldCount: 0, mandate, vaultHeld: false, isVault: true };
assert.equal(checkIncrease({ ...base, amount: U(40_000) }).fits, true);
assert.deepEqual(checkIncrease({ ...base, amount: U(50_001) }).refusals, ['max-weight']);
assert.equal(checkIncrease({ ...base, amount: U(50_000) }).fits, true);
// after 50k in A, 30k more fits exactly at the floor and 30_001 does not
const afterA = { ...base, idle: U(50_000), heldCount: 1 };
assert.equal(checkIncrease({ ...afterA, amount: U(30_000) }).fits, true);
assert.deepEqual(checkIncrease({ ...afterA, amount: U(30_001) }).refusals, ['buffer-floor']);
assert.deepEqual(checkIncrease({ ...base, status: 'funding', amount: U(1) }).refusals, ['not-live']);
assert.ok(checkIncrease({ ...base, vaultHeld: true, amount: U(1) }).refusals.includes('vault-held'));
assert.ok(checkIncrease({ ...base, heldCount: 4, amount: U(1) }).refusals.includes('too-many-vaults'));
assert.equal(checkIncrease({ ...base, heldCount: 4, held: true, amount: U(1) }).fits, true);
assert.equal(maxIncrease(base), U(50_000));
assert.equal(maxIncrease(afterA), U(30_000));
assert.equal(maxIncrease({ ...base, status: 'draft' }), 0n);
// the floor rounds up, as in the contract
assert.equal(checkIncrease({ ...base, nav: 3n, idle: 3n, amount: 2n }).floor, 1n);

// builder refuses what the constructor refuses
const draft = { name: 'Balanced', symbol: 'nbST-B', maxWeightBps: 5000, bufferFloorBps: 2000, maxVaults: 4, managementFeeBps: 100, performanceFeeBps: 1000, fundingDays: 30, softCap: U(100_000), hardCap: U(1_000_000), feeRecipient: '0x' + '22'.repeat(20) };
assert.deepEqual(validateMandate(draft), []);
assert.equal(validateMandate({ ...draft, maxVaults: 11 }).length, 1);
assert.equal(validateMandate({ ...draft, managementFeeBps: 201 }).length, 1);
assert.equal(validateMandate({ ...draft, hardCap: U(1) }).length, 1);
assert.equal(validateMandate({ ...draft, maxWeightBps: 1000, bufferFloorBps: 0, maxVaults: 1 }).length, 0);
assert.ok(validateMandate({ ...draft, maxWeightBps: 0 }).length >= 1);
assert.equal(minimumVaults(5000, 2000), 2);
assert.equal(minimumVaults(1000, 2000), 8);

// publication: every item true, and only from Draft
const row = { mandate, simulationAttested: false };
const items = publicationChecklist(row, { whitelisted: true, kycValid: true, queueBound: true });
assert.equal(canPublish(items, 'draft'), false, 'no simulation, no publication');
const ready = publicationChecklist({ mandate, simulationAttested: true }, { whitelisted: true, kycValid: true, queueBound: true });
assert.equal(canPublish(ready, 'draft'), true);
assert.equal(canPublish(ready, 'funding'), false);
assert.equal(canPublish(publicationChecklist({ mandate, simulationAttested: true }, { whitelisted: true, kycValid: null, queueBound: true }), 'draft'), false, 'unread is not done');

// comparison: differences flagged, differences in kind marked
const r = (m: Mandate | null): StrategyRow => ({ address: '0x0000000000000000000000000000000000000001', name: 'S', symbol: 'nbST', syndicate: null, status: 'live', mandate: m, nav: 0n, idle: 0n, supply: 0n, heldVaults: [], fundingDeadline: null, simulationAttested: true, exitsHeld: false });
const cmp = compareMandates([r(mandate), r({ ...mandate, maxWeightBps: 3500, managementFeeBps: 75 })]);
assert.equal(cmp[0].differs && cmp[0].kind, true, 'weight differs in kind');
assert.equal(cmp[1].differs, false);
assert.equal(cmp[3].differs && !cmp[3].kind, true, 'fee differs in degree');
assert.equal(compareMandates([r(null), r(mandate)])[0].values[0], 'Not read');

// grouping: live first, empty groups dropped
const g = groupStrategies([{ ...r(mandate), status: 'funding' }, r(mandate)]);
assert.deepEqual(g.map((x) => x.status), ['live', 'funding']);

// --- S-1 filters ---
{
  const mk = (status: StrategyRow['status'], i: number) => ({ address: ('0x' + String(i).padStart(40, '0')) as `0x${string}`, status }) as StrategyRow;
  const rs = [mk('live', 1), mk('live', 2), mk('draft', 3), mk('funding', 4)];
  assert.equal(filterStrategies(rs, 'all').length, 4);
  assert.equal(filterStrategies(rs, 'live').length, 2);
  assert.equal(filterStrategies(rs, 'refunding').length, 0);
  const c = countByStatus(rs);
  assert.deepEqual([c.all, c.live, c.draft, c.funding, c.refunding], [4, 2, 1, 1, 0]);
}

// --- S-2 chips ---
{
  const fitBase = {
    status: 'live' as const,
    nav: U(1_000_000),
    idle: U(500_000),
    mandate,
    position: 0n,
    held: false,
    heldCount: 1,
    vaultHeld: false,
    open: 10n ** 40n,
  };
  let f = pipelineFit(fitBase);
  assert.equal(f.fit, 'fits');
  // weight cap 50% = 500k, cash 500k - floor 200k = 300k
  assert.equal(f.max, U(300_000));
  // bounded by what the vault takes
  assert.equal(pipelineFit({ ...fitBase, open: U(1_000) }).max, U(1_000));
  assert.equal(pipelineFit({ ...fitBase, vaultHeld: true }).fit, 'blocked');
  assert.equal(pipelineFit({ ...fitBase, open: 0n }).fit, 'blocked');
  assert.equal(pipelineFit({ ...fitBase, heldCount: 4 }).fit, 'blocked', 'mandate full of vaults');
  assert.equal(pipelineFit({ ...fitBase, heldCount: 4, held: true }).fit, 'fits', 'a held vault can still be increased');
  f = pipelineFit({ ...fitBase, status: 'funding' });
  assert.deepEqual([f.fit, f.max], ['review', 0n]);
  assert.equal(pipelineFit({ ...fitBase, position: U(500_000), held: true }).fit, 'review', 'at the weight cap');
  assert.equal(pipelineFit({ ...fitBase, idle: U(200_000) }).fit, 'review', 'cash at the floor');
  // a blocked vault stays blocked even when the strategy is not live
  assert.equal(pipelineFit({ ...fitBase, status: 'draft', vaultHeld: true }).fit, 'blocked');
}

// --- strategies page: order and totals ---
{
  const mk = (i: number, status: StrategyRow['status'], nav: bigint | null, idle: bigint | null, vaults: string[] | null, name: string) =>
    ({ address: ('0x' + String(i).padStart(40, '0')) as `0x${string}`, status, nav, idle, heldVaults: vaults, name, mandate: { ...mandate, hardCap: U(1_000) } }) as unknown as StrategyRow;
  const a = mk(1, 'live', U(500), U(100), ['0xAA', '0xbb'], 'Beta');
  const b = mk(2, 'live', U(900), U(90), ['0xaa'], 'Alpha');
  const c = mk(3, 'funding', null, null, null, 'Gamma');
  const d = mk(4, 'draft', U(50), U(50), ['0xcc'], 'Draft');
  assert.deepEqual(sortStrategies([a, b, c], 'aum').map((r) => r.name), ['Alpha', 'Beta', 'Gamma'], 'largest AUM first, unread last');
  assert.deepEqual(sortStrategies([a, b, c], 'capacity').map((r) => r.name), ['Beta', 'Alpha', 'Gamma']);
  assert.deepEqual(sortStrategies([a, b, c], 'cash').map((r) => r.name), ['Beta', 'Alpha', 'Gamma'], '20% cash before 10%');
  assert.deepEqual(sortStrategies([a, b, c], 'name').map((r) => r.name), ['Alpha', 'Beta', 'Gamma']);
  const t = strategyTotals([a, b, c, d]);
  assert.deepEqual([t.live, t.funding, t.aum, t.capacity, t.vaults], [2, 1, U(1_400), U(600), 2], 'drafts left out; a vault held by two strategies counts once');
}

// --- S-3 limit states, S-2 exposure summary ---
{
  assert.equal(limitState(3100, 3000), 'over');
  assert.equal(limitState(3000, 3000), 'near', 'at the maximum is near, not over');
  assert.equal(limitState(2700, 3000), 'near', '90% of the maximum');
  assert.equal(limitState(2699, 3000), 'within');
  assert.equal(limitState(null, 3000), null);
  assert.equal(limitState(1000, null), null);
  const s = exposureSummary([
    { line: U(100), cedant: '0xA', jurisdiction: 'Italy' },
    { line: U(300), cedant: '0xa', jurisdiction: 'United States' },
    { line: U(50), cedant: '0xb', jurisdiction: '' },
    { line: 0n, cedant: '0xc', jurisdiction: 'France' },
  ]);
  assert.equal(s.cedants, 2, 'cedants counted once, case-insensitive, zero lines left out');
  assert.deepEqual(s.jurisdictions, ['United States', 'Italy', 'Unspecified'], 'largest exposure first');
}

console.log('strategy-figures smoke: ok');

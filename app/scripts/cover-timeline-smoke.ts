/**
 * Smoke: the geometry of the Cover timeline and the plain words for a failed transaction.
 * Runs under `node --experimental-strip-types`, no network.
 */
import assert from 'node:assert/strict';
import { coverTimeline, type CoverRow } from '../src/lib/vault/timeline.ts';
import { explorerAddress, explorerTx, plainTxError } from '../src/lib/nb/tx.ts';

const DAY = 86_400;
const at = (iso: string) => Date.parse(iso + 'T00:00:00Z') / 1000;
const row = (o: Partial<CoverRow>): CoverRow => ({ id: '1', name: 'Flight delay book', premium: 1_000_000n, inception: at('2026-12-18'), expiry: at('2027-12-18'), ...o });

// Nothing to draw: no row, or rows whose cover has no length.
assert.equal(coverTimeline([], at('2026-12-20')), null);
assert.equal(coverTimeline([row({ expiry: at('2026-12-18') })], at('2026-12-20')), null);

// One cover: the bar fills the axis, the gold part is the share of time gone.
{
  const now = at('2026-12-20');
  const tl = coverTimeline([row({})], now)!;
  assert.equal(tl.start, at('2026-12-18'));
  assert.equal(tl.end, at('2027-12-18'));
  assert.equal(tl.bars.length, 1);
  assert.equal(tl.bars[0].left, 0);
  assert.equal(tl.bars[0].width, 1);
  assert.ok(Math.abs(tl.bars[0].gone - 2 / 365) < 1e-9);
  assert.ok(tl.today !== null && Math.abs(tl.today - 2 / 365) < 1e-9);
  // The end is always marked, with its year, and at most four months sit between the ends.
  assert.deepEqual(tl.ticks.at(-1), { at: 1, label: 'Dec 2027' });
  assert.ok(tl.ticks.length >= 2 && tl.ticks.length <= 5, 'a few marks, never one per month');
  for (const tick of tl.ticks) assert.ok(tick.at > 0 && tick.at <= 1);
  // No month mark sits under the end label or under today's.
  for (const tick of tl.ticks.slice(0, -1)) {
    assert.ok(tick.at < 0.9);
    assert.ok(Math.abs(tick.at - tl.today!) > 0.07);
  }
}

// Several covers share one axis, the longest running first.
{
  const now = at('2027-03-01');
  const rows = [
    row({ id: 'a', inception: at('2026-12-01'), expiry: at('2027-06-01') }),
    row({ id: 'b', inception: at('2027-01-01'), expiry: at('2027-12-01') }),
    row({ id: 'c', inception: at('2027-04-01'), expiry: at('2027-09-01') }),
    row({ id: 'd', inception: at('2027-01-01'), expiry: at('2027-01-01') }),
  ];
  const tl = coverTimeline(rows, now)!;
  assert.deepEqual(tl.bars.map((b) => b.id), ['b', 'c', 'a'], 'the cover with no length is left out');
  for (const bar of tl.bars) {
    assert.ok(bar.left >= 0 && bar.left + bar.width <= 1 + 1e-9, 'every bar stays on the axis');
    assert.ok(bar.gone >= 0 && bar.gone <= 1);
  }
  assert.equal(tl.bars.find((b) => b.id === 'c')!.gone, 0, 'a cover not started yet has earned nothing');
  assert.ok(tl.bars.find((b) => b.id === 'a')!.gone > 0.49);
}

// Every cover ended: bars are full, and today is off the axis.
{
  const tl = coverTimeline([row({})], at('2028-01-01'))!;
  assert.equal(tl.bars[0].gone, 1);
  assert.equal(tl.today, null);
  assert.equal(coverTimeline([row({})], at('2026-01-01'))!.today, null);
}

// A cover that crosses January names the year on that mark.
{
  const tl = coverTimeline([row({ inception: at('2026-11-01'), expiry: at('2027-03-01') })], at('2026-11-02'))!;
  assert.ok(tl.ticks.some((t) => t.label === 'Jan 2027'));
}

// A very short cover still gives an axis with its end.
{
  const tl = coverTimeline([row({ inception: at('2026-12-18'), expiry: at('2026-12-18') + 3 * DAY })], at('2026-12-19'))!;
  assert.deepEqual(tl.ticks, [{ at: 1, label: 'Dec 2026' }]);
}

// Where a transaction is seen: only on the two Base networks.
assert.equal(explorerTx(84532, '0xabc'), 'https://sepolia.basescan.org/tx/0xabc');
assert.equal(explorerTx(8453, '0xabc'), 'https://basescan.org/tx/0xabc');
assert.equal(explorerTx(1, '0xabc'), null);
assert.equal(explorerAddress(84532, '0xdef'), 'https://sepolia.basescan.org/address/0xdef');

// What went wrong, in plain words: no contract, function or hex reaches the screen.
const NOTHING = 'Nothing was deposited.';
assert.equal(plainTxError('User rejected the request.', NOTHING), 'You declined the request in your wallet. Nothing was deposited.');
assert.match(plainTxError('insufficient funds for gas * price + value', NOTHING), /not enough ETH/);
assert.match(plainTxError('The current chain of the wallet does not match the target chain', NOTHING), /Switch to Base Sepolia/);
assert.match(plainTxError('No receipt arrived for the transaction', NOTHING), /No confirmation arrived/);
assert.equal(plainTxError('The vault refused the deposit: the wallet is not approved.', NOTHING), 'The vault refused the deposit: the wallet is not approved.');
for (const raw of [
  'The contract function "deposit" reverted with the following reason: Vault__NotWhitelisted(0x1234)',
  'execution reverted: 0x08c379a0',
  'The contract call was refused by InsuranceVault',
  '',
  null,
  undefined,
]) {
  const said = plainTxError(raw, NOTHING);
  assert.equal(said, 'The transaction did not go through. Nothing was deposited.');
  assert.doesNotMatch(said, /0x|function|Vault__|revert/i);
}

console.log('cover-timeline smoke: ok');

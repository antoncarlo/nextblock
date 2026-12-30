/**
 * The ready copy of the Market: what is read again after an event, what is kept when a reading
 * fails, and that a page never reads the chain to show it. Run by CI, no network.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  commonExitWindow,
  decodeSnapshot,
  encodeSnapshot,
  keepOrder,
  linesHeld,
  mergeReading,
  mergeSnapshot,
  oldestBlock,
  rowOf,
  staleEntries,
  touchedBy,
  type MarketReading,
  type MarketSnapshot,
  type StrategyEntry,
  type VaultEntry,
} from '../src/lib/market/snapshot.ts';
import { unearnedLater } from '../src/lib/vault/yield.ts';

const DAY = 86_400;
const T0 = 1_800_000_000;
const U = (n: number) => BigInt(n) * 1_000_000n;
const A = '0x00000000000000000000000000000000000000A1' as const;
const B = '0x00000000000000000000000000000000000000b2' as const;
const S = '0x00000000000000000000000000000000000000c3' as const;
const M = '0x00000000000000000000000000000000000000d4' as const;

const vault = (address: `0x${string}`, over: Partial<VaultEntry> = {}): VaultEntry => ({
  address,
  block: 100,
  at: T0,
  info: ['Vault', B, U(1000), 0n, 0n, 2000n, 0n, 0n, 0n, 1n],
  accounting: [U(1000), U(100), 0n, 0n, U(500), U(300), 0n, 0n],
  awaitingCuration: false,
  dedicatedCedant: null,
  allocated: [7n],
  entry: U(1000),
  paused: false,
  exitWindow: 7 * DAY,
  attested: false,
  lines: [
    {
      id: 7n,
      amount: U(500),
      premium: U(100),
      parametric: true,
      underwrites: true,
      portfolio: { lineOfBusiness: 'Aviation', jurisdiction: 'EU', cedant: B, inception: T0, expiry: T0 + 100 * DAY },
    },
  ],
  ...over,
});
const strategy = { address: S, block: 100, at: T0, sheetYield: 0.1, row: { heldVaults: [A] } } as unknown as StrategyEntry;
const copy: MarketReading = {
  vaults: [vault(A), vault(B, { allocated: [], lines: [] })],
  strategies: [strategy],
  leverage: { address: M, block: 100, at: T0, position: { address: M, vault: B, totalAssets: 1n, targetLtvBps: 5000n } },
};
const none = { vaults: [{ id: A }, { id: B }], strategies: [{ id: S }], events: [] };
const what = (list: { address: string }[]) => list.map((e) => e.address).sort();

// Over the wire the big integers stay exact, and a name that looks like one stays readable.
assert.deepEqual(decodeSnapshot(encodeSnapshot(copy)), copy);

// Nothing happened: nothing is read.
assert.deepEqual(staleEntries(copy, none), []);
// An event of one vault: that vault and the strategy holding it, and no other.
assert.deepEqual(what(staleEntries(copy, { ...none, events: [{ vault: A.toLowerCase(), portfolioId: null, blockNumber: '120' }] })), [A, S].sort());
// The leveraged position follows the vault under it.
assert.deepEqual(what(staleEntries(copy, { ...none, events: [{ vault: B, portfolioId: null, blockNumber: '120' }] })), [B, M].sort());
// An event of a portfolio reaches the vault that holds it.
assert.deepEqual(what(staleEntries(copy, { ...none, events: [{ vault: null, portfolioId: '7', blockNumber: '120' }] })), [A, S].sort());
// An event already in the copy, or of something else, asks for nothing.
assert.deepEqual(staleEntries(copy, { ...none, events: [{ vault: A, portfolioId: null, blockNumber: '100' }, { vault: null, portfolioId: '9', blockNumber: '130' }] }), []);
// A vault the copy does not have is read.
assert.deepEqual(what(staleEntries(copy, { ...none, vaults: [...none.vaults, { id: '0xnew' }] })), ['0xnew']);
assert.equal(oldestBlock(copy), 100);

// A later reading replaces its own entry only; order and the other entries stay.
const after = mergeReading(copy, { vaults: [vault(B, { block: 120, paused: true })], strategies: [], leverage: null });
assert.deepEqual(after.vaults.map((v) => [v.address, v.block, v.paused]), [[A, 100, false], [B, 120, true]]);
assert.equal(after.leverage?.address, M);
// An older one never takes the page back.
assert.equal(mergeReading(after, copy).vaults[1]!.block, 120);
const page: MarketSnapshot = { ...after, checkedAt: T0 + 60, onCover: 5, investors: 6 };
const poorer = mergeSnapshot(page, { ...copy, vaults: [], strategies: [], leverage: null, checkedAt: T0, onCover: null, investors: null });
assert.equal(poorer.vaults.length, 2, 'a vault shown once does not disappear');
assert.equal(poorer.strategies.length, 1);
assert.deepEqual([poorer.checkedAt, poorer.onCover, poorer.investors], [T0 + 60, 5, 6]);

// The premium is earned by the day without reading again, and the rest stands still.
const start = rowOf(vault(A), 0);
const later = rowOf(vault(A), T0 + 50 * DAY);
assert.equal(start.premiumEarned, 0n, 'before the clock is known, the time of the reading is used');
assert.equal(later.premiumEarned, U(50));
assert.equal(rowOf(vault(A), T0 + 200 * DAY).premiumEarned, U(100), 'cover over: all of it is earned');
assert.deepEqual([later.tvl, later.name, later.lines, later.status], [start.tvl, start.name, start.lines, start.status]);
assert.equal(unearnedLater({ lines: [], unearned: 5n, readAt: T0, now: T0 - 1 }), 5n, 'never backwards');

assert.deepEqual(linesHeld(vault(A)).map((l) => l.lineOfBusiness), ['Aviation']);
assert.deepEqual(linesHeld(undefined), []);
assert.equal(commonExitWindow([vault(A), vault(B)]), 7 * DAY);
assert.equal(commonExitWindow([vault(A), vault(B, { exitWindow: DAY })]), null);
assert.equal(commonExitWindow([]), null);

// A card keeps its place; a new one goes last; one filtered out leaves.
assert.deepEqual(keepOrder(['a', 'b', 'c'], ['c', 'd', 'a', 'b']), ['a', 'b', 'c', 'd']);
assert.deepEqual(keepOrder(['a', 'b', 'c'], ['c', 'a']), ['a', 'c']);

// A transaction touches the vault that wrote a log, or is named in one, and what holds it.
const pad = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;
assert.deepEqual(touchedBy(copy, [{ address: '0xother', topics: ['0x' + '1'.repeat(64), pad(A)] }]), { vaults: [A], strategies: [S], leverage: false });
assert.deepEqual(touchedBy(copy, [{ address: B.toUpperCase().replace('0X', '0x'), topics: [] }]), { vaults: [B], strategies: [], leverage: true });

// The pages that show the Market do not read the chain for it, and the endpoint with a key stays on the server.
const src = (p: string) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8');
for (const p of ['hooks/useMarketSnapshot.ts', 'hooks/useMarketVaults.ts', 'hooks/useExitCadence.ts', 'components/market/MarketScreen.tsx', 'app/app/transparency/page.tsx']) {
  assert.ok(!/useReadContract|usePublicClient|useAllPortfolios/.test(src(p)), p + ' reads the chain');
}
for (const p of ['config/wagmi.ts', 'lib/market/read.ts', 'lib/market/refresh.ts', 'lib/market/snapshot.ts']) {
  assert.ok(!src(p).includes('BASE_SEPOLIA_RPC_URL'), p + ' names the private endpoint');
}
assert.ok(!/error\.message|String\(error\)/.test(src('app/api/market/route.ts')), 'the answer never carries the reason of a failure');

console.log('market snapshot smoke: ok');

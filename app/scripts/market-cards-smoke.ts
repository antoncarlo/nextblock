/**
 * Smoke: the cards of the Market and the cover of each line.
 * Runs under `node --experimental-strip-types`, no network.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { leverageCard, mainLines, multipleText, searchCards, sortCards, strategyCard, targetMultiple, vaultCard, yieldText } from '../src/lib/market/cards.ts';
import { coverForLine } from '../src/lib/nb/covers.ts';
import { formatDay, formatDollars, formatMonth, formatShare, lineList, shortAddress } from '../src/lib/nb/format.ts';
import type { MarketRow } from '../src/lib/market/figures.ts';
import type { StrategyRow } from '../src/lib/strategy/figures.ts';

const U = (n: number) => BigInt(n) * 1_000_000n;
const ZERO = '0x0000000000000000000000000000000000000000' as const;
const row = (o: Partial<MarketRow>): MarketRow => ({
  address: '0x00000000000000000000000000000000000000a1',
  name: 'Flight cancellations, tranche B',
  status: 'live',
  tvl: U(1000),
  entry: U(1000),
  cap: 0n,
  freeBuffer: U(340),
  bufferBps: 1000n,
  lines: ['Aviation', 'Casualty'],
  jurisdictions: ['DE'],
  portfolios: 5,
  manager: '0x64000000000000000000000000000000000028dB',
  dedicatedCedant: ZERO,
  expectedYield: 0.0433,
  verification: null,
  premiumReceived: U(100),
  premiumEarned: U(25),
  coverUntil: 1829347200,
  ...o,
});

// The cover follows the main line; a line with no picture has none.
const publicDir = fileURLToPath(new URL('../public', import.meta.url));
for (const [line, file] of [
  ['Aviation', 'aviation'],
  ['Flight delay', 'aviation'],
  ['Surety', 'surety'],
  ['Marine', 'marine'],
  ['D&O', 'directors-officers'],
  ['Directors and officers', 'directors-officers'],
  ['Cyber', 'cyber'],
  ['Property', 'property'],
  ['Property Cat', 'catastrophe'],
  ['Catastrophe', 'catastrophe'],
  ['Casualty', 'casualty'],
  ['Agriculture', 'agriculture'],
] as const) {
  const cover = coverForLine(line);
  assert.equal(cover?.src, `/nb/covers/${file}.webp`, line);
  assert.ok(existsSync(publicDir + cover!.src), `${cover!.src} is shipped`);
}
assert.equal(coverForLine('Motor'), null, 'no cover is made up for a line without one');
assert.equal(coverForLine(''), null);
assert.equal(coverForLine(null), null);
assert.equal(coverForLine('Cyber')?.position, 'right center');

// A vault card carries what the row read, and leaves out what it did not.
{
  const c = vaultCard(row({}));
  assert.equal(c.kind, 'vault');
  assert.equal(c.href, '/app/vault/0x00000000000000000000000000000000000000a1');
  assert.deepEqual(c.status, { label: 'Live', tone: 'positive' });
  assert.deepEqual(c.premium, { earned: 0.25, until: 1829347200 });
  assert.deepEqual(c.exit, { free: 0.34, floor: 0.1 });
  assert.equal(vaultCard(row({ premiumReceived: null })).premium, null, 'premium not read: no bar');
  assert.equal(vaultCard(row({ premiumReceived: 0n })).premium, null, 'no premium: no bar');
  assert.equal(vaultCard(row({ freeBuffer: null })).exit, null, 'free cash not read: no bar');
  assert.equal(vaultCard(row({ tvl: 0n })).exit, null, 'empty vault: no share to show');
  assert.equal(vaultCard(row({ manager: ZERO })).syndicate, null, 'no Syndicate yet');
  assert.equal(vaultCard(row({ status: 'paused' })).status.tone, 'danger');
  assert.equal(vaultCard(row({ status: 'curation' })).status.label, 'No Syndicate yet');
}

// A strategy card: lines of the vaults it holds, cash against the floor of its mandate.
{
  const s = {
    address: '0x00000000000000000000000000000000000000b1',
    name: 'Balanced',
    symbol: 'nbST',
    syndicate: '0x64000000000000000000000000000000000028dB',
    status: 'live',
    mandate: { maxWeightBps: 4000, bufferFloorBps: 500, maxVaults: 5, managementFeeBps: 100, performanceFeeBps: 1000, fundingPeriod: 0n, softCap: 0n, hardCap: 0n, sheetHash: '0x' },
    nav: U(200),
    idle: U(50),
    supply: 1n,
    heldVaults: ['0x00000000000000000000000000000000000000A1', '0x00000000000000000000000000000000000000a2'],
    fundingDeadline: null,
    simulationAttested: null,
    exitsHeld: null,
  } as StrategyRow;
  const vaults = [row({}), row({ address: '0x00000000000000000000000000000000000000a2', lines: ['Marine', 'Aviation'] })];
  const c = strategyCard(s, vaults);
  assert.equal(c.kind, 'strategy');
  assert.deepEqual(c.lines, ['Aviation', 'Casualty', 'Marine']);
  assert.equal(c.holds, 2);
  assert.deepEqual(c.exit, { free: 0.25, floor: 0.05 });
  assert.equal(c.premium, null);
  assert.equal(c.expectedYield, null, 'a strategy yield comes from its attested sheet, not from here');
  assert.equal(strategyCard(s, [row({})]).lines, null, 'a held vault that was not read: lines not read');
}

assert.equal(mainLines(['Aviation', 'Casualty', 'Property cat', 'Marine', 'Cyber']), 'Aviation +4');
assert.equal(mainLines(['Aviation']), 'Aviation');
assert.equal(mainLines([]), 'None yet');
assert.equal(mainLines(null), null);
assert.equal(yieldText({ kind: 'vault', expectedYield: 0.1234, tvl: 1n }), '12.34%');
assert.equal(yieldText({ kind: 'vault', expectedYield: null, tvl: 0n }), 'None yet', 'an empty vault was read');
assert.equal(yieldText({ kind: 'vault', expectedYield: null, tvl: null }), 'Not read');

// Sorting: largest first, unread last. Searching: name, address, Syndicate.
{
  const a = vaultCard(row({ name: 'Alpha', expectedYield: 0.02, tvl: U(5) }));
  const b = vaultCard(row({ name: 'Beta', expectedYield: null, tvl: U(9), address: '0x00000000000000000000000000000000000000b2' }));
  const c = vaultCard(row({ name: 'Gamma', expectedYield: 0.07, tvl: null }));
  assert.deepEqual(sortCards([a, b, c], 'yield').map((x) => x.name), ['Gamma', 'Alpha', 'Beta']);
  assert.deepEqual(sortCards([a, b, c], 'tvl').map((x) => x.name), ['Beta', 'Alpha', 'Gamma']);
  assert.deepEqual(sortCards([c, b, a], 'name').map((x) => x.name), ['Alpha', 'Beta', 'Gamma']);
  assert.deepEqual(searchCards([a, b, c], 'bet', () => null).map((x) => x.name), ['Beta']);
  assert.deepEqual(searchCards([a, b, c], '00b2', () => null).map((x) => x.name), ['Beta']);
  assert.deepEqual(searchCards([a, b, c], 'lloyd', (x) => (x.name === 'Gamma' ? "Lloyd's 123" : null)).map((x) => x.name), ['Gamma']);
  assert.equal(searchCards([a, b, c], '  ', () => null).length, 3);
}

// One way to write a date, a share, an address, an amount.
assert.equal(formatDay(1829347200), '21 Dec 2027');
assert.equal(formatMonth(1829347200), 'Dec 2027');
assert.equal(formatShare(0.34), '34.0%');
assert.equal(formatShare(0.0433, 2), '4.33%');
assert.equal(shortAddress('0x64000000000000000000000000000000000028dB'), '0x64…28dB');
assert.equal(formatDollars(31_117_870_420_000n), '$31,117,870');
assert.equal(lineList(['Aviation', 'Casualty', 'Property Cat', 'D&O']), 'Aviation, casualty, property cat, D&O');

// A leveraged vault: the multiple comes from the loan-to-value the position is kept at.
{
  assert.equal(targetMultiple(5_000n), 2, 'half borrowed is twice the deposit');
  assert.equal(targetMultiple(6_000n), 2.5);
  assert.equal(targetMultiple(null), null);
  assert.equal(targetMultiple(0n), null, 'no loan is no leverage');
  assert.equal(targetMultiple(10_000n), null, 'a loan of the whole value has no multiple');
  assert.equal(multipleText(2), '2x');
  assert.equal(multipleText(2.5), '2.5x');
  const under = row({});
  const c = leverageCard({ address: '0x00000000000000000000000000000000000000aa', vault: under.address, totalAssets: 5_000_000n, targetLtvBps: 5_000n }, [under]);
  assert.equal(c.kind, 'leverage');
  assert.equal(c.name, under.name + ' 2x');
  assert.equal(c.href, '/app/multiply');
  assert.equal(c.expectedYield, null, 'no yield is stated for the position: none is read');
  assert.equal(c.tvl, 5_000_000n);
  assert.deepEqual(c.lines, under.lines, 'the lines are those of the vault under it');
  const lost = leverageCard({ address: '0x00000000000000000000000000000000000000aa', vault: null, totalAssets: null, targetLtvBps: null }, [under]);
  assert.equal(lost.name, 'Multiply');
  assert.equal(lost.leverage, null);
  assert.equal(lost.tvl, null);
}

console.log('market-cards smoke: ok');

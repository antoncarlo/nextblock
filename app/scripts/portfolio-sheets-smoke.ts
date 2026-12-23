/**
 * The figures of the Withdraw, Borrow and Multiply sheets, and the rules their code keeps.
 * Run: node --experimental-strip-types app/scripts/portfolio-sheets-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exitPlan, leverageLabel, loanFigures, multiplyFigures, partValue, queueCadence } from '../src/lib/portfolio/sheets.ts';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const usdc = (n: number) => BigInt(n) * 1_000_000n;
const sh = (n: number) => BigInt(n) * 10n ** 18n;

// An exit is paid from free cash first; the rest joins the queue, when the vault has one.
assert.deepEqual(exitPlan(sh(60), sh(150), sh(40), true), { now: sh(40), queued: sh(20), stranded: 0n, over: false });
assert.deepEqual(exitPlan(sh(30), sh(150), sh(40), true), { now: sh(30), queued: 0n, stranded: 0n, over: false });
assert.deepEqual(exitPlan(sh(60), sh(150), 0n, true), { now: 0n, queued: sh(60), stranded: 0n, over: false });
// With no queue the part above the free cash is said, never sent.
assert.deepEqual(exitPlan(sh(60), sh(150), sh(40), false), { now: sh(40), queued: 0n, stranded: sh(20), over: false });
assert.equal(exitPlan(sh(151), sh(150), sh(40), true).over, true);
assert.deepEqual(exitPlan(0n, sh(150), sh(40), true), { now: 0n, queued: 0n, stranded: 0n, over: false });
// The whole position leaves with nothing left behind.
const all = exitPlan(sh(150), sh(150), sh(40), true);
assert.equal(all.now + all.queued, sh(150));

assert.equal(partValue(sh(40), sh(150), usdc(150_000)), usdc(40_000));
assert.equal(partValue(sh(1), 0n, usdc(1)), 0n);
assert.equal(partValue(1n, 3n, 10n), 3n, 'rounded down');

// A loan: the limit and the liquidation threshold are the market's own.
const loan = loanFigures({ collateralValue: usdc(150_000), debt: 0n, amount: usdc(50_000), lltvBps: 7_000n, liqLtvBps: 8_000n, cash: usdc(1_000_000) });
assert.equal(loan.ltvBps, 3_333);
assert.equal(loan.maxBorrow, usdc(105_000));
assert.equal(loan.liquidationBelow, usdc(62_500));
assert.equal(loan.over, false);
// Debt already owed counts, and the cash of the market is a limit too.
const second = loanFigures({ collateralValue: usdc(150_000), debt: usdc(100_000), amount: usdc(10_000), lltvBps: 7_000n, liqLtvBps: 8_000n, cash: usdc(1_000_000) });
assert.equal(second.maxBorrow, usdc(5_000));
assert.equal(second.over, true);
assert.equal(loanFigures({ collateralValue: usdc(150_000), debt: 0n, amount: usdc(1), lltvBps: 7_000n, liqLtvBps: 8_000n, cash: usdc(20_000) }).maxBorrow, usdc(20_000));
assert.equal(loanFigures({ collateralValue: 0n, debt: 0n, amount: usdc(1), lltvBps: 7_000n, liqLtvBps: 8_000n, cash: usdc(20_000) }).ltvBps, null);
// The threshold is rounded up, never understated.
assert.equal(loanFigures({ collateralValue: 10n, debt: 0n, amount: 1n, lltvBps: 7_000n, liqLtvBps: 8_000n, cash: 10n }).liquidationBelow, 2n);

// Multiply: a 50% target is 2x.
const m = multiplyFigures(usdc(50_000), 5_000n);
assert.ok(m);
assert.equal(m.position, usdc(100_000));
assert.equal(m.borrowed, usdc(50_000));
assert.equal(leverageLabel(m.leverage), '2x');
assert.equal(leverageLabel(multiplyFigures(usdc(1), 6_000n)!.leverage), '2.5x');
assert.equal(multiplyFigures(usdc(1), 0n), null);
assert.equal(multiplyFigures(usdc(1), 10_000n), null);

assert.equal(queueCadence(7 * 86_400), 'weekly');
assert.equal(queueCadence(5 * 86_400), '5-day');

// Every transaction of a sheet: simulated first, awaited with a limit, judged by its receipt.
const seq = read('../src/hooks/useTxSequence.ts');
assert.match(seq, /client\.call\(/, 'a call is simulated before the wallet is asked to sign');
assert.match(seq, /timeout: RECEIPT_TIMEOUT_MS/, 'the wait is bounded');
assert.match(seq, /status !== 'success'/, 'a reverted receipt is a failure');
assert.ok(!/isSuccess/.test(seq), 'a fetched receipt is not a successful transaction');

const sheets = ['WithdrawSheet', 'MultiplySheet'].map((n) => [n, read('../src/components/portfolio/' + n + '.tsx')] as const);
for (const [name, src] of sheets) {
  assert.ok(src.includes('useTxSequence('), name + ' sends through the checked sequence');
  assert.ok(src.includes('variant="sheet"'), name + ' is a side sheet');
  assert.ok(!/useWriteContract\(|isSuccess/.test(src), name + ' has no unchecked write');
}
// The loan is taken on the Lend page: the panel there keeps the same rules.
const borrow = read('../src/components/lending/LendingMarketPanel.tsx');
assert.ok(borrow.includes('liqLtvBps') && borrow.includes('lltvBps'), 'the limits of the loan are read from the market');
assert.ok(!/70%|80%/.test(borrow), 'no limit is written by hand');
assert.ok(borrow.includes('type="checkbox"'), 'the risk of the loan is confirmed');
assert.ok(sheets[1]![1].includes('type="checkbox"'), 'the risk of leverage is confirmed');

// What the investor reads: no contract, role or function name, and nothing of premium owed.
const dash = new RegExp('[' + String.fromCharCode(8211) + String.fromCharCode(8212) + ']');
const page = read('../src/app/app/portfolio/page.tsx');
const shown = [['portfolio page', page] as const, ...sheets, ['Statements', read('../src/components/portfolio/Statements.tsx')] as const, ['ExitRequests', read('../src/components/portfolio/ExitRequests.tsx')] as const];
for (const [name, src] of shown) {
  const text = src
    .split('\n')
    .filter((l) => !/^\s*(import|\/\/|\*|\/\*)/.test(l))
    .join('\n')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  const words = text.match(/>[^<>{}]*[A-Za-z][^<>{}]*</g) ?? [];
  const strings = text.match(/'[^'\n]*[a-z] [a-z][^'\n]*'/g) ?? [];
  for (const w of [...words, ...strings]) {
    assert.ok(!/\b(Sentinel|ComplianceRegistry|compliance registry|whitelist|whitelisted|KYC|claims committee|RedemptionQueue|epoch|epochs)\b/i.test(w), name + ' shows an internal name: ' + w);
    assert.ok(!dash.test(w), name + ' has a dash in its copy: ' + w);
  }
  assert.ok(!/usePremiumStanding\(|'premiumOwed'|'isUnsettled'|'claimOffset'/.test(src), name + ' says nothing of premium owed');
}
assert.ok(page.includes("'Total value'") && page.includes("'In exit queue'"), 'the figures of the page');
assert.ok(!/PageTabs|useSelectedTab/.test(page), 'the four tabs are sections of one page');

console.log('portfolio-sheets smoke: ok');

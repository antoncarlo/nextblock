/**
 * The Borrow page never waits without end and says why a step failed. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/lending-flow-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  LENDING_ACTIONS,
  RECEIPT_TIMEOUT_MS,
  classifyFailure,
  failureMessage,
  needsApproval,
  parseAmount,
} from '../src/lib/lending/flow.ts';
import { bondIncomePerSecond, lendApy, suppliedAssets, YEAR_SECONDS } from '../src/lib/lending/figures.ts';

// Amounts: USDC has 6 decimals, vault shares 18.
assert.equal(parseAmount('10000', 6), 10_000_000_000n);
assert.equal(parseAmount('1.5', 18), 1_500_000_000_000_000_000n);
assert.equal(parseAmount('.25', 6), 250_000n);
assert.equal(parseAmount('1.1234567', 6), 0n, 'more decimals than the token has is refused');
assert.equal(parseAmount('abc', 6), 0n);
assert.equal(parseAmount('-1', 6), 0n);
assert.equal(parseAmount('', 6), 0n);

// The tokens each action pulls, so the approval goes to the right token.
assert.equal(LENDING_ACTIONS.depositCollateral.pulls, 'collateral');
assert.equal(LENDING_ACTIONS.depositCollateral.decimals, 18);
assert.equal(LENDING_ACTIONS.supply.pulls, 'loan');
assert.equal(LENDING_ACTIONS.repay.pulls, 'loan');
assert.equal(LENDING_ACTIONS.borrow.pulls, null);
assert.equal(LENDING_ACTIONS.withdrawCollateral.pulls, null);

// Approval only when the allowance does not cover the amount.
assert.equal(needsApproval('supply', 0n, 1n), true);
assert.equal(needsApproval('supply', undefined, 1n), true);
assert.equal(needsApproval('supply', 5n, 5n), false);
assert.equal(needsApproval('borrow', 0n, 5n), false);

// The failure seen on 17 Dec 2026: supply from a wallet the compliance registry refuses.
const simulated = {
  name: 'ContractFunctionExecutionError',
  shortMessage: 'The contract function "supply" reverted.',
  cause: { name: 'ContractFunctionRevertedError', data: { errorName: 'LendingMarket__NotWhitelisted', args: ['0x810f'] } },
};
const notWhitelisted = classifyFailure(simulated);
assert.deepEqual(notWhitelisted, { kind: 'contract', errorName: 'LendingMarket__NotWhitelisted' });
assert.match(failureMessage(notWhitelisted), /not eligible/);

assert.deepEqual(classifyFailure({ name: 'X', cause: { name: 'UserRejectedRequestError' } }), { kind: 'rejected' });
assert.deepEqual(classifyFailure({ code: 4001, message: 'User denied' }), { kind: 'rejected' });
assert.deepEqual(classifyFailure({ name: 'WaitForTransactionReceiptTimeoutError' }), { kind: 'timeout' });
assert.equal(classifyFailure(new Error('boom')).kind, 'unknown');
assert.match(failureMessage({ kind: 'contract', errorName: 'SomethingNew' }), /SomethingNew/);
assert.match(failureMessage({ kind: 'reverted', step: 'approval' }), /next step was not sent/);
assert.ok(RECEIPT_TIMEOUT_MS > 0 && RECEIPT_TIMEOUT_MS <= 300_000, 'every wait is bounded');

// Site text: no exclamation marks.
for (const f of ['rejected', 'timeout'] as const) assert.ok(!failureMessage({ kind: f }).includes('!'));

// The receipt hook: a reverted receipt is an outcome, a missing one ends the wait.
const hook = readFileSync(fileURLToPath(new URL('../src/hooks/useTxOutcome.ts', import.meta.url)), 'utf8');
assert.ok(!/useWaitForTransactionReceipt\(/.test(hook), 'wagmi throws on a reverted receipt, so the hook reads it through viem');
assert.match(hook, /waitForTransactionReceipt\(\{[^}]*timeout/, 'the wait is bounded');
assert.match(hook, /failed/, 'a wait with no receipt is reported');

// The panel waits with a bound, checks receipt status and simulates before signing.
const panel = readFileSync(fileURLToPath(new URL('../src/components/lending/LendingMarketPanel.tsx', import.meta.url)), 'utf8');
assert.match(panel, /timeout: RECEIPT_TIMEOUT_MS/);
assert.match(panel, /status !== 'success'/);
assert.match(panel, /client\.call\(/, 'the action is simulated before the wallet is asked to sign');
assert.match(panel, /depositCollateral/);

// What lenders earn. 1,000,000 supplied, half of it lent at 10% a year, a tenth to the platform.
const perSecond = (yearly: number) => BigInt(Math.round((yearly / YEAR_SECONDS) * 1e18));
const market = { supplied: 1_000_000_000_000n, borrowed: 500_000_000_000n, baseRatePerSecondWad: perSecond(0.1), slopePerSecondWad: 0n, protocolFeeBps: 1_000n, bondIncome: 0 };
assert.ok(Math.abs(lendApy(market) - Math.expm1(0.045)) < 1e-6, 'half lent at 10%, less a tenth');
assert.equal(lendApy({ ...market, borrowed: 0n }), 0, 'nothing lent, nothing earned');
assert.equal(lendApy({ ...market, supplied: 0n, borrowed: 0n }), 0, 'an empty market divides by nothing');
// A bond bought at 98 that pays 100 in 90 days earns 2 over 90 days, then nothing.
const bond = { cost: 98_000_000n, face: 100_000_000n, boughtAt: 0n, maturity: 7_776_000n };
assert.equal(bondIncomePerSecond([bond], 100), 2_000_000 / 7_776_000);
assert.equal(bondIncomePerSecond([bond], 7_776_000), 0, 'a bond past its maturity earns nothing more');
assert.equal(bondIncomePerSecond([{ ...bond, face: 98_000_000n }], 100), 0, 'a bond written down earns nothing');
assert.ok(lendApy({ ...market, bondIncome: bondIncomePerSecond([bond], 100) }) > lendApy(market), 'the bonds add to what lenders earn');
// Shares of the supply book, with the virtual share and asset of the contract.
assert.equal(suppliedAssets(0n, 1_000n, 0n), 0n);
assert.equal(suppliedAssets(1_000_000n * 100n, 100n, 100n * 1_000_000n), 100n);

console.log('lending-flow smoke: ok');

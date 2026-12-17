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

console.log('lending-flow smoke: ok');

/**
 * No page reports a transaction as done because its receipt was fetched.
 * A reverted transaction has a receipt too: success is the receipt's status.
 *
 *   node --experimental-strip-types app/scripts/tx-outcome-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.tsx?$/.test(name) ? [p] : [];
  });
}

const offenders: string[] = [];
let waiting = 0;
for (const path of walk(SRC)) {
  if (path.endsWith('useTxOutcome.ts')) continue;
  const text = readFileSync(path, 'utf8');
  if (!text.includes('useWaitForTransactionReceipt')) continue;
  waiting++;
  // Every name the receipt hook is bound to, and the forms that read "fetched" as "done".
  const destructured = /\{[^}]*\bisSuccess\b[^}]*\}\s*=\s*useWaitForTransactionReceipt\(/s.test(text);
  const names = [...text.matchAll(/const\s+(\w+)\s*=\s*useWaitForTransactionReceipt\(/g)].map((m) => m[1]);
  const viaName = names.some((n) => new RegExp('\\b' + n + '\\.isSuccess\\b').test(text));
  if (destructured || viaName) offenders.push(path.slice(SRC.length + 1));
}

assert.deepEqual(offenders, [], 'these files read a fetched receipt as a successful transaction');
assert.ok(waiting > 0, 'the check looked at the files that wait for a receipt');

// The hooks that pages rely on say when a transaction was refused.
for (const hook of ['useClaimActions.ts', 'usePortfolioActions.ts', 'useRoleAdmin.ts', 'useDepositFlow.ts', 'useWithdrawFlow.ts']) {
  const text = readFileSync(join(SRC, 'hooks', hook), 'utf8');
  assert.ok(text.includes('useTxOutcome('), hook + ' reads the outcome from the receipt status');
  assert.ok(/reverted/i.test(text), hook + ' says when the contract refused');
}

console.log('tx-outcome smoke: ok');

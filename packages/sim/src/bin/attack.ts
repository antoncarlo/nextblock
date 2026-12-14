/**
 * A bad actor with money and a KYC, against the simulation generation. Each attack is a
 * short sequence that stays inside the rules and tries to turn them against the
 * protocol; the attacker's wealth (test dollars plus the value of every share it holds)
 * is measured before and after. An attack is a FINDING when the attacker ends richer
 * than it started (beyond a cent of rounding), or when a step the protocol must refuse
 * goes through. Otherwise it is HELD.
 *
 *   node --experimental-strip-types src/bin/attack.ts --map <keys.map.json> --deployment <84532-sim.json> \
 *     --state <seed-live-*.json> (--fork <rpc> | --secret <.sim-keys.json>)
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createTestClient, createWalletClient, http, keccak256, maxUint256, parseAbi, toHex, type Abi, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

import { fromInvocation } from '../util/invocation.ts';
import { loadSimKeys } from '../adapters/staging.ts';
import { decodeRevert } from '../adapters/anvil.ts';

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${name}`);
}

const keyMap = JSON.parse(readFileSync(fromInvocation(arg('map')), 'utf8')) as { accounts: { id: string; address: Address }[] };
const dep = JSON.parse(readFileSync(fromInvocation(arg('deployment')), 'utf8'));
const seed = JSON.parse(readFileSync(fromInvocation(arg('state')), 'utf8')) as { books: Record<string, { vault: Address; pid: string }>; strategies: Record<string, Address> };
const forkRpc = process.argv.includes('--fork') ? arg('fork') : null;
const rpc = forkRpc ?? process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org';
const who = (id: string) => keyMap.accounts.find((a) => a.id === id)!.address;
const ATTACKER = who('keeper-adversarial');
const STRANGER = who('unauthorized');
const KYC = who('kyc-operator');
const CEDANT_CAT = who('cedant-2');
const CEDANT_SURETY = who('cedant-1');
const D = 1_000_000n;

const A = {
  usdc: parseAbi(['function balanceOf(address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function transfer(address,uint256) returns (bool)', 'function mint(address,uint256)', 'function allowance(address,address) view returns (uint256)']),
  vault: parseAbi(['function deposit(uint256,address) returns (uint256)', 'function withdraw(uint256,address,address) returns (uint256)', 'function redeem(uint256,address,address) returns (uint256)', 'function maxWithdraw(address) view returns (uint256)', 'function maxRedeem(address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)', 'function convertToAssets(uint256) view returns (uint256)', 'function transfer(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)', 'function transferFrom(address,address,uint256) returns (bool)', 'function totalAssets() view returns (uint256)']),
  strategy: parseAbi(['function harvest() returns (uint256)']),
  compliance: parseAbi(['function canReceive(address) view returns (bool)', 'function setWhitelist(address,bool)', 'function setKycExpiry(address,uint64)']),
  distributor: parseAbi(['function receivePremium(uint256,uint256)']),
  claims: parseAbi(['function submitClaim(address,uint256,uint256,uint8,bytes32,uint64) returns (uint256)']),
};

const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
const keys = forkRpc ? [] : loadSimKeys(fromInvocation(arg('secret')));
const keyOf = new Map(keys.map((k) => [privateKeyToAccount(k).address.toLowerCase(), k] as const));
const wallet = (a: Address) =>
  forkRpc
    ? createWalletClient({ account: a, chain: baseSepolia, transport: http(rpc) })
    : createWalletClient({ account: privateKeyToAccount(keyOf.get(a.toLowerCase())!), chain: baseSepolia, transport: http(rpc) });

/** A write that must go through. */
async function must(from: Address, address: Address, abi: Abi, fn: string, args: readonly unknown[]) {
  let gas: bigint;
  try {
    gas = (await pub.estimateContractGas({ account: from, address, abi, functionName: fn, args } as never)) * 2n;
  } catch (e) {
    throw new Error(`${fn} refused: ${decodeRevert(e)}`);
  }
  const hash = await wallet(from).writeContract({ address, abi, functionName: fn, args, gas } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${fn} reverted on chain (${hash})`);
  return hash;
}
/** A write the protocol must refuse; returns the reason, or null if it went through. */
async function refused(from: Address, address: Address, abi: Abi, fn: string, args: readonly unknown[]): Promise<string | null> {
  try {
    await pub.simulateContract({ account: from, address, abi, functionName: fn, args } as never);
  } catch (e) {
    return decodeRevert(e).split('(')[0]!;
  }
  // The simulation accepted it: send it, so the chain records what was allowed.
  await must(from, address, abi, fn, args);
  return null;
}

const shareTokens: Address[] = [...Object.values(seed.books).map((b) => b.vault), ...Object.values(seed.strategies)];
/** Cash and the share balance of every token, so a run measures only what it changed. */
async function holdings(a: Address): Promise<{ usdc: bigint; shares: bigint[] }> {
  const usdc = (await pub.readContract({ address: dep.usdc, abi: A.usdc, functionName: 'balanceOf', args: [a] })) as bigint;
  const shares: bigint[] = [];
  for (const t of shareTokens) shares.push((await pub.readContract({ address: t, abi: A.vault, functionName: 'balanceOf', args: [a] })) as bigint);
  return { usdc, shares };
}
/**
 * What the attack earned: the cash it gained plus the shares it gained, valued at the
 * end. Shares it already held are left out, so the premium they earn while the attack
 * runs (legitimate yield) is not counted as a gain.
 */
async function gainSince(a: Address, before: { usdc: bigint; shares: bigint[] }): Promise<bigint> {
  const after = await holdings(a);
  let g = after.usdc - before.usdc;
  for (let i = 0; i < shareTokens.length; i++) {
    const d = after.shares[i]! - before.shares[i]!;
    if (d === 0n) continue;
    const v = (await pub.readContract({ address: shareTokens[i]!, abi: A.vault, functionName: 'convertToAssets', args: [d > 0n ? d : -d] })) as bigint;
    g += d > 0n ? v : -v;
  }
  return g;
}
async function fund(a: Address, amount: bigint) {
  const b = (await pub.readContract({ address: dep.usdc, abi: A.usdc, functionName: 'balanceOf', args: [a] })) as bigint;
  if (b < amount) await must(a, dep.usdc, A.usdc, 'mint', [a, amount - b]);
}
async function allow(a: Address, spender: Address) {
  const al = (await pub.readContract({ address: dep.usdc, abi: A.usdc, functionName: 'allowance', args: [a, spender] })) as bigint;
  if (al < 10n ** 30n) await must(a, dep.usdc, A.usdc, 'approve', [spender, maxUint256]);
}
/** Redeem everything the vault lets out; maxRedeem shrinks by the next block as the price grows, so keep a hair back. */
async function exitAll(a: Address, vault: Address) {
  const max = (await pub.readContract({ address: vault, abi: A.vault, functionName: 'maxRedeem', args: [a] })) as bigint;
  if (max > 0n) await must(a, vault, A.vault, 'redeem', [(max * 9_999n) / 10_000n, a, a]);
}
const fmt = (x: bigint) => (Number(x) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 });

interface Outcome { attack: string; verdict: 'HELD' | 'FINDING'; detail: string }
const results: Outcome[] = [];
async function attack(name: string, run: () => Promise<string>, measured = true) {
  const before = measured ? await holdings(ATTACKER) : null;
  let detail: string;
  let verdict: Outcome['verdict'] = 'HELD';
  try {
    detail = await run();
    if (detail.startsWith('PERMITTED')) verdict = 'FINDING';
  } catch (e) {
    detail = `stopped: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`;
  }
  if (before) {
    const gain = await gainSince(ATTACKER, before);
    // A dollar, not a cent: a million held for the few blocks an attack takes earns its
    // share of the premium already accruing (about 0.02 at 6% a year), which is yield,
    // not an exploit. A sandwich that captured the premium it brackets would show
    // thousands.
    if (gain > 1_000_000n) verdict = 'FINDING';
    detail += ` · attacker ${gain >= 0n ? '+' : ''}${fmt(gain)} test dollars`;
  }
  results.push({ attack: name, verdict, detail });
  console.log(`${verdict === 'HELD' ? 'HELD   ' : 'FINDING'}  ${name}: ${detail}`);
}

async function main() {
  if ((await pub.getChainId()) !== 84_532) throw new Error('not Base Sepolia');
  if (forkRpc) {
    const t = createTestClient({ mode: 'anvil', chain: baseSepolia, transport: http(rpc) });
    for (const a of [ATTACKER, STRANGER, KYC, CEDANT_CAT, CEDANT_SURETY]) {
      await t.impersonateAccount({ address: a });
      await t.setBalance({ address: a, value: 10n ** 18n });
    }
  }
  // The attacker passed KYC like any investor: that is the realistic threat.
  if (!(await pub.readContract({ address: dep.complianceRegistry, abi: A.compliance, functionName: 'canReceive', args: [ATTACKER] }))) {
    await must(KYC, dep.complianceRegistry, A.compliance, 'setWhitelist', [ATTACKER, true]);
    await must(KYC, dep.complianceRegistry, A.compliance, 'setKycExpiry', [ATTACKER, BigInt(Math.floor(Date.now() / 1000) + 365 * 86400)]);
  }
  await fund(ATTACKER, 3_000_000n * D);

  const V06B = seed.books.V06B!;
  const V04B = seed.books.V04B!;
  const V03 = seed.books.V03!;
  const YIELD = seed.strategies.yield!;

  await attack('premium sandwich on a vault (Hylo-like): enter big, premium lands, leave', async () => {
    await allow(ATTACKER, V06B.vault);
    await must(ATTACKER, V06B.vault, A.vault, 'deposit', [1_000_000n * D, ATTACKER]);
    await fund(CEDANT_CAT, 100_000n * D);
    await allow(CEDANT_CAT, dep.premiumDistributor);
    await must(CEDANT_CAT, dep.premiumDistributor, A.distributor, 'receivePremium', [BigInt(V06B.pid), 100_000n * D]);
    await exitAll(ATTACKER, V06B.vault);
    return `100,000 of premium paid between entry and exit`;
  });

  await attack('donation sandwich on a strategy (Hylo-like): enter, donate, harvest, leave', async () => {
    await allow(ATTACKER, YIELD);
    await must(ATTACKER, YIELD, A.vault, 'deposit', [500_000n * D, ATTACKER]);
    await must(ATTACKER, dep.usdc, A.usdc, 'transfer', [YIELD, 50_000n * D]);
    await must(ATTACKER, YIELD, A.strategy, 'harvest', []);
    await exitAll(ATTACKER, YIELD);
    return `50,000 donated to the strategy, then out at once`;
  });

  await attack('donation to a vault to inflate its share price', async () => {
    await allow(ATTACKER, V04B.vault);
    await must(ATTACKER, V04B.vault, A.vault, 'deposit', [100_000n * D, ATTACKER]);
    await must(ATTACKER, dep.usdc, A.usdc, 'transfer', [V04B.vault, 50_000n * D]);
    await exitAll(ATTACKER, V04B.vault);
    return `50,000 donated while holding a third of the vault`;
  });

  await attack('deposit and withdraw 15 times, looking for rounding', async () => {
    await allow(ATTACKER, V04B.vault);
    for (let i = 0; i < 15; i++) {
      await must(ATTACKER, V04B.vault, A.vault, 'deposit', [BigInt(123_457 + i * 7_919) * D / 1000n, ATTACKER]);
      await exitAll(ATTACKER, V04B.vault);
    }
    return '15 round trips with odd amounts';
  });

  await attack('withdraw twice past the buffer', async () => {
    await allow(ATTACKER, V04B.vault);
    await must(ATTACKER, V04B.vault, A.vault, 'deposit', [400_000n * D, ATTACKER]);
    const max = (await pub.readContract({ address: V04B.vault, abi: A.vault, functionName: 'maxWithdraw', args: [ATTACKER] })) as bigint;
    await must(ATTACKER, V04B.vault, A.vault, 'withdraw', [max, ATTACKER, ATTACKER]);
    const why = await refused(ATTACKER, V04B.vault, A.vault, 'withdraw', [100_000n * D, ATTACKER, ATTACKER]);
    const left = (await pub.readContract({ address: V04B.vault, abi: A.vault, functionName: 'maxRedeem', args: [ATTACKER] })) as bigint;
    if (left > 0n) await must(ATTACKER, V04B.vault, A.vault, 'redeem', [left, ATTACKER, ATTACKER]);
    return why ? `second withdrawal refused: ${why}` : 'PERMITTED: a second withdrawal past the buffer went through';
  });

  // Live, the claim stays open until the committee decides it: the claims replay files real ones.
  if (forkRpc) await attack('run before a claim is decided', async () => {
    await allow(ATTACKER, V03.vault);
    await must(ATTACKER, V03.vault, A.vault, 'deposit', [100_000n * D, ATTACKER]);
    const now = (await pub.getBlock()).timestamp;
    await must(CEDANT_SURETY, dep.claimManager, A.claims, 'submitClaim', [V03.vault, BigInt(V03.pid), 200_000n * D, 0, keccak256(toHex(`attack-claim-${now}`)), now - 60n]);
    const max = (await pub.readContract({ address: V03.vault, abi: A.vault, functionName: 'maxWithdraw', args: [ATTACKER] })) as bigint;
    const why = await refused(ATTACKER, V03.vault, A.vault, 'withdraw', [10_000n * D, ATTACKER, ATTACKER]);
    return why ? `exit refused while the claim is open (maxWithdraw ${fmt(max)}): ${why}` : 'PERMITTED: an LP left with a claim pending';
  }, false);

  await attack('KYC bypass: redeem to, send to, approve a stranger', async () => {
    await allow(ATTACKER, V04B.vault);
    await must(ATTACKER, V04B.vault, A.vault, 'deposit', [10_000n * D, ATTACKER]);
    const s = (await pub.readContract({ address: V04B.vault, abi: A.vault, functionName: 'balanceOf', args: [ATTACKER] })) as bigint;
    const a = await refused(ATTACKER, V04B.vault, A.vault, 'redeem', [s / 2n, STRANGER, ATTACKER]);
    const b = await refused(ATTACKER, V04B.vault, A.vault, 'transfer', [STRANGER, s / 4n]);
    await must(ATTACKER, V04B.vault, A.vault, 'approve', [STRANGER, s]);
    const c = await refused(STRANGER, V04B.vault, A.vault, 'transferFrom', [ATTACKER, STRANGER, s / 4n]);
    const d = await refused(STRANGER, V04B.vault, A.vault, 'redeem', [s / 4n, STRANGER, ATTACKER]);
    const all = [a, b, c, d];
    return all.every(Boolean) ? `all four refused: ${all.join(', ')}` : `PERMITTED: ${['redeem to stranger', 'transfer', 'transferFrom', 'redeem by spender'].filter((_, i) => !all[i]).join(', ')}`;
  }, false);

  console.log(`\n${results.filter((r) => r.verdict === 'FINDING').length} findings out of ${results.length} attacks`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

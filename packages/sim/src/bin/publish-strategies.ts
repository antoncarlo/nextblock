/**
 * Publishes the test strategies on the simulation generation and puts them to work:
 * an exit queue for each, the simulation attested by the attester identity (the hash
 * of the strategy's pricing in prezzi.json, a model of ours, not Wavenure's),
 * publication by the syndicate, funding by the LPs to the soft cap and beyond,
 * activation, then the syndicate buys the vaults by the strategy's weights. Every step
 * reads the chain first and is skipped when done.
 *
 *   node --experimental-strip-types src/bin/publish-strategies.ts --prices <prezzi.json> --map <keys.map.json> \
 *     --deployment <84532-sim.json> --secret <.sim-keys.json> --state <seed-live-*.json> [--funding 600000]
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, keccak256, maxUint256, parseAbi, toHex, type Abi, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

import { fromInvocation } from '../util/invocation.ts';
import { loadSimKeys } from '../adapters/staging.ts';
import { decodeRevert } from '../adapters/anvil.ts';
import type { Strategy } from '../books/pricing.ts';

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${name}`);
}

const prices = JSON.parse(readFileSync(fromInvocation(arg('prices')), 'utf8')) as { strategies: Strategy[] };
const keyMap = JSON.parse(readFileSync(fromInvocation(arg('map')), 'utf8')) as { accounts: { id: string; address: Address }[] };
const dep = JSON.parse(readFileSync(fromInvocation(arg('deployment')), 'utf8'));
const state = JSON.parse(readFileSync(fromInvocation(arg('state')), 'utf8')) as { books: Record<string, { vault: Address }>; strategies: Record<string, Address> };
const FUNDING = BigInt(arg('funding', '600000')) * 1_000_000n;
const rpc = process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org';
const who = (id: string) => keyMap.accounts.find((a) => a.id === id)!.address;
const ID = {
  owner: who('safe-signer-2'), attester: who('safe-signer-3'), strategist: who('safe-signer-1'), kyc: who('kyc-operator'),
  lps: ['lp-whale', 'lp-holder-2', 'lp-recurring-1', 'lp-recurring-2', 'lp-panic-1', 'lp-panic-2', 'lp-levered', 'lp-smart-owner-1', 'lp-smart-owner-2'].map(who),
};

const A = {
  usdc: parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function mint(address,uint256)']),
  compliance: parseAbi(['function exitQueue(address) view returns (address)', 'function setApprovedVenue(address,bool)', 'function setExitQueue(address,address)', 'function canReceive(address) view returns (bool)', 'function setWhitelist(address,bool)', 'function setKycExpiry(address,uint64)']),
  ledger: parseAbi(['function syncHolder(address,address) returns (bool)']),
  factory: parseAbi(['function simulationReport(address) view returns (bytes32)', 'function attestSimulation(address,bytes32)', 'function publish(address)']),
  strategy: parseAbi(['function status() view returns (uint8)', 'function totalAssets() view returns (uint256)', 'function activate()', 'function deposit(uint256,address) returns (uint256)', 'function allocate(address,uint256,string) returns (uint256)', 'function positionValue(address) view returns (uint256)', 'function mandate() view returns ((uint16,uint16,uint8,uint16,uint16,uint64,uint256,uint256,bytes32))']),
  vault: parseAbi(['function maxDeposit(address) view returns (uint256)']),
};

const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
const keys = loadSimKeys(fromInvocation(arg('secret')));
const keyOf = new Map(keys.map((k) => [privateKeyToAccount(k).address.toLowerCase(), k] as const));
const wallet = (a: Address) => createWalletClient({ account: privateKeyToAccount(keyOf.get(a.toLowerCase())!), chain: baseSepolia, transport: http(rpc) });

async function send(from: Address, address: Address, abi: Abi, functionName: string, args: readonly unknown[], label: string) {
  let gas: bigint;
  try {
    await pub.simulateContract({ account: from, address, abi, functionName, args } as never);
    gas = (await pub.estimateContractGas({ account: from, address, abi, functionName, args } as never)) * 2n;
  } catch (e) {
    throw new Error(`${label}: refused before sending: ${decodeRevert(e)}`);
  }
  const hash = await wallet(from).writeContract({ address, abi, functionName, args, gas } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label}: reverted on chain (${hash})`);
  console.log(`  ok  ${label}  ${hash}`);
}

async function main() {
  const now = (await pub.getBlock()).timestamp;
  const queueArtifact = JSON.parse(readFileSync(new URL('../../../../contracts/out/RedemptionQueue.sol/RedemptionQueue.json', import.meta.url), 'utf8'));
  let lp = 0;
  for (const s of prices.strategies) {
    const addr = state.strategies[s.id];
    if (!addr) continue;
    console.log(`\n${s.name} · ${addr}`);

    // 1. Exit queue, bound in the registry by governance.
    let queue = (await pub.readContract({ address: dep.complianceRegistry, abi: A.compliance, functionName: 'exitQueue', args: [addr] })) as Address;
    if (/^0x0{40}$/i.test(queue)) {
      const hash = await wallet(ID.owner).deployContract({ abi: queueArtifact.abi, bytecode: queueArtifact.bytecode.object as Hex, args: [dep.protocolRoles, addr, 7n * 24n * 3600n] } as never);
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== 'success' || !r.contractAddress) throw new Error(`queue of ${s.name}: deploy failed (${hash})`);
      queue = r.contractAddress;
      console.log(`  ok  queue ${queue}  ${hash}`);
      await send(ID.owner, dep.complianceRegistry, A.compliance, 'setApprovedVenue', [queue, true], 'queue approved as venue');
      await send(ID.owner, dep.complianceRegistry, A.compliance, 'setExitQueue', [addr, queue], 'queue bound');
      await send(ID.owner, dep.shareTimeLedger, A.ledger, 'syncHolder', [addr, queue], 'ledger synced');
    }

    // 2. Simulation attested: the hash of this strategy's pricing (our model).
    const report = (await pub.readContract({ address: dep.strategyFactory, abi: A.factory, functionName: 'simulationReport', args: [addr] })) as Hex;
    let status = Number(await pub.readContract({ address: addr, abi: A.strategy, functionName: 'status' }));
    if (status === 0 && /^0x0{64}$/i.test(report)) {
      await send(ID.attester, dep.strategyFactory, A.factory, 'attestSimulation', [addr, keccak256(toHex(JSON.stringify(s)))], 'simulation attested');
    }
    // 3. Published by its syndicate.
    if (status === 0) {
      await send(ID.strategist, dep.strategyFactory, A.factory, 'publish', [addr], 'published');
      status = 1;
    }
    // 4. Funding by the LPs.
    if (status === 1) {
      for (let i = 0; i < 3; i++) {
        const nav = (await pub.readContract({ address: addr, abi: A.strategy, functionName: 'totalAssets' })) as bigint;
        if (nav >= FUNDING) break;
        const who2 = ID.lps[lp++ % ID.lps.length]!;
        const amt = (FUNDING - nav) / BigInt(3 - i);
        if (!(await pub.readContract({ address: dep.complianceRegistry, abi: A.compliance, functionName: 'canReceive', args: [who2] }))) {
          await send(ID.kyc, dep.complianceRegistry, A.compliance, 'setWhitelist', [who2, true], `KYC ${who2.slice(0, 8)}`);
          await send(ID.kyc, dep.complianceRegistry, A.compliance, 'setKycExpiry', [who2, now + 365n * 86400n], `KYC expiry ${who2.slice(0, 8)}`);
        }
        const bal = (await pub.readContract({ address: dep.usdc, abi: A.usdc, functionName: 'balanceOf', args: [who2] })) as bigint;
        if (bal < amt) await send(who2, dep.usdc, A.usdc, 'mint', [who2, amt - bal], `mint for ${who2.slice(0, 8)}`);
        const al = (await pub.readContract({ address: dep.usdc, abi: A.usdc, functionName: 'allowance', args: [who2, addr] })) as bigint;
        if (al < amt) await send(who2, dep.usdc, A.usdc, 'approve', [addr, maxUint256], `approve strategy for ${who2.slice(0, 8)}`);
        await send(who2, addr, A.strategy, 'deposit', [amt, who2], `LP ${who2.slice(0, 8)} subscribes ${amt / 1_000_000n}`);
      }
      await send(ID.strategist, addr, A.strategy, 'activate', [], 'activated (soft cap reached)');
      status = 2;
    }
    // 5. The syndicate buys the vaults, by weight, keeping the buffer floor.
    if (status === 2) {
      const nav = (await pub.readContract({ address: addr, abi: A.strategy, functionName: 'totalAssets' })) as bigint;
      for (const [id, w] of Object.entries(s.weights)) {
        const vault = state.books[id]?.vault;
        if (!vault) throw new Error(`no vault for ${id}`);
        // 89% invested, not 90: the floor is 10% of a NAV that keeps growing with the
        // premium the vaults earn, so a strategy filled to exactly 90% is refused a
        // few cents short of its last purchase (Strategy__BufferFloor, as it should).
        const target = (nav * BigInt(Math.round(w * 8_900))) / 10_000n;
        const held = (await pub.readContract({ address: addr, abi: A.strategy, functionName: 'positionValue', args: [vault] })) as bigint;
        if (held + 1_000_000n >= target) continue;
        let amount = target - held;
        const open = (await pub.readContract({ address: vault, abi: A.vault, functionName: 'maxDeposit', args: [addr] })) as bigint;
        if (amount > open) amount = open;
        // A vault with a claim undecided takes no new money from a strategy: it is
        // left for the swarm's syndicate to buy once the claim is decided.
        if (amount > 0n) {
          await send(ID.strategist, addr, A.strategy, 'allocate', [vault, amount, ''], `buys ${amount / 1_000_000n} of ${id}`).catch((e) =>
            console.log(`  --  ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`),
          );
        }
      }
    }
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

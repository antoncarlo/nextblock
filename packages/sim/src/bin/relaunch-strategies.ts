/**
 * Relaunches the strategies of the simulation generation on a new StrategyFactory: the
 * strategies of the new code take money at any time (a deposit made while a claim on a
 * held vault is undecided waits apart and becomes nbST after the decision) and carry a
 * larger hard cap. Same strategies, same sheets (Yield, High Yield, Prudent): only the
 * factory, the code and the cap change.
 *
 *   node --experimental-strip-types src/bin/relaunch-strategies.ts --map <keys.map.json> --secret <.sim-keys.json> \
 *     --deployment <84532-sim.json> --state <seed-live-*.json> --sheets <app/public/strategy-sheets> [--hard-cap 50000000]
 *
 * Then publish-strategies.ts publishes, funds and invests them. Every step reads the chain
 * first and is skipped when done. The old strategies keep working; the record and the
 * state point to the new ones (the old ones stay listed in the state as strategiesV1).
 *
 * Author: Anton Carlo Santoro
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, keccak256, parseAbi, parseEventLogs, toHex, type Abi, type Address, type Hex } from 'viem';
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
const depFile = fromInvocation(arg('deployment'));
const dep = JSON.parse(readFileSync(depFile, 'utf8'));
const stateFile = fromInvocation(arg('state'));
const state = JSON.parse(readFileSync(stateFile, 'utf8')) as { books: unknown; strategies: Record<string, Address>; strategiesV1?: Record<string, Address> };
const SHEETS = fromInvocation(arg('sheets'));
const HARD_CAP = BigInt(arg('hard-cap', '50000000')) * 1_000_000n;
const rpc = process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org';
const who = (id: string) => keyMap.accounts.find((a) => a.id === id)!.address;
const ID = { owner: who('safe-signer-2'), strategist: who('safe-signer-1'), kyc: who('kyc-operator') };

const A = {
  factory: parseAbi([
    'function deployer() view returns (address)',
    'function createStrategy(string,string,address,(uint16,uint16,uint8,uint16,uint16,uint64,uint256,uint256,bytes32)) returns (address)',
    'event StrategyCreated(address indexed strategy, address indexed syndicate, bytes32 indexed sheetHash, string name, string symbol, (uint16,uint16,uint8,uint16,uint16,uint64,uint256,uint256,bytes32) mandate)',
  ]),
  compliance: parseAbi(['function canReceive(address) view returns (bool)', 'function setWhitelist(address,bool)', 'function setKycExpiry(address,uint64)']),
};

const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc, { retryCount: 6, retryDelay: 800 }) });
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
  return r;
}

async function main() {
  if ((await pub.getChainId()) !== 84_532) throw new Error('not Base Sepolia');
  const now = (await pub.getBlock()).timestamp;

  // 1. The new factory (its constructor creates its StrategyDeployer).
  const isNew = await pub.readContract({ address: dep.strategyFactory, abi: A.factory, functionName: 'deployer' }).then(() => true, () => false);
  if (!isNew) {
    const art = JSON.parse(readFileSync(new URL('../../../../contracts/out/StrategyFactory.sol/StrategyFactory.json', import.meta.url), 'utf8'));
    const holds = dep.trancheFactory ?? dep.poolListing ?? dep.vaultFactory;
    const hash = await wallet(ID.owner).deployContract({
      abi: art.abi, bytecode: art.bytecode.object as Hex,
      args: [dep.protocolRoles, dep.usdc, dep.complianceRegistry, dep.shareTimeLedger, holds],
    } as never);
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success' || !r.contractAddress) throw new Error(`factory deploy failed (${hash})`);
    console.log(`  ok  StrategyFactory ${r.contractAddress}  ${hash}`);
    dep.strategyFactory = r.contractAddress;
    writeFileSync(depFile, JSON.stringify(dep, null, 2) + '\n');
    if (!state.strategiesV1) state.strategiesV1 = { ...state.strategies };
    state.strategies = {};
    writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n');
  }

  // 2. The same strategies, from their published sheets, with the new cap.
  const old = state.strategiesV1 ?? {};
  for (const [id, oldAddress] of Object.entries(old)) {
    if (state.strategies[id]) continue;
    const sheetPath = `${SHEETS}/${oldAddress.toLowerCase()}.json`;
    if (!existsSync(sheetPath)) throw new Error(`no sheet for ${id} at ${sheetPath}`);
    const raw = readFileSync(sheetPath, 'utf8');
    const s = JSON.parse(raw) as { id: string; name: string; weights: Record<string, number>; maxWeightBps: number };
    const sheet = keccak256(toHex(raw));
    if (sheet !== keccak256(toHex(JSON.stringify(s)))) throw new Error(`sheet of ${id} is not in canonical form`);
    const r = await send(ID.strategist, dep.strategyFactory, A.factory, 'createStrategy', [
      `NextBlock ${s.name}`, `nbST-${s.id.toUpperCase()}`, ID.strategist,
      [Math.min(10_000, s.maxWeightBps + 500), 1_000, Object.keys(s.weights).length, 100, 1_000, 30n * 24n * 3600n, 100_000n * 1_000_000n, HARD_CAP, sheet],
    ], `strategy ${s.name}`);
    const address = parseEventLogs({ abi: A.factory, eventName: 'StrategyCreated', logs: r.logs })[0]!.args.strategy;
    state.strategies[id] = address;
    writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n');
    copyFileSync(sheetPath, `${SHEETS}/${address.toLowerCase()}.json`);
    if (!(await pub.readContract({ address: dep.complianceRegistry, abi: A.compliance, functionName: 'canReceive', args: [address] }))) {
      await send(ID.kyc, dep.complianceRegistry, A.compliance, 'setWhitelist', [address, true], `KYC ${s.name}`);
      await send(ID.kyc, dep.complianceRegistry, A.compliance, 'setKycExpiry', [address, now + 365n * 86_400n], `KYC expiry ${s.name}`);
    }
  }
  // A prices file publish-strategies.ts can read: the sheets themselves.
  const strategies = Object.values(state.strategies).map((a) => JSON.parse(readFileSync(`${SHEETS}/${a.toLowerCase()}.json`, 'utf8')));
  writeFileSync(`${stateFile.replace(/\.json$/, '')}-sheets.json`, JSON.stringify({ strategies }, null, 2));
  console.log(`\nfactory ${dep.strategyFactory}\n${Object.entries(state.strategies).map(([k, v]) => `${k} ${v}`).join('\n')}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

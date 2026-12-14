/**
 * The L3 campaign, rehearsed on a local fork of Base Sepolia.
 *
 * Same contracts, same addresses, same roster as the live run, with one difference:
 * the node signs for the simulation identities by impersonation, so no key is read
 * and nothing reaches the public chain. The fork is prepared the way the operator
 * prepares Base Sepolia before a live run (gas, the roles still missing, USDC, KYC,
 * approvals), so a finding here is one the live run would also produce.
 *
 *   anvil --fork-url https://sepolia.base.org --chain-id 84532 --port 8645
 *   node --experimental-strip-types src/bin/live-fork.ts \
 *     --map <keys.map.json> --deployment <84532-staging.json> [--rpc http://127.0.0.1:8645] [--actions 200]
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createTestClient, createWalletClient, http, keccak256, maxUint256, parseAbi, toHex, type Address } from 'viem';
import { baseSepolia } from 'viem/chains';

import { makeChainClient, type Deployment } from '../adapters/anvil.ts';
import { buildRoster, type Addresses } from '../agents/roster.ts';
import { runScenario } from '../runner.ts';
import { SCENARIOS } from '../scenarios/index.ts';
import { toJUnit, type Finding } from '../report/finding.ts';
import { fromInvocation } from '../util/invocation.ts';
import { writeRunReport } from '../report/write.ts';
import type { ActionLog } from '../runner.ts';
import { rosterFromMap, EXTRA_ROLES, type KeyMap } from './roster-map.ts';

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${name}`);
}

const rpc = arg('rpc', 'http://127.0.0.1:8645');
const keyMap = JSON.parse(readFileSync(fromInvocation(arg('map')), 'utf8')) as KeyMap;
const dep = JSON.parse(readFileSync(fromInvocation(arg('deployment')), 'utf8'));
const maxActions = Number(arg('actions', '200'));
const seed = arg('seed', `fork-${Date.now()}`);
const gasMarginPct = Number(arg('gas-margin', '130'));
const ticketMax = Number(arg('ticket-max', '20'));

const ROLES = parseAbi([
  'function hasRole(bytes32,address) view returns (bool)',
  'function grantRole(bytes32,address)',
]);
const USDC = parseAbi([
  'function masterMinter() view returns (address)',
  'function configureMinter(address,uint256) returns (bool)',
  'function mint(address,uint256) returns (bool)',
  'function approve(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
]);
const COMPLIANCE = parseAbi([
  'function setWhitelist(address,bool)',
  'function setKycExpiry(address,uint64)',
  'function canReceive(address) view returns (bool)',
]);

async function main() {
  const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
  const test = createTestClient({ mode: 'anvil', chain: baseSepolia, transport: http(rpc) });
  const chainId = await pub.getChainId();
  if (chainId !== 84_532) throw new Error(`the fork reports chain ${chainId}; start anvil with --chain-id 84532`);
  // A public node would refuse impersonation; asking for it is how a fork is told apart.
  await test.impersonateAccount({ address: '0x0000000000000000000000000000000000000001' }).catch(() => {
    throw new Error('this endpoint is not an anvil fork: refusing to run the rehearsal against it');
  });

  const { specs, roleOf } = rosterFromMap(keyMap);
  const everyone = [...new Set([...specs.map((s) => s.address), ...keyMap.accounts.map((a) => a.address as Address)])];
  const as = (address: Address) => createWalletClient({ account: address, chain: baseSepolia, transport: http(rpc) });
  const wait = (hash: `0x${string}`) => pub.waitForTransactionReceipt({ hash });

  // 1. Gas.
  for (const a of everyone) {
    await test.impersonateAccount({ address: a });
    await test.setBalance({ address: a, value: 10n ** 18n });
  }

  // 2. Roles still missing, granted by the timelock as governance would (or by the
  //    owner, on a generation that has no timelock).
  const timelock = (dep.protocolTimelock ?? dep.owner) as Address;
  await test.impersonateAccount({ address: timelock });
  await test.setBalance({ address: timelock, value: 10n ** 18n });
  for (const [address, role] of roleOf) {
    const hash = keccak256(toHex(role));
    const has = await pub.readContract({ address: dep.protocolRoles, abi: ROLES, functionName: 'hasRole', args: [hash, address] });
    if (!has) {
      await wait(await as(timelock).writeContract({ address: dep.protocolRoles, abi: ROLES, functionName: 'grantRole', args: [hash, address] } as never));
      console.log(`granted ${role} to ${address}`);
    }
  }

  // 3. USDC, minted on the fork through Circle's own minter path.
  const usdc = dep.usdc as Address;
  const lps = specs.filter((s) => s.id.startsWith('A11')).map((s) => s.address);
  const payers = specs.filter((s) => s.role === 'AUTHORIZED_CEDANT' || s.role === 'PREMIUM_DEPOSITOR').map((s) => s.address);
  // Circle's USDC is minted through its master minter; the simulation generation's
  // test dollar was minted at deploy, so there is nothing to add.
  const masterMinter = (await pub.readContract({ address: usdc, abi: USDC, functionName: 'masterMinter' }).catch(() => null)) as Address | null;
  if (masterMinter) {
    const minter = '0x000000000000000000000000000000000000beef' as Address;
    for (const a of [masterMinter, minter]) {
      await test.impersonateAccount({ address: a });
      await test.setBalance({ address: a, value: 10n ** 18n });
    }
    await wait(await as(masterMinter).writeContract({ address: usdc, abi: USDC, functionName: 'configureMinter', args: [minter, 10n ** 15n] } as never));
    for (const a of [...lps, ...payers]) {
      await wait(await as(minter).writeContract({ address: usdc, abi: USDC, functionName: 'mint', args: [a, 1_000_000_000n] } as never));
    }
  }

  // 4. KYC for the LPs, by the KYC operator of the roster.
  const kyc = specs.find((s) => s.role === 'KYC_OPERATOR')!.address;
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 365 * 24 * 3600);
  for (const lp of lps) {
    const ok = await pub.readContract({ address: dep.complianceRegistry, abi: COMPLIANCE, functionName: 'canReceive', args: [lp] });
    if (ok) continue;
    await wait(await as(kyc).writeContract({ address: dep.complianceRegistry, abi: COMPLIANCE, functionName: 'setWhitelist', args: [lp, true] } as never));
    await wait(await as(kyc).writeContract({ address: dep.complianceRegistry, abi: COMPLIANCE, functionName: 'setKycExpiry', args: [lp, expiry] } as never));
  }

  // 5. Approvals: LPs to the vault, payers to the distributor.
  for (const lp of lps) await wait(await as(lp).writeContract({ address: usdc, abi: USDC, functionName: 'approve', args: [dep.vault, maxUint256] } as never));
  for (const p of payers) await wait(await as(p).writeContract({ address: usdc, abi: USDC, functionName: 'approve', args: [dep.premiumDistributor, maxUint256] } as never));
  console.log(`fork prepared: ${everyone.length} identities, ${lps.length} LPs funded, ${roleOf.size} role holders`);

  const addr: Addresses = {
    vault: dep.vault,
    allocator: dep.vaultAllocator,
    claims: dep.claimManager,
    compliance: dep.complianceRegistry,
    portfolios: dep.portfolioRegistry,
    navOracle: dep.navOracle,
    factory: dep.vaultFactory,
    timelock: dep.protocolTimelock ?? dep.vault,
    distributor: dep.premiumDistributor,
    strategyFactory: dep.strategyFactory,
    ticketMax,
  };
  const deployment: Deployment = {
    strategyFactory: dep.strategyFactory,
    premiumDistributor: dep.premiumDistributor,
    vault: dep.vault, vaultAllocator: dep.vaultAllocator, claimManager: dep.claimManager,
    complianceRegistry: dep.complianceRegistry, portfolioRegistry: dep.portfolioRegistry,
    navOracle: dep.navOracle, vaultFactory: dep.vaultFactory, mockUSDC: usdc,
  };
  const client = makeChainClient(rpc, deployment, addr, lps[0]!, { keys: [], chain: baseSepolia, impersonate: specs.map((s) => s.address), holders: lps, gasMarginPct });

  console.log(`running ${maxActions} actions across ${specs.length} agents, seed ${seed}`);
  const actionLog: ActionLog[] = [];
  const started = new Date();
  const result = await runScenario(client, {
    onAction: (a) => {
      actionLog.push(a);
      console.log(`  ${String(a.index).padStart(4)} ${a.agent.padEnd(24)} ${a.outcome === 'success' ? 'ok ' : 'rev'} ${a.intent}`);
    }, scenario: SCENARIOS.S1, seed, chainId: 84_532, agents: buildRoster(specs, addr), trackedVault: dep.vault, maxActions });
  const reportDir = writeRunReport({ root: fileURLToPath(new URL('../../reports', import.meta.url)), seed: seed, network: 'fork-base-sepolia', deployment: arg('deployment'), started, actions: actionLog, findings: result.findings, explorer: 'https://sepolia.basescan.org' });
  console.log(`report: ${reportDir}`);
  report(result.findings, result.actionsAttempted, result.haltedEarly);
}

export function report(findings: Finding[], attempted: number, halted: boolean): void {
  const harness = findings.filter((f) => (f.observed ?? '').startsWith('HARNESS'));
  const protocol = findings.filter((f) => !(f.observed ?? '').startsWith('HARNESS'));
  console.log(`actions attempted: ${attempted}`);
  console.log(`halted early:      ${halted}`);
  console.log(`protocol findings: ${protocol.length}`);
  console.log(`harness findings:  ${harness.length}`);
  const by = new Map<string, Finding[]>();
  for (const f of findings) {
    const k = `${f.severity} ${f.kind} · ${f.summary}`;
    by.set(k, [...(by.get(k) ?? []), f]);
  }
  for (const [k, fs] of [...by.entries()].sort()) {
    console.log(`  ${fs.length}× ${k}`);
    console.log(`      ${fs[0]!.agent}: ${(fs[0]!.observed ?? '').split('\n')[0]!.slice(0, 220)}`);
  }
  if (process.argv.includes('--junit') && protocol.length > 0) console.log(toJUnit(protocol, 'fork-base-sepolia'));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

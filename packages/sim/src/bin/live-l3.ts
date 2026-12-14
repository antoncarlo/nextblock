/**
 * The L3 campaign, against Base Sepolia.
 *
 * The same run loop as the Anvil campaign, pointed at staging with the real
 * simulation identities. The keys are read from `.sim-keys.json` at run time on
 * the operator's machine — this file never contains one and never prints one.
 *
 * It assumes the two setup steps that come before it have already run:
 *   fund-sim-wallets.mjs   — ETH and USDC to the 26 identities
 *   grant-sim-roles.mjs    — the ten roles to the simulation roster
 * Without those, every role-gated action is refused for lack of a role and the
 * run is a page of false findings. This script checks neither: they are the
 * operator's to run, and re-checking them here would only duplicate the guards
 * those scripts already carry.
 *
 * What it does do before the campaign is confirm the secret file and the public
 * key map came from the same seed, and onboard the LPs through the KYC
 * operator's key. Both are cheap and both prevent a whole run of false findings.
 *
 *   export BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
 *   node --experimental-strip-types src/bin/live-l3.ts \
 *     --map <keys.map.json> --secret <.sim-keys.json> \
 *     --deployment <84532-staging.json> [--actions 300]
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createWalletClient, createPublicClient, http, parseAbi, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

import { loadSimKeys, assertSeedMatches } from '../adapters/staging.ts';
import { makeChainClient, type Deployment } from '../adapters/anvil.ts';
import { buildRoster, type Addresses, type AgentSpec } from '../agents/roster.ts';
import { runScenario } from '../runner.ts';
import { SCENARIOS } from '../scenarios/index.ts';
import { toJUnit, type Finding } from '../report/finding.ts';
import { fromInvocation } from '../util/invocation.ts';
import { writeRunReport } from '../report/write.ts';
import type { ActionLog } from '../runner.ts';
import { rosterFromMap, type KeyMap } from './roster-map.ts';

const BASE_SEPOLIA = 84_532;

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${name}`);
}

const rpcUrlRaw = process.env.BASE_SEPOLIA_RPC_URL ?? process.env.RPC_URL;
if (!rpcUrlRaw) throw new Error('BASE_SEPOLIA_RPC_URL is not set');
const rpcUrl: string = rpcUrlRaw;

// Paths are written relative to where the command was typed, not to the npm workspace.
const mapFile = fromInvocation(arg('map'));
const secretFile = fromInvocation(arg('secret'));
const deploymentFile = fromInvocation(arg('deployment'));
const maxActions = Number(arg('actions', '300'));
// 20 dollars on the generation settled in Circle USDC; tens of thousands on the
// simulation generation (deployments/84532-sim.json), whose test dollar is minted.
const ticketMax = Number(arg('ticket-max', '20'));

const keyMap = JSON.parse(readFileSync(mapFile, 'utf8'));
const dep = JSON.parse(readFileSync(deploymentFile, 'utf8'));
const usdcAddr = (dep.usdc ?? dep.mockUSDC) as Address;

// Confirm the two files are from one seed before anything is signed. A map
// paired with the wrong secret would sign as the wrong addresses and every
// action would be refused — a whole campaign of false findings this prevents.
assertSeedMatches(secretFile, keyMap.mnemonicFingerprint);

const addr: Addresses = {
  vault: dep.vault,
  allocator: dep.vaultAllocator,
  claims: dep.claimManager,
  compliance: dep.complianceRegistry,
  portfolios: dep.portfolioRegistry,
  navOracle: dep.navOracle,
  factory: dep.vaultFactory,
  timelock: dep.protocolTimelock ?? dep.owner ?? dep.vault,
  distributor: dep.premiumDistributor,
  strategyFactory: dep.strategyFactory,
  ticketMax,
};

const COMPLIANCE_ABI = parseAbi([
  'function setWhitelist(address user, bool allowed)',
  'function setKycExpiry(address user, uint64 expiry)',
  'function canReceive(address) view returns (bool)',
]);
const ERC20_ABI = parseAbi([
  'function approve(address,uint256) returns (bool)',
  'function allowance(address,address) view returns (uint256)',
]);

async function main() {
  const { specs } = rosterFromMap(keyMap as KeyMap);
  const lps = specs.filter((s) => s.id.startsWith('A11')).map((s) => s.address);

  // The keys, read once, kept nowhere else. loadSimKeys validates their shape
  // and never echoes a value.
  const keys = loadSimKeys(secretFile);

  const publicClient = createPublicClient({ chain: baseSepolia, transport: http(rpcUrl) });
  const chainId = await publicClient.getChainId();
  if (chainId !== BASE_SEPOLIA) {
    throw new Error(`the endpoint reports chain ${chainId}, not Base Sepolia (${BASE_SEPOLIA})`);
  }

  // Onboard the LPs through the KYC operator, whose key is among those loaded.
  // Done here rather than by an agent because it is a precondition of the run,
  // not an action under test: an LP that cannot subscribe makes A11 a no-op.
  const kycAccount = keyMap.accounts.find((a: { role?: string }) => a.role === 'KYC_OPERATOR_ROLE');
  const kycKey = keys.find((k) => privateKeyToAccount(k).address.toLowerCase() === kycAccount.address.toLowerCase());
  if (!kycKey) throw new Error('the KYC operator key is not in the secret file');
  const kyc = createWalletClient({ account: privateKeyToAccount(kycKey), chain: baseSepolia, transport: http(rpcUrl) });
  const wait = (hash: `0x${string}`) => publicClient.waitForTransactionReceipt({ hash });

  console.log(`onboarding ${lps.length} LPs through the KYC operator...`);
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 365 * 24 * 3600);
  for (const lp of lps) {
    const eligible = await publicClient.readContract({ address: dep.complianceRegistry, abi: COMPLIANCE_ABI, functionName: 'canReceive', args: [lp] });
    if (eligible) continue;
    await wait(await kyc.writeContract({ address: dep.complianceRegistry, abi: COMPLIANCE_ABI, functionName: 'setWhitelist', args: [lp, true] } as never));
    await wait(await kyc.writeContract({ address: dep.complianceRegistry, abi: COMPLIANCE_ABI, functionName: 'setKycExpiry', args: [lp, expiry] } as never));
  }

  // Approvals, signed by each LP and payer with its own key: without them every
  // subscription and every premium would be refused for allowance, not for a rule.
  const byAddress = new Map(keys.map((k) => [privateKeyToAccount(k).address.toLowerCase(), k] as const));
  const payers = specs.filter((s) => s.role === 'AUTHORIZED_CEDANT' || s.role === 'PREMIUM_DEPOSITOR').map((s) => s.address);
  for (const [owner, spender] of [...lps.map((a) => [a, dep.vault] as const), ...payers.map((a) => [a, dep.premiumDistributor] as const)]) {
    const allowance = await publicClient.readContract({ address: usdcAddr, abi: ERC20_ABI, functionName: 'allowance', args: [owner, spender] });
    if ((allowance as bigint) > 10n ** 30n) continue;
    const key = byAddress.get(owner.toLowerCase());
    if (!key) throw new Error(`no key for ${owner} in the secret file`);
    const w = createWalletClient({ account: privateKeyToAccount(key), chain: baseSepolia, transport: http(rpcUrl) });
    await wait(await w.writeContract({ address: usdcAddr, abi: ERC20_ABI, functionName: 'approve', args: [spender, 2n ** 255n] } as never));
  }

  const deployment: Deployment = {
    strategyFactory: dep.strategyFactory,
    premiumDistributor: dep.premiumDistributor,
    vault: dep.vault, vaultAllocator: dep.vaultAllocator, claimManager: dep.claimManager,
    complianceRegistry: dep.complianceRegistry, portfolioRegistry: dep.portfolioRegistry,
    navOracle: dep.navOracle, vaultFactory: dep.vaultFactory, mockUSDC: usdcAddr,
  };

  const client = makeChainClient(rpcUrl, deployment, addr, lps[0]!, { keys, chain: baseSepolia, holders: lps, gasMarginPct: 130 });
  const agents = buildRoster(specs, addr);

  console.log(`\nrunning ${maxActions} actions across ${agents.length} agents on Base Sepolia...\n`);
  const actionLog: ActionLog[] = [];
  const started = new Date();
  const result = await runScenario(client, {
    onAction: (a) => {
      actionLog.push(a);
      console.log(`  ${String(a.index).padStart(4)} ${a.agent.padEnd(24)} ${a.outcome === 'success' ? 'ok ' : 'rev'} ${a.intent}`);
    },
    scenario: SCENARIOS.S1,
    seed: `l3-${Date.now()}`,
    chainId: BASE_SEPOLIA,
    agents,
    trackedVault: dep.vault,
    maxActions,
  });

  const reportDir = writeRunReport({ root: fileURLToPath(new URL('../../reports', import.meta.url)), seed: `l3-${started.getTime()}`, network: 'base-sepolia', deployment: deploymentFile, started, actions: actionLog, findings: result.findings, explorer: 'https://sepolia.basescan.org' });
  console.log(`report: ${reportDir}`);

  const harness = result.findings.filter((f: Finding) => (f.observed ?? '').startsWith('HARNESS'));
  const protocol = result.findings.filter((f: Finding) => !(f.observed ?? '').startsWith('HARNESS'));

  console.log(`actions attempted: ${result.actionsAttempted}`);
  console.log(`halted early:      ${result.haltedEarly}`);
  console.log(`protocol findings: ${protocol.length}`);
  console.log(`harness findings:  ${harness.length}`);

  const byKind = new Map<string, number>();
  for (const f of protocol) byKind.set(`${f.severity} ${f.kind}`, (byKind.get(`${f.severity} ${f.kind}`) ?? 0) + 1);
  for (const [k, n] of [...byKind.entries()].sort()) console.log(`  ${k}: ${n}`);

  if (protocol.length > 0) {
    console.log('\n--- JUnit ---');
    console.log(toJUnit(protocol, 'live-base-sepolia'));
  }

  process.exit(protocol.some((f) => f.severity === 'P0' || f.severity === 'P1') ? 1 : 0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

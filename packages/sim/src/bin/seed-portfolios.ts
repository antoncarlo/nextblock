/**
 * Turns the priced test portfolios (portafogli-test/prezzi.json) into real books on a
 * generation of the protocol: one vault per book, the book submitted by its cedant,
 * reviewed, approved and put on risk by the syndicate, bound to its vault, funded by
 * the LPs, the capital allocated to it, the premium paid; then the strategies are
 * recorded as drafts. Every step reads the chain first and is skipped when already
 * done, so a run that stops can be run again.
 *
 *   node --experimental-strip-types src/bin/seed-portfolios.ts --prices <prezzi.json> \
 *     --map <keys.map.json> --deployment <84532-sim.json> (--secret <.sim-keys.json> | --fork <rpc>) [--capital 300000]
 *
 * With --fork the node signs by impersonation (a local anvil fork, no key read).
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  createPublicClient, createTestClient, createWalletClient, http, keccak256, maxUint256, parseAbi, parseEventLogs, toHex,
  type Abi, type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

import { fromInvocation } from '../util/invocation.ts';
import { loadSimKeys } from '../adapters/staging.ts';
import { decodeRevert } from '../adapters/anvil.ts';
import type { PricedBook, Strategy } from '../books/pricing.ts';
import { VAULT_MANAGEMENT_FEE_BPS } from '../books/fees.ts';

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${name}`);
}

const prices = JSON.parse(readFileSync(fromInvocation(arg('prices')), 'utf8')) as { books: PricedBook[]; strategies: Strategy[] };
const keyMap = JSON.parse(readFileSync(fromInvocation(arg('map')), 'utf8')) as { accounts: { id: string; address: Address }[] };
const deploymentFile = fromInvocation(arg('deployment'));
const dep = JSON.parse(readFileSync(deploymentFile, 'utf8'));
const forkRpc = process.argv.includes('--fork') ? arg('fork') : null;
const rpc = forkRpc ?? process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org';
const CAPITAL = BigInt(arg('capital', '300000')) * 1_000_000n;
const YEAR = 365n * 24n * 3600n;

const who = (id: string): Address => {
  const a = keyMap.accounts.find((x) => x.id === id);
  if (!a) throw new Error(`no identity ${id} in the key map`);
  return a.address;
};
const ID = {
  curator: who('curator'), allocator: who('allocator'), kyc: who('kyc-operator'), strategist: who('safe-signer-1'),
  owner: who('safe-signer-2'), cedantSurety: who('cedant-1'), cedantCat: who('cedant-2'), cedantAviation: who('cedant-3'),
  lps: ['lp-holder-1', 'lp-holder-2', 'lp-recurring-1', 'lp-recurring-2', 'lp-panic-1', 'lp-panic-2', 'lp-whale', 'lp-levered', 'lp-smart-owner-1', 'lp-smart-owner-2'].map(who),
};

const A = {
  roles: parseAbi(['function hasRole(bytes32,address) view returns (bool)']),
  usdc: parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function mint(address,uint256)']),
  factory: parseAbi(['function createVault(string,string,string,address,uint256,uint256) returns (address)', 'function createDedicatedVault(string,string,string,address,uint256,uint256) returns (address)', 'function isVault(address) view returns (bool)', 'event VaultCreated(address indexed vault, string name, string symbol, string vaultName, address indexed vaultManager, uint256 bufferRatioBps, uint256 managementFeeBps)']),
  vault: parseAbi(['function underwritingCapacity() view returns (uint256)', 'function vaultAllocator() view returns (address)', 'function setVaultAllocator(address)', 'function vaultManager() view returns (address)', 'function assignSyndicate(address)', 'function deposit(uint256,address) returns (uint256)', 'function totalAssets() view returns (uint256)', 'function portfolioAllocation(uint256) view returns (uint256)']),
  portfolios: parseAbi(['function submitPortfolio((string,string,bytes32,string,string,uint8,uint256,uint256,uint64,uint64)) returns (uint256)', 'function startReview(uint256)', 'function approvePortfolio(uint256,uint16)', 'function activatePortfolio(uint256)', 'function getPortfolio(uint256) view returns ((uint256,address,string,string,bytes32,string,string,uint8,uint256,uint256,uint16,uint64,uint64,uint8,uint64,uint64))', 'event PortfolioSubmitted(uint256 indexed portfolioId, address indexed cedant, uint8 structureType, uint256 coverageLimit, uint256 cededPremium, uint64 inceptionTime, uint64 expiryTime)']),
  distributor: parseAbi(['function portfolioVault(uint256) view returns (address)', 'function setPortfolioVault(uint256,address)', 'function receivePremium(uint256,uint256)', 'function premiumOwed(uint256) view returns (uint256)']),
  allocator: parseAbi(['function proposeAllocation(address,uint256,uint256) returns (uint256)', 'function executeAllocation(uint256)']),
  compliance: parseAbi(['function canReceive(address) view returns (bool)', 'function setWhitelist(address,bool)', 'function setKycExpiry(address,uint64)']),
  strategies: parseAbi(['function createStrategy(string,string,address,(uint16,uint16,uint8,uint16,uint16,uint64,uint256,uint256,bytes32)) returns (address)', 'event StrategyCreated(address indexed strategy, address indexed syndicate, bytes32 indexed sheetHash, string name, string symbol, (uint16,uint16,uint8,uint16,uint16,uint64,uint256,uint256,bytes32) mandate)']),
};

const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
const keys = forkRpc ? [] : loadSimKeys(fromInvocation(arg('secret')));
const keyOf = new Map(keys.map((k) => [privateKeyToAccount(k).address.toLowerCase(), k] as const));
function signer(address: Address) {
  if (forkRpc) return createWalletClient({ account: address, chain: baseSepolia, transport: http(rpc) });
  const k = keyOf.get(address.toLowerCase());
  if (!k) throw new Error(`no key for ${address}`);
  return createWalletClient({ account: privateKeyToAccount(k), chain: baseSepolia, transport: http(rpc) });
}

/**
 * One write, simulated first (so a refusal says why), with a 100% gas margin, and its
 * receipt checked. 30% was not enough for a premium paid after inception (finding
 * SIM-02: 620,995 used against a 624,087 limit, the estimate taken one block earlier).
 */
async function send(from: Address, address: Address, abi: Abi, functionName: string, args: readonly unknown[], label: string) {
  let gas: bigint;
  let result: unknown;
  try {
    const sim = await pub.simulateContract({ account: from, address, abi, functionName, args } as never);
    result = (sim as { result: unknown }).result;
    gas = (await pub.estimateContractGas({ account: from, address, abi, functionName, args } as never)) * 2n;
  } catch (e) {
    throw new Error(`${label}: refused before sending: ${decodeRevert(e)}`);
  }
  const hash = await signer(from).writeContract({ address, abi, functionName, args, gas } as never);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${label}: reverted on chain (${hash})`);
  console.log(`  ok  ${label}  ${hash}`);
  return { result, receipt };
}

const statePath = fileURLToPath(new URL(`../../reports/seed-${forkRpc ? 'fork' : 'live'}-${String(dep.protocolRoles).slice(2, 10)}.json`, import.meta.url));
mkdirSync(join(statePath, '..'), { recursive: true });
const state: { books: Record<string, { vault?: Address; pid?: string }>; strategies: Record<string, Address> } = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, 'utf8'))
  : { books: {}, strategies: {} };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2));

const LINE: Record<string, string> = { V03: 'Surety', V04: 'Property cat', V05: 'Property cat', V06: 'Marine', V07: 'Aviation', V08: 'Aviation' };
const cedantFor = (id: string) => (id.startsWith('V07') || id.startsWith('V08') ? ID.cedantAviation : id === 'V03' ? ID.cedantSurety : ID.cedantCat);

async function ensureUsdc(holder: Address, amount: bigint) {
  const bal = (await pub.readContract({ address: dep.usdc, abi: A.usdc, functionName: 'balanceOf', args: [holder] })) as bigint;
  if (bal < amount) await send(holder, dep.usdc, A.usdc, 'mint', [holder, amount - bal], `mint ${(amount - bal) / 1_000_000n} test dollars to ${holder.slice(0, 8)}`);
}
async function ensureAllowance(holder: Address, spender: Address) {
  const a = (await pub.readContract({ address: dep.usdc, abi: A.usdc, functionName: 'allowance', args: [holder, spender] })) as bigint;
  if (a < 10n ** 30n) await send(holder, dep.usdc, A.usdc, 'approve', [spender, maxUint256], `approve ${spender.slice(0, 8)} for ${holder.slice(0, 8)}`);
}

async function main() {
  if ((await pub.getChainId()) !== 84_532) throw new Error('not Base Sepolia (or a fork of it with --chain-id 84532)');
  if (forkRpc) {
    const t = createTestClient({ mode: 'anvil', chain: baseSepolia, transport: http(rpc) });
    for (const a of [ID.curator, ID.allocator, ID.kyc, ID.strategist, ID.owner, ID.cedantSurety, ID.cedantCat, ID.cedantAviation, ...ID.lps]) {
      await t.impersonateAccount({ address: a });
      await t.setBalance({ address: a, value: 10n ** 18n });
    }
  }
  const OWNER_ROLE = keccak256(toHex('OWNER_ROLE'));
  if (!(await pub.readContract({ address: dep.protocolRoles, abi: A.roles, functionName: 'hasRole', args: [OWNER_ROLE, ID.owner] }))) {
    throw new Error(`safe-signer-2 (${ID.owner}) does not hold OWNER_ROLE on this generation: the operator grants it once (grantRole on ${dep.protocolRoles}).`);
  }

  // --books V01,V02 seeds those books only (each on its own capital, --capital); by
  // default every book the strategies hold.
  const only = process.argv.includes('--books') ? new Set(arg('books').split(',')) : null;
  const wanted = only ?? new Set(prices.strategies.flatMap((s) => Object.keys(s.weights)));
  const books = prices.books.filter((b) => wanted.has(b.id) && b.insurable);
  const now = (await pub.getBlock()).timestamp;
  let lp = 0;

  for (const b of books) {
    console.log(`\n${b.id} · ${b.name}`);
    const s = (state.books[b.id] ??= {});
    const coverage = (CAPITAL * BigInt(Math.round(b.coveragePerCapital * 1e6))) / 1_000_000n;
    const premium = (CAPITAL * BigInt(Math.round(b.premiumPerCapital * 1e6))) / 1_000_000n;

    const cedant = cedantFor(b.id);
    // One book, one vault: a vault dedicated to the book's cedant, where the
    // percentage concentration limits do not apply (a single tranche is concentrated
    // by construction) and the absolute ceilings still do. Created by governance.
    if (!s.vault) {
      const { receipt } = await send(ID.owner, dep.vaultFactory, A.factory, 'createDedicatedVault', [`NextBlock ${b.id}`, `nbRV-${b.id}`, b.name, cedant, 1000n, VAULT_MANAGEMENT_FEE_BPS], `vault ${b.id}`);
      s.vault = parseEventLogs({ abi: A.factory, eventName: 'VaultCreated', logs: receipt.logs })[0]!.args.vault;
      save();
    }
    const vault = s.vault!;
    // A dedicated vault is born with no syndicate: governance assigns the curator, once.
    const manager = (await pub.readContract({ address: vault, abi: A.vault, functionName: 'vaultManager' })) as Address;
    if (/^0x0{40}$/i.test(manager)) await send(ID.owner, vault, A.vault, 'assignSyndicate', [ID.curator], `syndicate of ${b.id}`);
    const current = (await pub.readContract({ address: vault, abi: A.vault, functionName: 'vaultAllocator' })) as Address;
    if (current.toLowerCase() !== String(dep.vaultAllocator).toLowerCase()) {
      await send(ID.owner, vault, A.vault, 'setVaultAllocator', [dep.vaultAllocator], `allocator of ${b.id}`);
    }

    if (!s.pid) {
      const structure = b.kind === 'parametric' ? 3 : b.kind === 'excess of loss' ? 1 : 0;
      const { receipt } = await send(cedant, dep.portfolioRegistry, A.portfolios, 'submitPortfolio', [[
        b.name, 'sim:test-portfolios/prices.json', keccak256(toHex(JSON.stringify(b))), LINE[b.id.slice(0, 3)] ?? 'Other', b.id.startsWith('V04') ? 'IT' : 'US',
        structure, coverage, premium, now, now + YEAR,
      ]], `book ${b.id} submitted`);
      s.pid = parseEventLogs({ abi: A.portfolios, eventName: 'PortfolioSubmitted', logs: receipt.logs })[0]!.args.portfolioId.toString();
      save();
    }
    const pid = BigInt(s.pid!);
    const status = Number(((await pub.readContract({ address: dep.portfolioRegistry, abi: A.portfolios, functionName: 'getPortfolio', args: [pid] })) as readonly unknown[])[13]);
    if (status === 0) await send(ID.curator, dep.portfolioRegistry, A.portfolios, 'startReview', [pid], `review ${b.id}`);
    if (status <= 1) await send(ID.curator, dep.portfolioRegistry, A.portfolios, 'approvePortfolio', [pid, Math.min(9_999, Math.max(1, Math.round((b.p ?? 0.02) * 10_000)))], `approve ${b.id}`);
    if (status <= 2) await send(ID.curator, dep.portfolioRegistry, A.portfolios, 'activatePortfolio', [pid], `on risk ${b.id}`);
    const bound = (await pub.readContract({ address: dep.premiumDistributor, abi: A.distributor, functionName: 'portfolioVault', args: [pid] })) as Address;
    if (/^0x0{40}$/i.test(bound)) await send(ID.owner, dep.premiumDistributor, A.distributor, 'setPortfolioVault', [pid, vault], `bind ${b.id}`);

    // Capital: two LPs, half each, until the vault holds CAPITAL.
    for (let i = 0; i < 2; i++) {
      const assets = (await pub.readContract({ address: vault, abi: A.vault, functionName: 'totalAssets' })) as bigint;
      if (assets >= CAPITAL - 1_000_000n) break;
      const who2 = ID.lps[lp++ % ID.lps.length]!;
      const amt = (CAPITAL - assets) / BigInt(2 - i);
      // The KYC operator agent withdraws an LP's KYC now and then, on purpose: an LP
      // used to fund a book is screened again first.
      if (!(await pub.readContract({ address: dep.complianceRegistry, abi: A.compliance, functionName: 'canReceive', args: [who2] }))) {
        await send(ID.kyc, dep.complianceRegistry, A.compliance, 'setWhitelist', [who2, true], `KYC ${who2.slice(0, 8)}`);
        await send(ID.kyc, dep.complianceRegistry, A.compliance, 'setKycExpiry', [who2, now + YEAR], `KYC expiry ${who2.slice(0, 8)}`);
      }
      await ensureUsdc(who2, amt);
      await ensureAllowance(who2, vault);
      await send(who2, vault, A.vault, 'deposit', [amt, who2], `LP ${who2.slice(0, 8)} deposits ${amt / 1_000_000n} in ${b.id}`);
    }

    // Allocation: 90% of the capital (the vault keeps a 10% buffer), never above cover.
    const allocated = (await pub.readContract({ address: vault, abi: A.vault, functionName: 'portfolioAllocation', args: [pid] })) as bigint;
    let target = (CAPITAL * 9n) / 10n;
    if (target > coverage) target = coverage;
    // The vault's fees accrue by the second and are not capital: what can be committed is
    // what the vault says now, less a thousandth for the seconds until the line is written.
    const capacity = (await pub.readContract({ address: vault, abi: A.vault, functionName: 'underwritingCapacity' })) as bigint;
    const room = capacity - capacity / 1_000n;
    const line = target - allocated < room ? target - allocated : room;
    if (allocated < (target * 99n) / 100n && line > 0n) {
      const { result } = await send(ID.allocator, dep.vaultAllocator, A.allocator, 'proposeAllocation', [vault, pid, line], `propose ${line / 1_000_000n} to ${b.id}`);
      await send(ID.allocator, dep.vaultAllocator, A.allocator, 'executeAllocation', [result as bigint], `allocate ${b.id}`);
    }

    // Premium: what the register says is owed, minted to the cedant if it has not enough.
    const owed = (await pub.readContract({ address: dep.premiumDistributor, abi: A.distributor, functionName: 'premiumOwed', args: [pid] })) as bigint;
    if (owed > 0n) {
      await ensureUsdc(cedant, owed);
      await ensureAllowance(cedant, dep.premiumDistributor);
      await send(cedant, dep.premiumDistributor, A.distributor, 'receivePremium', [pid, owed], `premium ${owed / 1_000_000n} for ${b.id}`);
    }
  }

  // Strategies, as drafts: publication waits for an attested simulation. Not when only
  // some books are seeded.
  for (const s of only ? [] : prices.strategies) {
    if (state.strategies[s.id] || !dep.strategyFactory) continue;
    const sheet = keccak256(toHex(JSON.stringify(s)));
    const { receipt } = await send(ID.strategist, dep.strategyFactory, A.strategies, 'createStrategy', [
      `NextBlock ${s.name}`, `nbST-${s.id.toUpperCase()}`, ID.strategist,
      [Math.min(10_000, s.maxWeightBps + 500), 1_000, Object.keys(s.weights).length, 100, 1_000, 30n * 24n * 3600n, 100_000n * 1_000_000n, 5_000_000n * 1_000_000n, sheet],
    ], `strategy ${s.name}`);
    state.strategies[s.id] = parseEventLogs({ abi: A.strategies, eventName: 'StrategyCreated', logs: receipt.logs })[0]!.args.strategy;
    save();
    if (!(await pub.readContract({ address: dep.complianceRegistry, abi: A.compliance, functionName: 'canReceive', args: [state.strategies[s.id]!] }))) {
      await send(ID.kyc, dep.complianceRegistry, A.compliance, 'setWhitelist', [state.strategies[s.id]!, true], `KYC ${s.name}`);
      await send(ID.kyc, dep.complianceRegistry, A.compliance, 'setKycExpiry', [state.strategies[s.id]!, now + YEAR], `KYC expiry ${s.name}`);
    }
  }
  console.log(`\nseed state: ${statePath}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

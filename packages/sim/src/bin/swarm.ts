/**
 * The swarm: a crowd of investors, companies and attackers living on the simulation
 * generation, so that the site shows a market that moves by itself.
 *
 * Every run picks a market regime (calm, bull, bear, catastrophe, bank run, recovery),
 * either the one asked for or the one of its six-hour slot, so the scheduled runs go
 * through all of them, the worst and the best. Then it acts, one transaction at a time:
 *
 *  - investors enter and leave vaults, strategies, senior and junior shares, directly or
 *    through the exit queues, and grow the deposits toward the target (100 million);
 *  - companies open new books (some on new vaults), pay premium, file claims; old books
 *    reach their end and are closed;
 *  - the syndicate puts strategy cash to work and takes it back;
 *  - the keeper settles epochs, moves the senior/junior pools, harvests, closes books;
 *  - claims are assessed, disputed, approved or rejected, and paid;
 *  - a swarm of attackers tries everything the protocol must refuse or must not reward.
 *
 * Nothing is kept between runs but the chain: what exists is read from the factories,
 * what each wallet has pending from the queues. A claim carries its own plan in the last
 * three digits of its amount (1: fraud, 2: approve in full, 3: approve half).
 *
 * The swarm's wallets are derived from one simulation key, so whoever runs the keeper
 * has them; none is ever printed. Base Sepolia only.
 *
 * The term ladder: four lines of dedicated vaults, one each for covers of 3, 5, 10 and 15
 * days. When the book of the current vault of a line reaches its end, the next run opens
 * the next vault of that line with a new book of the same term, seeded by the crowd, and
 * the holders of the old one roll over. The last book of each line ends with the ladder,
 * at midnight in Rome between 31 December 2026 and 1 January 2027.
 *
 *   node --experimental-strip-types src/bin/swarm.ts --map <keys.map.json> --deployment <84532-sim.json> \
 *     --secret <.sim-keys.json> --state <seed-live-*.json> [--actions 40] [--minutes 20] \
 *     [--scenario calm|bull|bear|catastrophe|bank-run|recovery] [--target 100000000] [--lps 40] [--attackers 12]
 *
 * Author: Anton Carlo Santoro
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  concat, createPublicClient, createWalletClient, formatEther, http, keccak256, maxUint256, parseEther, parseEventLogs, toHex,
  type Abi, type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

import { fromInvocation } from '../util/invocation.ts';
import { loadSimKeys } from '../adapters/staging.ts';
import { decodeRevert } from '../adapters/anvil.ts';
import { makeRng } from '../risk/prng.ts';
import { annualRate, capitalHeadroom, UTILISATION_TARGET_BPS } from '../books/lines.ts';
import { VAULT_MANAGEMENT_FEE_BPS } from '../books/fees.ts';

// --- inputs ---

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${name}`);
}
const keyMap = JSON.parse(readFileSync(fromInvocation(arg('map')), 'utf8')) as { accounts: { id: string; address: Address }[] };
const dep = JSON.parse(readFileSync(fromInvocation(arg('deployment')), 'utf8'));
const seed = JSON.parse(readFileSync(fromInvocation(arg('state')), 'utf8')) as { books: Record<string, { vault: Address; pid: string }>; strategies: Record<string, Address> };
const rpc = process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org';
const MAX_ACTIONS = Number(arg('actions', '40'));
const STARTED = new Date();
const DEADLINE = Date.now() + Number(arg('minutes', '20')) * 60_000;
const TARGET = BigInt(arg('target', '100000000')) * 1_000_000n;
const N_LPS = Number(arg('lps', '40'));
const N_ATTACKERS = Number(arg('attackers', '12'));
const REGIMES = ['calm', 'bull', 'bear', 'catastrophe', 'bank-run', 'recovery'] as const;
type Regime = (typeof REGIMES)[number];
const REGIME: Regime = (process.argv.includes('--scenario') ? arg('scenario') : REGIMES[Math.floor(Date.now() / 21_600_000) % REGIMES.length]) as Regime;
if (!REGIMES.includes(REGIME)) throw new Error(`unknown regime ${REGIME}`);
const rng = makeRng(arg('seed', `${REGIME}-${Math.floor(Date.now() / 60_000)}`));

const D = 1_000_000n;
const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const who = (id: string): Address => {
  const a = keyMap.accounts.find((x) => x.id === id);
  if (!a) throw new Error(`no identity ${id}`);
  return a.address;
};
const ID = {
  owner: who('safe-signer-2'), syndicate: who('safe-signer-1'), curator: who('curator'), allocator: who('allocator'),
  sentinel: who('sentinel'), committee: who('committee'), kyc: who('kyc-operator'), oracle: who('oracle-node'),
  cedants: [who('cedant-1'), who('cedant-2'), who('cedant-3')], stranger: who('unauthorized'),
};

// --- contracts ---

const ABI_DIR = new URL('../../../../indexer/abis/', import.meta.url);
const abi = (name: string) => JSON.parse(readFileSync(new URL(`${name}.json`, ABI_DIR), 'utf8')) as Abi;
const A = {
  usdc: abi('InsuranceVault'), // the ERC-20 part: balanceOf, approve, transfer
  mint: [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [] }] as Abi,
  vault: abi('InsuranceVault'), queue: abi('RedemptionQueue'), strategy: abi('StrategyVault'), strategies: abi('StrategyFactory'),
  vaults: abi('VaultFactory'), registry: abi('ComplianceRegistry'), portfolios: abi('PortfolioRegistry'),
  distributor: abi('PremiumDistributor'), allocator: abi('VaultAllocator'), claims: abi('ClaimManager'), ai: abi('AIAssessor'),
  tranches: abi('TrancheFactory'), tranche: abi('TrancheVault'), pool: abi('TranchePool'), listing: abi('PoolListing'),
  roles: abi('ProtocolRoles'), nav: abi('NavOracle'), market: abi('LendingMarket'), multiply: abi('MultiplyVault'), reserve: abi('BondReserve'),
  priceOracle: [{ type: 'function', name: 'priceCollateralUSDC', stateMutability: 'view', inputs: [{ name: 'shares', type: 'uint256' }], outputs: [{ name: '', type: 'uint256' }] }] as Abi,
  ledger: [{ type: 'function', name: 'syncHolder', stateMutability: 'nonpayable', inputs: [{ name: 'token', type: 'address' }, { name: 'holder', type: 'address' }], outputs: [] }] as Abi,
};
const queueArtifact = new URL('../../../../contracts/out/RedemptionQueue.sol/RedemptionQueue.json', import.meta.url);

// Reads that go out together travel in one Multicall3 call.
const pub = createPublicClient({ chain: baseSepolia, batch: { multicall: true }, transport: http(rpc, { retryCount: 6, retryDelay: 700 }) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The public endpoint balances over several nodes, and one may not have seen the last
 *  block yet: a read that must follow a write waits until it does. */
async function waitFor(check: () => Promise<boolean>, tries = 10): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (await check().catch(() => false)) return true;
    await sleep(1_500);
  }
  return false;
}
const read = async <T>(address: Address, a: Abi, functionName: string, args: readonly unknown[] = []): Promise<T> =>
  (await pub.readContract({ address, abi: a, functionName, args } as never)) as T;
/** A read at a given block: the reads one check compares must all see the same block
 *  (the public endpoint answers from several nodes, and a pool's senior value grows
 *  every second). */
const readAt = async <T>(blockNumber: bigint, address: Address, a: Abi, functionName: string, args: readonly unknown[] = []): Promise<T> =>
  (await pub.readContract({ address, abi: a, functionName, args, blockNumber } as never)) as T;

// --- keys: the roster's, and the swarm's derived from one of them ---

const keys = loadSimKeys(fromInvocation(arg('secret')));
const keyOf = new Map<string, Hex>(keys.map((k) => [privateKeyToAccount(k).address.toLowerCase(), k] as const));
const master = keyOf.get(who('safe-signer-3').toLowerCase());
if (!master) throw new Error('the swarm needs the key of safe-signer-3 to derive its wallets');
function derive(kind: string, i: number): Address {
  const k = keccak256(concat([master!, toHex(`nextblock-swarm:${kind}`), toHex(i, { size: 32 })]));
  const a = privateKeyToAccount(k).address;
  keyOf.set(a.toLowerCase(), k);
  return a;
}
const PERSONALITIES = ['whale', 'steady', 'trader', 'panic', 'yield', 'junior', 'senior', 'strategist'] as const;
const LPS = Array.from({ length: N_LPS }, (_, i) => ({ address: derive('lp', i), kind: PERSONALITIES[i % PERSONALITIES.length]! }));
const ATTACKERS = Array.from({ length: N_ATTACKERS }, (_, i) => ({ address: derive('attacker', i), screened: i % 3 !== 2 }));
/** The bank that holds the government bonds of the lending market. */
const CUSTODIAN = derive('custodian', 0);
const wallets = new Map<string, ReturnType<typeof createWalletClient>>();
function wallet(a: Address) {
  const k = a.toLowerCase();
  let w = wallets.get(k);
  if (!w) {
    const key = keyOf.get(k);
    if (!key) throw new Error(`no key for ${a}`);
    w = createWalletClient({ account: privateKeyToAccount(key), chain: baseSepolia, transport: http(rpc, { retryCount: 6, retryDelay: 700 }) });
    wallets.set(k, w);
  }
  return w;
}

// --- the report ---

interface Entry { at: string; actor: string; action: string; ok: boolean; detail: string; tx?: Hex }
interface Finding { severity: 'P0' | 'P1' | 'P2'; title: string; detail: string }
const log: Entry[] = [];
const findings: Finding[] = [];
const counts: Record<string, { ok: number; refused: number }> = {};
const attacks: { attack: string; verdict: 'HELD' | 'FINDING'; detail: string }[] = [];
const short = (a: string) => a.slice(0, 8);
const fmt = (x: bigint) => (Number(x) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 0 });
function note(actor: string, action: string, ok: boolean, detail: string, tx?: Hex) {
  log.push({ at: new Date().toISOString(), actor, action, ok, detail, tx });
  const c = (counts[action] ??= { ok: 0, refused: 0 });
  if (ok) c.ok++;
  else c.refused++;
  console.log(`${ok ? '  ok ' : '  -- '} ${action.padEnd(18)} ${short(actor)} ${detail}${tx ? '  ' + tx : ''}`);
}

/** One write: simulated first (a refusal says why and costs nothing), then sent, and its receipt checked. */
async function send(from: Address, address: Address, a: Abi, fn: string, args: readonly unknown[]): Promise<{ ok: true; hash: Hex; logs: unknown[] } | { ok: false; error: string }> {
  let gas: bigint | undefined;
  let refusal = '';
  // A refusal is asked again twice: the node that answered may be a block behind.
  for (let attempt = 0; attempt < 3 && gas === undefined; attempt++) {
    try {
      await pub.simulateContract({ account: from, address, abi: a, functionName: fn, args } as never);
      gas = ((await pub.estimateContractGas({ account: from, address, abi: a, functionName: fn, args } as never)) * 3n) / 2n;
    } catch (e) {
      refusal = decodeRevert(e).split('\n')[0]!.slice(0, 200);
      if (attempt < 2) await sleep(2_500);
    }
  }
  if (gas === undefined) return { ok: false, error: refusal };
  try {
    const hash = await wallet(from).writeContract({ address, abi: a, functionName: fn, args, gas } as never);
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (r.status !== 'success') return { ok: false, error: `reverted on chain ${hash}` };
    return { ok: true, hash, logs: r.logs };
  } catch (e) {
    return { ok: false, error: (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200) };
  }
}
async function act(actor: Address, action: string, address: Address, a: Abi, fn: string, args: readonly unknown[], detail: string) {
  const r = await send(actor, address, a, fn, args);
  note(actor, action, r.ok, r.ok ? detail : `${detail}: ${r.error}`, r.ok ? r.hash : undefined);
  return r;
}

// --- the world, read from the chain ---

interface Book { pid: bigint; cedant: Address; status: number; expiry: bigint; coverage: bigint; vault: Address; name: string; ceded: bigint; start: bigint }
interface World {
  now: bigint;
  vaults: Address[];
  names: Map<string, string>;
  queues: Map<string, Address>;
  dedicated: Map<string, Address>;
  strategies: Address[];
  pools: { pool: Address; senior: Address; junior: Address; underlying: Address }[];
  books: Book[];
  tvl: bigint;
}
let world: World;
/** Books read back from the newest: enough to hold every live one. */
const BOOK_WINDOW = 200;

async function readWorld(): Promise<World> {
  const now = (await pub.getBlock()).timestamp;
  const [vaultList, strategyList, poolAddrs] = await Promise.all([
    read<Address[]>(dep.vaultFactory, A.vaults, 'getVaults'),
    read<Address[]>(dep.strategyFactory, A.strategies, 'getStrategies'),
    dep.trancheFactory ? read<Address[]>(dep.trancheFactory, A.tranches, 'pools') : Promise.resolve([] as Address[]),
  ]);
  const vaults = vaultList.slice();
  const strategies = strategyList.slice();
  const pools = await Promise.all(poolAddrs.map(async (pool) => {
    const [senior, junior, underlying] = await Promise.all([
      read<Address>(pool, A.pool, 'senior'), read<Address>(pool, A.pool, 'junior'), read<Address>(pool, A.pool, 'underlying'),
    ]);
    return { pool, senior, junior, underlying };
  }));
  const queues = new Map<string, Address>();
  const holders = [...vaults, ...strategies, ...pools.flatMap((p) => [p.senior, p.junior])];
  const qs = await Promise.all(holders.map((v) => read<Address>(dep.complianceRegistry, A.registry, 'exitQueue', [v])));
  holders.forEach((v, i) => queues.set(v.toLowerCase(), qs[i]!));
  const dedicated = new Map<string, Address>();
  const names = new Map<string, string>();
  const info = await Promise.all(vaults.map((v) => Promise.all([
    read<bigint>(v, A.vault, 'totalAssets'),
    read<Address>(v, A.vault, 'dedicatedCedant').catch(() => ZERO),
    read<string>(v, A.vault, 'vaultName').catch(() => ''),
  ])));
  let tvl = 0n;
  vaults.forEach((v, i) => {
    const [assets, c, name] = info[i]!;
    tvl += assets;
    if (c !== ZERO) dedicated.set(v.toLowerCase(), c);
    names.set(v.toLowerCase(), name);
  });
  const n = Number(await read<bigint>(dep.portfolioRegistry, A.portfolios, 'getPortfolioCount'));
  const ids = Array.from({ length: Math.min(n, BOOK_WINDOW) }, (_, i) => BigInt(n - Math.min(n, BOOK_WINDOW) + i));
  const books: Book[] = await Promise.all(ids.map(async (pid) => {
    const [p, vault] = await Promise.all([
      read<{ cedant: Address; status: number; expiryTime: bigint; coverageLimit: bigint; name: string; cededPremium: bigint; inceptionTime: bigint }>(dep.portfolioRegistry, A.portfolios, 'getPortfolio', [pid]),
      read<Address>(dep.premiumDistributor, A.distributor, 'portfolioVault', [pid]),
    ]);
    return { pid, cedant: p.cedant, status: Number(p.status), expiry: p.expiryTime, coverage: p.coverageLimit, vault, name: p.name, ceded: p.cededPremium, start: p.inceptionTime };
  }));
  return { now, vaults, names, queues, dedicated, strategies, pools, books, tvl };
}

const pick = <T>(xs: readonly T[]): T => xs[rng.int(0, xs.length - 1)]!;
const chance = (p: number) => rng.next() < p;
const between = (lo: number, hi: number) => lo + rng.next() * (hi - lo);

// --- setup: gas, screening ---

const MIN_GAS = parseEther('0.0002');
const TOP_UP = parseEther('0.0006');
async function topUp(targets: Address[]) {
  const roster = keyMap.accounts.filter((a) => keyOf.has(a.address.toLowerCase()) && a.id !== 'unauthorized').map((a) => a.address);
  for (const t of targets) {
    const bal = await pub.getBalance({ address: t });
    if (bal >= MIN_GAS) continue;
    let best: Address | null = null;
    let most = 0n;
    for (const r of roster) {
      const b = await pub.getBalance({ address: r });
      if (b > most) { most = b; best = r; }
    }
    if (!best || most < parseEther('0.002')) {
      findings.push({ severity: 'P2', title: 'gas running out', detail: `no roster wallet above 0.002 ETH to fund ${t}; the swarm needs Base Sepolia ETH` });
      return false;
    }
    try {
      const hash = await wallet(best).sendTransaction({ to: t, value: TOP_UP } as never);
      await pub.waitForTransactionReceipt({ hash });
      note(best, 'gas', true, `${formatEther(TOP_UP)} ETH to ${short(t)}`, hash);
    } catch (e) {
      note(best, 'gas', false, (e instanceof Error ? e.message : String(e)).split('\n')[0]!);
    }
  }
  return true;
}
async function screen(a: Address) {
  if (await read<boolean>(dep.complianceRegistry, A.registry, 'canReceive', [a])) return;
  await act(ID.kyc, 'kyc', dep.complianceRegistry, A.registry, 'setWhitelist', [a, true], short(a));
  await act(ID.kyc, 'kyc', dep.complianceRegistry, A.registry, 'setKycExpiry', [a, world.now + 365n * 86_400n], short(a));
  await waitFor(() => read<boolean>(dep.complianceRegistry, A.registry, 'canReceive', [a]));
}
/** Test dollars minted to each address in this run: an attacker's gain is net of them. */
const minted = new Map<string, bigint>();
async function cash(a: Address, amount: bigint) {
  const bal = await read<bigint>(dep.usdc, A.usdc, 'balanceOf', [a]);
  if (bal < amount) {
    const r = await act(a, 'mint', dep.usdc, A.mint, 'mint', [a, amount - bal + D], `${fmt(amount - bal)} test dollars`);
    if (r.ok) minted.set(a.toLowerCase(), (minted.get(a.toLowerCase()) ?? 0n) + amount - bal + D);
  }
}
async function allow(a: Address, spender: Address, token: Address = dep.usdc) {
  const al = await read<bigint>(token, A.usdc, 'allowance', [a, spender]);
  if (al < 10n ** 30n) await act(a, 'approve', token, A.usdc, 'approve', [spender, maxUint256], short(spender));
}

// --- investors ---

type Target = { kind: 'vault' | 'strategy' | 'senior' | 'junior' | 'multiply'; address: Address };
function targets(): Target[] {
  return [
    ...world.vaults.map((address) => ({ kind: 'vault' as const, address })),
    ...world.strategies.map((address) => ({ kind: 'strategy' as const, address })),
    ...world.pools.flatMap((p) => [{ kind: 'senior' as const, address: p.senior }, { kind: 'junior' as const, address: p.junior }]),
    ...(MULTIPLY ? [{ kind: 'multiply' as const, address: MULTIPLY }] : []),
  ];
}
function preferred(kind: string): Target['kind'][] {
  if (kind === 'junior') return ['junior', 'junior', 'vault'];
  if (kind === 'senior') return ['senior', 'senior', 'strategy'];
  if (kind === 'strategist') return ['strategy', 'strategy', 'vault', 'junior'];
  // Yield chasers and traders take the leveraged position too.
  if (kind === 'yield' || kind === 'trader') return ['multiply', 'strategy', 'vault', 'junior'];
  return ['vault', 'vault', 'strategy', 'senior', 'junior'];
}
function ticket(kind: string): bigint {
  const gap = TARGET > world.tvl ? TARGET - world.tvl : 0n;
  const base = kind === 'whale' ? between(800_000, 6_000_000) : kind === 'trader' ? between(20_000, 400_000) : between(50_000, 1_500_000);
  // Far from the target the crowd brings more, near it the flow is ordinary.
  const push = gap > 0n ? Math.min(3, 1 + Number(gap / D) / 30_000_000) : 1;
  return BigInt(Math.round(base * push)) * D;
}
/** An investor goes where deposits are open: the kind it prefers first, then any other.
 *  A strategy holding a vault with a claim awaiting decision takes no deposit until the
 *  decision; a senior class takes only the room its junior leaves. */
async function enter(lp: { address: Address; kind: string }) {
  await screen(lp.address);
  const kinds = [pick(preferred(lp.kind)), 'vault', 'strategy', 'junior', 'senior', 'multiply'] as Target['kind'][];
  const closed: string[] = [];
  for (const want of [...new Set(kinds)]) {
    const options = targets().filter((t) => t.kind === want);
    const rooms = await Promise.all(options.map((t) => roomOf(t, lp.address)));
    const open = options.map((t, i) => ({ t, room: rooms[i]! })).filter((x) => x.room >= 1_000n * D);
    if (open.length === 0) { if (options.length > 0) closed.push(want); continue; }
    const { t, room } = pick(open);
    let amount = ticket(lp.kind);
    if (amount > room) amount = room;
    await enterInto(lp.address, t, amount);
    return;
  }
  note(lp.address, 'enter', false, `nothing takes deposits now (${closed.join(', ')})`);
}
/** Room for `a` in `t`. A strategy of the current code takes money at any time: with a
 *  claim undecided on a held vault the money waits apart (depositRoom). A vault takes
 *  only the capital its live books need over the target utilisation: money beyond that
 *  would sit with no cover under it and thin everyone's return. */
async function roomOf(t: Target, a: Address): Promise<bigint> {
  if (t.kind === 'strategy') {
    const room = await read<bigint>(t.address, A.strategy, 'depositRoom', [a]).catch(() => null);
    if (room !== null) return room;
  }
  const most = await read<bigint>(t.address, A.vault, 'maxDeposit', [a]).catch(() => 0n);
  if (t.kind !== 'vault' || most === 0n) return most;
  const assets = await read<bigint>(t.address, A.vault, 'totalAssets').catch(() => 0n);
  const cover = booksOf(t.address).filter((b) => b.status === 3 && b.expiry > world.now).reduce((s, b) => s + b.coverage, 0n);
  const head = capitalHeadroom(assets, cover);
  return head < most ? head : most;
}
async function enterInto(a: Address, t: Target, amount: bigint) {
  await cash(a, amount);
  await allow(a, t.address);
  if (t.kind === 'strategy' && (await read<boolean>(t.address, A.strategy, 'depositsWait').catch(() => false))) {
    return act(a, 'enter-strategy-waiting', t.address, A.strategy, 'requestDeposit', [amount, a], `${fmt(amount)} into ${short(t.address)}, waiting on a claim`);
  }
  return act(a, `enter-${t.kind}`, t.address, A.vault, 'deposit', [amount, a], `${fmt(amount)} into ${short(t.address)}`);
}
/** Deposits that waited on a claim become nbST once it is decided. */
async function settleWaiting() {
  for (const s of world.strategies) {
    if (Date.now() > DEADLINE) return;
    if (await read<boolean>(s, A.strategy, 'depositsWait').catch(() => true)) continue;
    const pending = await Promise.all(LPS.map((l) => read<bigint>(s, A.strategy, 'pendingDeposit', [l.address]).catch(() => 0n)));
    for (let i = 0; i < LPS.length; i++) {
      if (pending[i]! > 0n) await act(ID.allocator, 'settle-waiting', s, A.strategy, 'settleDeposit', [LPS[i]!.address], `${fmt(pending[i]!)} of ${short(LPS[i]!.address)} in ${short(s)}`);
    }
  }
}
async function holdings(a: Address): Promise<{ t: Target; shares: bigint }[]> {
  const out = [];
  for (const t of targets()) {
    const s = await read<bigint>(t.address, A.vault, 'balanceOf', [a]);
    if (s > 0n) out.push({ t, shares: s });
  }
  return out;
}
async function leave(lp: { address: Address; kind: string }, fraction: number, viaQueue: boolean) {
  const held = await holdings(lp.address);
  if (held.length === 0) return;
  const h = pick(held);
  const shares = BigInt(Math.max(1, Math.floor(Number(h.shares) * fraction)));
  if (!viaQueue) {
    const most = await read<bigint>(h.t.address, A.vault, 'maxRedeem', [lp.address]);
    const s = shares < most ? shares : most;
    if (s > 0n) {
      await act(lp.address, `leave-${h.t.kind}`, h.t.address, A.vault, 'redeem', [s, lp.address, lp.address], `${short(h.t.address)} directly`);
      return;
    }
  }
  const q = world.queues.get(h.t.address.toLowerCase());
  if (!q || q === ZERO) return;
  await claimQueued(lp.address, q);
  await allow(lp.address, q, h.t.address);
  await act(lp.address, `queue-${h.t.kind}`, q, A.queue, 'requestRedemption', [shares], `${Math.round(fraction * 100)}% of ${short(h.t.address)}`);
}
/** Claims a settled request of `who` in queue `q`, if there is one. */
async function claimQueued(a: Address, q: Address) {
  const last = await read<bigint>(q, A.queue, 'lastRequestEpoch', [a]);
  const current = await read<bigint>(q, A.queue, 'currentEpochId');
  if (last === current) return;
  if ((await read<bigint>(q, A.queue, 'sharesRequested', [last, a])) === 0n) return;
  if (await read<boolean>(q, A.queue, 'claimed', [last, a])) return;
  await act(a, 'claim-queue', q, A.queue, 'claim', [last], `epoch ${last} of ${short(q)}`);
}

// --- companies ---

let queueBytecode: { abi: Abi; bytecode: Hex } | null = null;
if (existsSync(queueArtifact)) {
  const j = JSON.parse(readFileSync(queueArtifact, 'utf8'));
  queueBytecode = { abi: j.abi, bytecode: j.bytecode.object };
}
const LINES = ['Property cat', 'Marine', 'Aviation', 'Surety', 'Casualty', 'Cyber', 'Agriculture'];
const PLACES = ['US', 'IT', 'DE', 'JP', 'BR', 'GB', 'FR', 'MX'];
async function openBook() {
  const cedant = pick(ID.cedants);
  const line = pick(LINES);
  const days = BigInt(rng.int(5, 120));
  const coverage = BigInt(Math.round(between(500_000, 12_000_000))) * D;
  // A new vault for the book, or one of the company's own (term vaults excluded: they
  // carry one book each).
  const own = world.vaults.filter((v) => world.dedicated.get(v.toLowerCase())?.toLowerCase() === cedant.toLowerCase() && !termOf(world.names.get(v.toLowerCase()) ?? ''));
  let vault: Address | null;
  if (queueBytecode && (own.length === 0 || chance(0.35))) {
    const n = world.vaults.length + 1;
    vault = await newVault(`NextBlock ${line} ${n}`, `nbRV-S${n}`, `${line} book ${n}`, cedant, line);
    if (!vault) return;
  } else if (own.length > 0) {
    vault = pick(own);
  } else {
    return;
  }
  const book = await bookOn(vault, cedant, line, `${line} ${mode()} ${days} days ${world.now}`, coverage, world.now + days * 86_400n, 0.12);
  // A book earns premium only once it has a line: capital first, then the premium.
  if (book && (await allocate(book))) await payPremium(book);
}
async function newVault(name: string, symbol: string, display: string, cedant: Address, label: string): Promise<Address | null> {
  const r = await act(ID.owner, 'new-vault', dep.vaultFactory, A.vaults, 'createDedicatedVault', [name, symbol, display, cedant, 1000n, VAULT_MANAGEMENT_FEE_BPS], label);
  if (!r.ok) return null;
  const ev = parseEventLogs({ abi: A.vaults, eventName: 'VaultCreated', logs: r.logs as never })[0] as unknown as { args: { vault: Address } };
  const vault = ev.args.vault;
  await waitFor(async () => (await pub.getCode({ address: vault })) !== undefined);
  await act(ID.owner, 'new-vault', vault, A.vault, 'assignSyndicate', [ID.curator], 'syndicate');
  await act(ID.owner, 'new-vault', vault, A.vault, 'setVaultAllocator', [dep.vaultAllocator], 'allocator');
  await bindQueue(vault);
  if (SUPPLY) await act(ID.owner, 'new-vault', vault, A.vault, 'setIdleVenue', [SUPPLY, IDLE_MAX_BPS], 'free cash venue');
  world.vaults.push(vault);
  world.dedicated.set(vault.toLowerCase(), cedant);
  world.names.set(vault.toLowerCase(), display);
  return vault;
}
/** A company's book through review to cover, bound to `vault`. */
async function bookOn(vault: Address, cedant: Address, line: string, name: string, coverage: bigint, expiry: bigint, rejectChance: number, opts: { meta?: string; premium?: bigint } = {}): Promise<Book | null> {
  const days = Number(expiry - world.now) / 86_400;
  // Each line of business at its own annual rate on line, pro rata for the days.
  const rate = annualRate(line, rng.next()) * (days / 365);
  const premium = opts.premium ?? BigInt(Math.max(1, Math.round(Number(coverage / D) * rate))) * D;
  const r = await act(cedant, 'new-book', dep.portfolioRegistry, A.portfolios, 'submitPortfolio', [[
    name, opts.meta ?? 'sim:swarm', keccak256(toHex(`${name}:${world.now}:${rng.next()}`)), line, pick(PLACES),
    chance(0.5) ? 3 : 1, coverage, premium, world.now, expiry,
  ]], `${name}, ${fmt(coverage)} cover to ${new Date(Number(expiry) * 1000).toISOString().slice(0, 16)}`);
  if (!r.ok) return null;
  const ev = parseEventLogs({ abi: A.portfolios, eventName: 'PortfolioSubmitted', logs: r.logs as never })[0] as unknown as { args: { portfolioId: bigint } };
  const pid = ev.args.portfolioId;
  const book: Book = { pid, cedant, status: 0, expiry, coverage, vault: ZERO, name, ceded: premium, start: world.now };
  world.books.push(book);
  if (!(await advanceBook(book, vault, rejectChance))) return null;
  return book;
}
/** Moves a book on from wherever it stopped: review, approval, cover, binding. */
async function advanceBook(book: Book, vault: Address, rejectChance = 0): Promise<boolean> {
  const pid = book.pid;
  if (book.status === 0) {
    if (!(await act(ID.curator, 'review', dep.portfolioRegistry, A.portfolios, 'startReview', [pid], `book ${pid}`)).ok) return false;
    book.status = 1;
  }
  if (book.status === 1) {
    if (chance(rejectChance)) {
      await act(ID.curator, 'reject-book', dep.portfolioRegistry, A.portfolios, 'rejectPortfolio', [pid, 'loss history does not support the price'], `book ${pid}`);
      book.status = 6;
      return false;
    }
    if (!(await act(ID.curator, 'approve-book', dep.portfolioRegistry, A.portfolios, 'approvePortfolio', [pid, rng.int(50, 900)], `book ${pid}`)).ok) return false;
    book.status = 2;
  }
  if (book.status === 2) {
    if (!(await act(ID.curator, 'activate-book', dep.portfolioRegistry, A.portfolios, 'activatePortfolio', [pid], `book ${pid}`)).ok) return false;
    book.status = 3;
  }
  if (book.status === 3 && book.vault === ZERO) {
    if (!(await act(ID.owner, 'bind-book', dep.premiumDistributor, A.distributor, 'setPortfolioVault', [pid, vault], `book ${pid} to ${short(vault)}`)).ok) return false;
    book.vault = vault;
  }
  return book.status === 3;
}

// --- the lending market ---

const MARKET = dep.lendingMarket && !/^0x0+$/.test(dep.lendingMarket) ? (dep.lendingMarket as Address) : null;
/** Where the vaults lend their free cash, and the leveraged position: absent on older generations. */
const SUPPLY = dep.lendingSupplyVault && !/^0x0+$/.test(dep.lendingSupplyVault) ? (dep.lendingSupplyVault as Address) : null;
const MULTIPLY = dep.multiplyVault && !/^0x0+$/.test(dep.multiplyVault) ? (dep.multiplyVault as Address) : null;
/** The book of the government bonds: absent on older generations. */
const RESERVE = dep.bondReserve && !/^0x0+$/.test(dep.bondReserve) ? (dep.bondReserve as Address) : null;
/** Most of a vault's free capital lent in the market: the owner's starting limit. */
const IDLE_MAX_BPS = 2_500n;

/**
 * The free cash of every vault at work: a vault without a venue gets the supply vault
 * (the market's collateral vault excepted: it may not lend against its own shares),
 * then the allocator lends what the vault allows. Lines, reserves and unearned premium
 * stay in cash; the vault brings back what it needs by itself.
 */
async function freeCashAtWork() {
  if (!SUPPLY) return;
  const m = await market();
  for (const v of world.vaults) {
    if (Date.now() > DEADLINE) return;
    if (m && v.toLowerCase() === m.collateral.toLowerCase()) continue;
    const venue = await read<Address>(v, A.vault, 'idleVenue').catch(() => null);
    if (venue === null) continue;
    if (venue === ZERO) {
      if (!(await act(ID.owner, 'idle-venue', v, A.vault, 'setIdleVenue', [SUPPLY, IDLE_MAX_BPS], short(v))).ok) continue;
    } else if ((await read<bigint>(v, A.vault, 'idleMaxBps')) !== IDLE_MAX_BPS && venue.toLowerCase() === SUPPLY.toLowerCase()) {
      // A vault opened under another limit: what it lent comes back, then goes out within the new one.
      if (!(await act(ID.owner, 'idle-limit', v, A.vault, 'setIdleVenue', [SUPPLY, IDLE_MAX_BPS], short(v))).ok) continue;
      if ((await read<bigint>(v, A.vault, 'idleInvested')) > 0n && !(await act(ID.allocator, 'idle-divest', v, A.vault, 'divestIdle', [maxUint256], short(v))).ok) continue;
    }
    const room = await read<bigint>(v, A.vault, 'idleRoom').catch(() => 0n);
    if (room >= 1_000n * D) await act(ID.allocator, 'idle-invest', v, A.vault, 'investIdle', [room], `${fmt(room)} of ${short(v)} lent`);
  }
}

/**
 * The leveraged position at its target: anyone brings it back above the maximum (the
 * keeper does, every run, as interest drifts it up), the allocator builds it back up
 * after gains.
 */
async function multiplyAtTarget() {
  if (!MULTIPLY) return;
  const [ltv, max, target, supply] = await Promise.all([
    read<bigint>(MULTIPLY, A.multiply, 'ltvBps'), read<bigint>(MULTIPLY, A.multiply, 'maxLtvBps'),
    read<bigint>(MULTIPLY, A.multiply, 'targetLtvBps'), read<bigint>(MULTIPLY, A.vault, 'totalSupply'),
  ]);
  if (ltv > max && ltv !== maxUint256) await act(ID.allocator, 'multiply-deleverage', MULTIPLY, A.multiply, 'deleverage', [], `loan-to-value ${ltv} bps above ${max}`);
  else if (supply > 0n && ltv + 500n < target) await act(ID.allocator, 'multiply-relever', MULTIPLY, A.multiply, 'relever', [], `loan-to-value ${ltv} bps, target ${target}`);
}
const LENDERS = new Set(['steady', 'whale', 'yield', 'senior']);
/** Share of the most it may borrow a borrower takes, by market regime. */
const LEVER: Record<Regime, [number, number]> = { calm: [0.3, 0.6], bull: [0.5, 0.85], bear: [0.6, 0.9], catastrophe: [0.7, 0.97], 'bank-run': [0.2, 0.5], recovery: [0.4, 0.7] };
let marketInfo: { collateral: Address; oracle: Address; lltv: bigint } | null = null;
async function market() {
  if (!MARKET) return null;
  if (!marketInfo) {
    const [collateral, oracle, lltv] = await Promise.all([
      read<Address>(MARKET, A.market, 'collateralToken'), read<Address>(MARKET, A.market, 'oracle'), read<bigint>(MARKET, A.market, 'lltvBps'),
    ]);
    marketInfo = { collateral, oracle, lltv };
  }
  return marketInfo;
}
/** USDC the market can pay out now: neither borrowed nor in bonds. */
async function marketCash(): Promise<bigint> {
  const [s, b, bonds] = await Promise.all([
    read<bigint>(MARKET!, A.market, 'totalSupplyAssets'), read<bigint>(MARKET!, A.market, 'totalBorrowAssets'),
    RESERVE ? read<bigint>(MARKET!, A.market, 'bondAssets') : 0n,
  ]);
  return s > b + bonds ? s - b - bonds : 0n;
}

/** A US Treasury bill at the price of its latest auction. */
interface Bill { cusip: string; auction: string; days: number; price: number }
const BILL_TERMS = [28, 56, 91];
let bills: Bill[] | null = null;
/**
 * The latest auction with a price for the 4, 8 and 13-week bills, from the Treasury's
 * public data. No price, no purchase: a rate is never made up here.
 */
async function latestBills(): Promise<Bill[]> {
  if (bills) return bills;
  const url = 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/od/auctions_query'
    + '?fields=cusip,security_term,auction_date,issue_date,maturity_date,price_per100&filter=security_type:eq:Bill&sort=-auction_date&page[size]=60';
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`Treasury data answered ${r.status}`);
  const rows = ((await r.json()) as { data: Record<string, string>[] }).data;
  bills = [];
  for (const days of BILL_TERMS) {
    const row = rows.find((x) => x.security_term === `${days / 7}-Week` && Number(x.price_per100) > 0);
    if (row) bills.push({ cusip: row.cusip!, auction: row.auction_date!, days, price: Number(row.price_per100) });
  }
  return bills;
}

/** Smallest purchase worth making, and how many bonds are kept open at most. */
const MIN_PURCHASE = 100_000n * D;
const MOST_BONDS = 24;
/**
 * The desk of the bonds. The custodian returns what has matured; under a tenth of the
 * deposits in cash, bonds are sold at their recorded value until the cash is back at a
 * fifth; above the level the contract asks for, the rest buys the next bill in turn.
 */
async function bondDesk() {
  if (!RESERVE || !MARKET) return;
  await topUp([CUSTODIAN]);
  let open = (await read<readonly bigint[]>(RESERVE, A.reserve, 'openBonds')).slice();
  if ((await read<Address>(RESERVE, A.reserve, 'custodian')).toLowerCase() !== CUSTODIAN.toLowerCase()) {
    if (open.length || !(await act(ID.owner, 'bond-custodian', RESERVE, A.reserve, 'setCustodian', [CUSTODIAN], short(CUSTODIAN))).ok) return;
  }
  const settle = async (id: bigint, amount: bigint, why: string) => {
    await cash(CUSTODIAN, amount);
    await allow(CUSTODIAN, RESERVE);
    if ((await act(CUSTODIAN, why, RESERVE, A.reserve, 'settle', [id, amount], `bond ${id}: ${fmt(amount)} back in the market`)).ok) open = open.filter((x) => x !== id);
  };
  const now = (await pub.getBlock()).timestamp;
  for (const id of open.slice()) {
    const b = await read<{ face: bigint; maturity: bigint }>(RESERVE, A.reserve, 'getBond', [id]);
    if (b.maturity <= now) await settle(id, b.face, 'bond-matured');
  }
  let missing = await read<bigint>(RESERVE, A.reserve, 'saleNeeded');
  for (const id of open.slice().sort((a, b) => Number(a - b))) {
    if (missing === 0n) break;
    const v = await read<bigint>(RESERVE, A.reserve, 'bondValue', [id]);
    await settle(id, v, 'bond-sold');
    missing = missing > v ? missing - v : 0n;
  }
  if (REGIME === 'bank-run' || open.length >= MOST_BONDS) return;
  const byAddress = (xs: Address[]) => [...new Map(xs.map((x) => [x.toLowerCase(), x])).values()].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  const lenders = byAddress([...LPS.map((l) => l.address), who('lp-whale'), await read<Address>(MARKET, A.market, 'feeRecipient')]);
  const holders = byAddress(world.vaults);
  const required = await read<bigint>(RESERVE, A.reserve, 'requiredCash', [lenders, holders]);
  const free = await marketCash();
  // A little less than allowed: interest moves the level between this read and the purchase.
  const cost = free > required ? ((free - required) * 98n) / 100n : 0n;
  if (cost < MIN_PURCHASE) return;
  const list = await latestBills().catch((e: unknown) => {
    note(ID.allocator, 'bond-buy', false, `no price: ${e instanceof Error ? e.message : String(e)}`);
    return [] as Bill[];
  });
  if (!list.length) return;
  const bill = list[Number(await read<bigint>(RESERVE, A.reserve, 'nextBondId')) % list.length]!;
  const face = (cost * 100_000_000n) / BigInt(Math.round(bill.price * 1_000_000));
  const trade = keccak256(toHex(`US Treasury bill ${bill.cusip}, auction ${bill.auction}, price ${bill.price}`));
  await act(ID.allocator, 'bond-buy', RESERVE, A.reserve, 'buy', [cost, face, now + BigInt(bill.days * 86_400), trade, lenders, holders], `${fmt(cost)} in ${bill.days / 7}-week bills at ${bill.price}`);
}
/**
 * One move on the lending market. Lenders supply USDC or take some back (more in a run
 * on the bank). Borrowers buy nbRV of the market's vault, post it, borrow a share of
 * what the LTV allows (larger in a bull or a catastrophe), repay, and take the
 * collateral back once the loan is gone.
 */
async function lend(lp: { address: Address; kind: string }) {
  const m = await market();
  if (!m) return;
  const me = lp.address;
  await screen(me);
  if (LENDERS.has(lp.kind)) {
    const shares = await read<bigint>(MARKET!, A.market, 'supplyShares', [me]);
    if (shares > 0n && chance(REGIME === 'bank-run' ? 0.6 : 0.2)) {
      const [ts, tsh] = await Promise.all([read<bigint>(MARKET!, A.market, 'totalSupplyAssets'), read<bigint>(MARKET!, A.market, 'totalSupplyShares')]);
      const mine = tsh > 0n ? (shares * ts) / tsh : 0n;
      let amount = (mine * BigInt(Math.round(between(0.2, 1) * 100))) / 100n;
      const cash = await marketCash();
      if (amount > cash) amount = cash;
      if (amount > 1_000n * D) await act(me, 'lend-withdraw', MARKET!, A.market, 'withdraw', [amount, me], `${fmt(amount)} back from the market`);
      return;
    }
    const amount = BigInt(Math.round(between(50_000, lp.kind === 'whale' ? 3_000_000 : 800_000))) * D;
    await cash(me, amount);
    await allow(me, MARKET!);
    await act(me, 'lend-supply', MARKET!, A.market, 'supply', [amount], `${fmt(amount)} lent to the market`);
    return;
  }
  const [debt, posted] = await Promise.all([read<bigint>(MARKET!, A.market, 'borrowAssetsOf', [me]), read<bigint>(MARKET!, A.market, 'collateralOf', [me])]);
  if (debt > 0n && chance(REGIME === 'recovery' || REGIME === 'bank-run' ? 0.6 : 0.3)) {
    const part = chance(0.5) ? debt + D : (debt * BigInt(Math.round(between(0.2, 0.8) * 100))) / 100n;
    await cash(me, part);
    await allow(me, MARKET!);
    await act(me, 'loan-repay', MARKET!, A.market, 'repay', [part], `${fmt(part)} repaid`);
    return;
  }
  if (debt === 0n && posted > 0n && chance(0.4)) {
    await act(me, 'collateral-out', MARKET!, A.market, 'withdrawCollateral', [posted, me], 'collateral back, loan closed');
    return;
  }
  // Collateral: nbRV of the market's vault, bought if the borrower has none.
  let held = await read<bigint>(m.collateral, A.vault, 'balanceOf', [me]);
  if (held === 0n && posted === 0n) {
    const amount = BigInt(Math.round(between(100_000, 1_500_000))) * D;
    const r = await enterInto(me, { kind: 'vault', address: m.collateral }, amount);
    if (!r.ok) return;
    await waitFor(async () => (held = await read<bigint>(m.collateral, A.vault, 'balanceOf', [me])) > 0n);
  }
  if (held > 0n) {
    await allow(me, MARKET!, m.collateral);
    const r = await act(me, 'collateral-in', MARKET!, A.market, 'depositCollateral', [held], 'nbRV posted as collateral');
    if (!r.ok) return;
    await waitFor(async () => (await read<bigint>(MARKET!, A.market, 'collateralOf', [me])) > posted);
  }
  const total = await read<bigint>(MARKET!, A.market, 'collateralOf', [me]);
  const value = await read<bigint>(m.oracle, A.priceOracle, 'priceCollateralUSDC', [total]).catch(() => 0n);
  const [lo, hi] = LEVER[REGIME];
  const room = (value * m.lltv) / 10_000n;
  const target = (room * BigInt(Math.round(between(lo, hi) * 1_000))) / 1_000n;
  let amount = target > debt ? target - debt : 0n;
  const cashNow = await marketCash();
  if (amount > cashNow) amount = cashNow;
  if (amount < 1_000n * D) { note(me, 'loan-borrow', false, value === 0n ? 'collateral not priced (NAV stale?)' : 'nothing the market can lend now'); return; }
  await act(me, 'loan-borrow', MARKET!, A.market, 'borrow', [amount, me], `${fmt(amount)} borrowed on ${fmt(value)} of collateral`);
}
/** The keeper accrues the interest and liquidates the positions no longer healthy. */
async function lendingKeeper() {
  if (!(await market())) return;
  await act(ID.allocator, 'lend-accrue', MARKET!, A.market, 'accrue', [], 'interest accrued');
  const debts = await Promise.all(LPS.map((l) => read<bigint>(MARKET!, A.market, 'borrowAssetsOf', [l.address]).catch(() => 0n)));
  for (let i = 0; i < LPS.length; i++) {
    if (debts[i]! === 0n || Date.now() > DEADLINE) continue;
    const who = LPS[i]!.address;
    if (await read<boolean>(MARKET!, A.market, 'isHealthy', [who]).catch(() => true)) continue;
    const repay = debts[i]! / 2n;
    await screen(ID.allocator);
    await cash(ID.allocator, repay);
    await allow(ID.allocator, MARKET!);
    await act(ID.allocator, 'liquidate', MARKET!, A.market, 'liquidate', [who, repay], `${short(who)}: ${fmt(repay)} repaid for collateral`);
  }
}

// --- capital at work ---

/** Share of a vault's capital the companies keep on cover; the rest is the buffer. */
const SHARED_TARGET_BPS = UTILISATION_TARGET_BPS;
/**
 * Every vault but the term ladder's (one book each) is kept at work. Each run, when less
 * than SHARED_TARGET_BPS of its capital is on cover, a company brings a new book there,
 * sized to the gap and to at most a third of the vault: any company for a shared vault,
 * the vault's own company for a dedicated one. The allocator gives it its line and the
 * company pays the premium. Capital with nothing on cover earns nothing.
 */
async function keepSharedWorking(rounds = 1) {
  for (let r = 0; r < rounds; r++) await keepSharedOnce();
}
async function keepSharedOnce() {
  // The seeded test books keep their vault to themselves, and so does the ladder.
  const seeded = new Set(Object.values(seed.books).map((b) => b.vault.toLowerCase()));
  const shared = world.vaults.filter((v) => !seeded.has(v.toLowerCase()) && !termOf(world.names.get(v.toLowerCase()) ?? ''));
  for (const vault of shared) {
    if (Date.now() > DEADLINE) return;
    const assets = await read<bigint>(vault, A.vault, 'totalAssets');
    if (assets < 1_000_000n * D) continue;
    const live = booksOf(vault).filter((b) => b.status === 3 && b.expiry > world.now + 86_400n);
    const held = await Promise.all(live.map((b) => read<bigint>(vault, A.vault, 'portfolioAllocation', [b.pid])));
    // A book still without its full line gets it first.
    for (let i = 0; i < live.length; i++) if (held[i]! < live[i]!.coverage / 2n && (await allocate(live[i]!))) await payPremium(live[i]!);
    const lines = (await Promise.all(live.map((b) => read<bigint>(vault, A.vault, 'portfolioAllocation', [b.pid])))).reduce((s, x) => s + x, 0n);
    if (lines * 10_000n >= assets * SHARED_TARGET_BPS || live.length >= 8) continue;
    const gap = (assets * SHARED_TARGET_BPS) / 10_000n - lines;
    const most = assets / 3n;
    const coverage = ((gap < most ? gap : most) / (100_000n * D)) * 100_000n * D;
    if (coverage < 500_000n * D) continue;
    // A company's own vault takes more of the same line ("Aviation book 16" takes aviation).
    const cedant = (world.dedicated.get(vault.toLowerCase()) as Address | undefined) ?? pick(ID.cedants);
    const own = /^(.+) book \d+$/.exec(world.names.get(vault.toLowerCase()) ?? '')?.[1];
    const line = own && LINES.includes(own) ? own : pick(LINES);
    const days = BigInt(rng.int(30, 120));
    const book = await bookOn(vault, cedant, line, `${line} ${mode()} ${days} days, ${world.names.get(vault.toLowerCase()) || 'shared vault'}`, coverage, world.now + days * 86_400n, 0);
    if (book && (await allocate(book))) await payPremium(book);
  }
}

// --- premium modes and flight delays from public data ---

const isOpenTreaty = (b: { name: string }) => b.name.includes('Open treaty');
const mode = () => (chance(0.5) ? 'Run-off' : 'Open treaty');

/** Daily US flight delays of December 2024, Bureau of Transportation Statistics. */
const FLIGHTS = JSON.parse(readFileSync(new URL('../../data/flight-delays-bts-2024-12.json', import.meta.url), 'utf8')) as {
  url: string; sha256: string; airports: string[];
  days: Record<string, Record<string, { flights: number; delayedPct: number; cancelledPct: number }>>;
};
/**
 * Each airport has its own trigger: its 90th percentile day of December 2024 for the
 * share of flights arriving 15 minutes late, so the cover pays only on a day that was
 * bad for that airport. It pays in proportion to how far the day went past the
 * trigger, in full only if every flight was late.
 */
const TRIGGER: Record<string, number> = {};
const EXHAUST: Record<string, number> = {};
for (const airport of FLIGHTS.airports) {
  const pcts = Object.values(FLIGHTS.days).map((d) => d[airport]?.delayedPct ?? 0).sort((x, y) => x - y);
  TRIGGER[airport] = pcts[Math.floor(pcts.length * 0.9)]!;
  EXHAUST[airport] = 1;
}
/** A day of the cover, read on the same day of December 2024. */
const flightDay = (t: bigint) => `2024-12-${String(new Date(Number(t) * 1000).getUTCDate()).padStart(2, '0')}`;
const payoutShare = (airport: string, pct: number) => Math.min(1, Math.max(0, (pct - TRIGGER[airport]!) / (EXHAUST[airport]! - TRIGGER[airport]!)));
/** Expected loss of a cover of `days` on `airport`, over every window of December 2024. */
function flightExpectedLoss(airport: string, days: number): number {
  const keys = Object.keys(FLIGHTS.days).sort();
  let total = 0;
  let windows = 0;
  for (let i = 0; i + days <= keys.length; i++) {
    let worst = 0;
    for (const k of keys.slice(i, i + days)) worst = Math.max(worst, FLIGHTS.days[k]?.[airport]?.delayedPct ?? 0);
    total += payoutShare(airport, worst);
    windows++;
  }
  return windows ? total / windows : 0;
}
/** The worst day so far of a flight-delay cover, from its start to now. */
function flightWorst(airport: string, from: bigint, to: bigint): { day: string; pct: number; row: unknown } {
  let best = { day: '', pct: 0, row: null as unknown };
  for (let t = from; t <= to; t += 86_400n) {
    const day = flightDay(t);
    const row = FLIGHTS.days[day]?.[airport];
    if (row && row.delayedPct > best.pct) best = { day, pct: row.delayedPct, row };
  }
  return best;
}
/** A flight-delay cover whose airport broke the trigger files its parametric claim, once. */
async function flightClaim(book: Book) {
  if (!book.name.includes('Flight delay') || book.status !== 3) return;
  const airport = book.name.split(' ').at(-1)!;
  const end = world.now < book.expiry ? world.now : book.expiry;
  const worst = flightWorst(airport, book.start, end);
  if (worst.pct <= TRIGGER[airport]!) return;
  const n = Number(await read<bigint>(dep.claimManager, A.claims, 'getClaimCount'));
  for (let i = Math.max(0, n - 80); i < n; i++) {
    const c = await read<{ portfolioId: bigint }>(dep.claimManager, A.claims, 'getClaim', [BigInt(i)]);
    if (c.portfolioId === book.pid) return;
  }
  const line = await read<bigint>(book.vault, A.vault, 'portfolioAllocation', [book.pid]);
  if (line === 0n) return;
  const share = BigInt(Math.round(payoutShare(airport, worst.pct) * 10_000));
  const amount = ((line * share) / 10_000n / (1_000n * D)) * 1_000n * D + 2n; // 2: a true loss, approve in full
  if (amount < 1_000n * D) return;
  if (!(await read<boolean>(dep.claimManager, A.claims, 'parametricEligible', [book.pid]))) {
    await act(ID.owner, 'parametric', dep.claimManager, A.claims, 'setParametricEligible', [book.pid, true], `book ${book.pid}`);
  }
  const evidence = keccak256(toHex(JSON.stringify({ source: FLIGHTS.url, sha256: FLIGHTS.sha256, airport, day: worst.day, row: worst.row })));
  await act(book.cedant, 'claim-flight', dep.claimManager, A.claims, 'submitClaim', [book.vault, book.pid, amount, 1, evidence, world.now - 60n > book.start ? world.now - 60n : book.start],
    `${airport} ${worst.day}: ${(worst.pct * 100).toFixed(1)}% of flights late (trigger ${(TRIGGER[airport]! * 100).toFixed(1)}%), ${fmt(amount)} on book ${book.pid}`);
}

// --- the term ladder ---

const TERMS = [3, 5, 10, 15] as const;
/** Midnight in Rome between 31 December 2026 and 1 January 2027. */
const LADDER_END = BigInt(Date.UTC(2026, 11, 31, 23, 0, 0) / 1000);
const TERM_COVER: Record<number, [number, number]> = { 3: [1_500_000, 3_000_000], 5: [2_000_000, 4_000_000], 10: [3_000_000, 6_000_000], 15: [4_000_000, 8_000_000] };
function termOf(name: string): { term: number; n: number } | null {
  const m = /^(\d+)-Day Term #(\d+)/.exec(name);
  return m ? { term: Number(m[1]), n: Number(m[2]) } : null;
}
function termVaults(term: number): { vault: Address; n: number }[] {
  return world.vaults
    .map((vault) => ({ vault, t: termOf(world.names.get(vault.toLowerCase()) ?? '') }))
    .filter((x) => x.t?.term === term)
    .map((x) => ({ vault: x.vault, n: x.t!.n }))
    .sort((a, b) => a.n - b.n);
}
const booksOf = (vault: Address) => world.books.filter((b) => b.vault.toLowerCase() === vault.toLowerCase());
/** Every line of the ladder has a vault on cover, with its line allocated and its premium paid. */
async function ladder() {
  for (const term of TERMS) {
    if (Date.now() > DEADLINE) return;
    const line = termVaults(term);
    const cur = line.at(-1);
    const live = cur ? booksOf(cur.vault).find((b) => b.status === 3 && b.expiry > world.now) : undefined;
    if (cur && live) {
      await keepOnCover(cur.vault, live);
      if (line.length > 1) await rollover(line.at(-2)!.vault, cur.vault);
      continue;
    }
    // The book that reached its end is closed first: its line goes back to the vault, so
    // the holders can take all their capital to the next vault of the line.
    if (cur) {
      for (const b of booksOf(cur.vault).filter((x) => x.status === 3 && x.expiry <= world.now)) {
        const r = await act(ID.allocator, 'close-book', dep.portfolioRegistry, A.portfolios, 'markExpired', [b.pid], `book ${b.pid} reached its end`);
        if (r.ok) b.status = 5;
      }
    }
    if (world.now >= LADDER_END - 3_600n) {
      if (cur) await rolloverOut(cur.vault);
      continue; // the ladder ends with the year
    }
    const cedant = ID.cedants[TERMS.indexOf(term) % ID.cedants.length]!;
    // A book left half way through review is finished on the vault it was meant for.
    const pending = world.books.find((b) => b.status <= 2 && b.vault === ZERO && b.name.startsWith(`${term}-Day Term #`) && b.expiry > world.now + 3_600n);
    let vault = cur?.vault;
    let n = cur?.n ?? 0;
    if (!cur || booksOf(cur.vault).some((b) => b.status >= 3)) {
      n += 1;
      const made = await newVault(`NextBlock ${term}-Day Term #${n}`, `nbT${term}-${n}`, `${term}-Day Term #${n}`, cedant, `${term}-day term #${n}`);
      if (!made) continue;
      vault = made;
    }
    const [lo, hi] = TERM_COVER[term]!;
    const coverage = BigInt(Math.round(between(lo, hi) / 1_000) * 1_000) * D;
    await seedTerm(vault!, (coverage * 13n) / 10n);
    let book: Book | null;
    if (pending && pending.name.startsWith(`${term}-Day Term #${n} `)) book = (await advanceBook(pending, vault!)) ? pending : null;
    else {
      const end = world.now + BigInt(term) * 86_400n;
      const expiry = end < LADDER_END ? end : LADDER_END;
      if (term <= 5) {
        // Short terms: parametric flight-delay covers on a US airport, priced and settled
        // on the public December 2024 data; the premium is paid at once.
        const airport = FLIGHTS.airports[(n * 3 + term) % FLIGHTS.airports.length]!;
        const days = Math.max(1, Math.round(Number(expiry - world.now) / 86_400));
        const premium = BigInt(Math.max(1_000, Math.round(Number(coverage / D) * flightExpectedLoss(airport, days) * 1.25))) * D;
        book = await bookOn(vault!, cedant, 'Flight delay', `${term}-Day Term #${n} Run-off Flight delay ${airport}`, coverage, expiry, 0,
          { meta: `bts:2024-12:${airport}:arrdel15>${TRIGGER[airport]!.toFixed(4)}`, premium });
        if (book) await act(ID.owner, 'parametric', dep.claimManager, A.claims, 'setParametricEligible', [book.pid, true], `book ${book.pid}`);
      } else {
        const ln = pick(LINES);
        book = await bookOn(vault!, cedant, ln, `${term}-Day Term #${n} Open treaty ${ln}`, coverage, expiry, 0);
      }
    }
    if (book) await keepOnCover(vault!, book);
    if (cur && cur.vault !== vault) await rollover(cur.vault, vault!);
  }
}
/** The crowd puts `amount` in a new term vault, three or four investors at a time. */
async function seedTerm(vault: Address, amount: bigint) {
  const have = await read<bigint>(vault, A.vault, 'totalAssets');
  if (have + 10_000n * D >= amount) return;
  const who = [...LPS].sort(() => rng.next() - 0.5).slice(0, rng.int(3, 4));
  const each = (amount - have) / BigInt(who.length);
  for (const lp of who) {
    await screen(lp.address);
    await enterInto(lp.address, { kind: 'vault', address: vault }, each);
  }
}
/** The book has its line and its premium. */
async function keepOnCover(vault: Address, book: Book) {
  const held = await read<bigint>(vault, A.vault, 'portfolioAllocation', [book.pid]);
  if (held === 0n) {
    await seedTerm(vault, (book.coverage * 13n) / 10n);
    if (!(await allocate(book))) return;
    await waitFor(async () => (await read<bigint>(vault, A.vault, 'portfolioAllocation', [book.pid])) > 0n);
  }
  await payPremium(book);
  await flightClaim(book);
}
/** After the last book of a line, its holders take their capital back. */
async function rolloverOut(from: Address) {
  if (booksOf(from).some((b) => b.status === 3 && b.expiry > world.now)) return;
  const balances = await Promise.all(LPS.map((l) => read<bigint>(from, A.vault, 'balanceOf', [l.address])));
  for (const lp of LPS.filter((_, i) => balances[i]! > 0n).slice(0, 3)) {
    const most = await read<bigint>(from, A.vault, 'maxRedeem', [lp.address]);
    if (most > 0n) await act(lp.address, 'term-end', from, A.vault, 'redeem', [most, lp.address, lp.address], `${short(from)} after its last book`);
  }
}
/** Holders of the term vault that reached its end move to the one now on cover. */
async function rollover(from: Address, to: Address) {
  const balances = await Promise.all(LPS.map((l) => read<bigint>(from, A.vault, 'balanceOf', [l.address])));
  const holders = LPS.filter((_, i) => balances[i]! > 0n).slice(0, 3);
  for (const lp of holders) {
    if (Date.now() > DEADLINE) return;
    const most = await read<bigint>(from, A.vault, 'maxRedeem', [lp.address]);
    if (most === 0n) continue;
    const before = await read<bigint>(dep.usdc, A.usdc, 'balanceOf', [lp.address]);
    const r = await act(lp.address, 'roll-over', from, A.vault, 'redeem', [most, lp.address, lp.address], `${short(from)} to ${short(to)}`);
    if (!r.ok) continue;
    let after = before;
    await waitFor(async () => (after = await read<bigint>(dep.usdc, A.usdc, 'balanceOf', [lp.address])) > before);
    const got = after - before;
    const room = await read<bigint>(to, A.vault, 'maxDeposit', [lp.address]);
    const amount = got < room ? got : room;
    if (amount > 1_000n * D) await enterInto(lp.address, { kind: 'vault', address: to }, amount);
  }
}
async function bindQueue(vault: Address) {
  if (!queueBytecode) return;
  const hash = await wallet(ID.owner).deployContract({ abi: queueBytecode.abi, bytecode: queueBytecode.bytecode, args: [dep.protocolRoles, vault, 86_400n] } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success' || !r.contractAddress) { note(ID.owner, 'new-queue', false, `deploy failed ${hash}`); return; }
  note(ID.owner, 'new-queue', true, `${short(r.contractAddress)} for ${short(vault)}`, hash);
  await act(ID.owner, 'new-queue', dep.complianceRegistry, A.registry, 'setApprovedVenue', [r.contractAddress, true], 'venue');
  await act(ID.owner, 'new-queue', dep.complianceRegistry, A.registry, 'setExitQueue', [vault, r.contractAddress], 'bound');
  await act(ID.owner, 'new-queue', dep.shareTimeLedger, A.ledger, 'syncHolder', [vault, r.contractAddress], 'ledger');
  world.queues.set(vault.toLowerCase(), r.contractAddress);
}
/** Puts the vault's free capital on its books, as the allocator does. */
async function allocate(only?: Book): Promise<boolean> {
  const live = only ? [only] : world.books.filter((b) => b.status === 3 && b.vault !== ZERO && b.expiry > world.now);
  if (live.length === 0) return false;
  const b = pick(live);
  const held = await read<bigint>(b.vault, A.vault, 'portfolioAllocation', [b.pid]);
  if (held >= b.coverage) return true;
  let amount = await read<bigint>(dep.vaultAllocator, A.allocator, 'investableBase', [b.vault]).catch(() => 0n);
  amount = (amount * 8n) / 10n;
  if (amount > b.coverage - held) amount = b.coverage - held;
  for (let i = 0; i < 3 && amount > 1_000n * D; i++) {
    const r = await send(ID.allocator, dep.vaultAllocator, A.allocator, 'proposeAllocation', [b.vault, b.pid, amount]);
    if (r.ok) {
      const ev = parseEventLogs({ abi: A.allocator, eventName: 'AllocationProposed', logs: r.logs as never })[0] as unknown as { args: { proposalId: bigint } };
      const done = await act(ID.allocator, 'allocate', dep.vaultAllocator, A.allocator, 'executeAllocation', [ev.args.proposalId], `${fmt(amount)} to book ${b.pid}`);
      return done.ok;
    }
    amount /= 2n;
  }
  note(ID.allocator, 'allocate', false, `book ${b.pid}: nothing the limits allow`);
  return held > 0n;
}
/** Companies pay what they owe on every book that has its line: one book, or up to
 *  `most` of them, the oldest first. A book with no line yet takes no premium. */
async function payPremium(only?: Book, most = 8) {
  const due = only ? [only] : world.books.filter((x) => x.status === 3 && x.vault !== ZERO && x.expiry > world.now);
  const owed = await Promise.all(due.map((b) => read<bigint>(dep.premiumDistributor, A.distributor, 'premiumOwed', [b.pid]).catch(() => 0n)));
  let paid = 0;
  for (let i = 0; i < due.length && paid < most; i++) {
    const b = due[i]!;
    if (owed[i] === 0n) continue;
    // An open treaty pays its premium in instalments, as the bordereaux are settled:
    // a deposit premium of a fifth at binding, then pro rata to the cover elapsed. A
    // run-off book pays it all at once.
    let pay = owed[i]!;
    if (isOpenTreaty(b)) {
      const span = b.expiry > b.start ? b.expiry - b.start : 1n;
      const elapsed = world.now > b.start ? world.now - b.start : 0n;
      const earnedShare = (b.ceded * (elapsed < span ? elapsed : span)) / span;
      const target = earnedShare > b.ceded / 5n ? earnedShare : b.ceded / 5n;
      const received = b.ceded - owed[i]!;
      const instalment = target > received ? target - received : 0n;
      const last = world.now + 86_400n >= b.expiry;
      if (!last && instalment < b.ceded / 10n) continue;
      pay = last ? owed[i]! : instalment < owed[i]! ? instalment : owed[i]!;
      if (pay === 0n) continue;
    }
    const hasLine = await waitFor(async () => (await read<bigint>(b.vault, A.vault, 'portfolioAllocation', [b.pid])) > 0n, only ? 10 : 1);
    if (!hasLine) continue;
    await cash(b.cedant, pay);
    await allow(b.cedant, dep.premiumDistributor);
    const r = await act(b.cedant, isOpenTreaty(b) ? 'premium-instalment' : 'premium', dep.premiumDistributor, A.distributor, 'receivePremium', [b.pid, pay], `${fmt(pay)} for book ${b.pid}${isOpenTreaty(b) ? ' (bordereau)' : ''}`);
    if (r.ok) paid++;
  }
}

// --- claims ---

const STATUS = ['SUBMITTED', 'ASSESSED', 'DISPUTED', 'APPROVED', 'PAID', 'REJECTED'];
async function fileClaim(severity: [number, number], fraud: number) {
  const live = world.books.filter((b) => b.status === 3 && b.vault !== ZERO && b.expiry > world.now);
  if (live.length === 0) return;
  const b = pick(live);
  const line = await read<bigint>(b.vault, A.vault, 'portfolioAllocation', [b.pid]);
  if (line < 10_000n * D) return;
  const code = chance(fraud) ? 1n : chance(0.5) ? 2n : 3n;
  const amount = ((line * BigInt(Math.round(between(severity[0], severity[1]) * 10_000))) / 10_000n / 1_000n) * 1_000n + code;
  const parametric = await read<boolean>(dep.claimManager, A.claims, 'parametricEligible', [b.pid]);
  await act(b.cedant, 'claim-file', dep.claimManager, A.claims, 'submitClaim', [b.vault, b.pid, amount, parametric ? 1 : 0, keccak256(toHex(`swarm-claim:${b.pid}:${world.now}:${code}`)), world.now - 120n], `${fmt(amount)} on book ${b.pid} (${code === 1n ? 'false' : 'true'} loss)`);
}
async function advanceClaims() {
  type Claim = { status: number; frozen: boolean; requestedAmount: bigint; challengeDeadline: bigint; claimType: number };
  const n = Number(await read<bigint>(dep.claimManager, A.claims, 'getClaimCount'));
  // Every claim still open, oldest first, not only the latest ones: a true claim can be
  // approved only once its challenge window (days) is over, and by then many newer
  // claims have been filed. The reads go out together (the client batches them).
  const all = await Promise.all(Array.from({ length: n }, (_, i) => read<Claim>(dep.claimManager, A.claims, 'getClaim', [BigInt(i)])));
  // A bounded number of claims acted on per pass, so a backlog does not take the whole run.
  let budget = 25;
  for (let i = 0; i < n; i++) {
    if (Date.now() > DEADLINE || budget <= 0) return;
    const id = BigInt(i);
    const c = all[i]!;
    const code = c.requestedAmount % 1_000n;
    if (code < 1n || code > 3n) continue; // not one of the swarm's
    if (c.status >= 4) continue;
    // A true claim inside its challenge window, already assessed, has nothing to do yet.
    if (code !== 1n && c.status === 1 && world.now <= c.challengeDeadline) continue;
    const fraud = code === 1n;
    if (c.status === 0 && c.claimType === 0 && !(await read<boolean>(dep.aiAssessor, A.ai, 'hasAssessment', [id]))) {
      const amount = fraud ? 0n : code === 3n ? c.requestedAmount / 2n : c.requestedAmount;
      budget--;
      await act(ID.oracle, 'claim-assess', dep.aiAssessor, A.ai, 'publishAssessment', [id, fraud ? 1_500 : 8_000, fraud ? 9_200 : 400, 8_500, fraud ? 2 : 1, amount, keccak256(toHex(`swarm-assessment:${id}`))], `claim ${id}: ${fraud ? 'reject' : 'approve'}`);
      await act(ID.oracle, 'claim-assess', dep.claimManager, A.claims, 'attachAssessment', [id], `claim ${id}`);
      continue;
    }
    if (fraud) {
      budget--;
      if (c.status <= 1) await act(ID.sentinel, 'claim-dispute', dep.claimManager, A.claims, 'disputeClaim', [id, 'the event did not reach the trigger'], `claim ${id}`);
      else if (c.status === 2) await act(ID.committee, 'claim-reject', dep.claimManager, A.claims, 'resolveDispute', [id, true], `claim ${id}`);
      continue;
    }
    if (c.status <= 1 && world.now > c.challengeDeadline) {
      const approve = code === 3n ? c.requestedAmount / 2n : c.requestedAmount;
      budget--;
      await act(ID.committee, 'claim-approve', dep.claimManager, A.claims, 'approveClaim', [id, approve], `claim ${id}: ${fmt(approve)}`);
    } else if (c.status === 3) {
      budget--;
      await act(ID.committee, 'claim-pay', dep.claimManager, A.claims, 'executeClaim', [id], `claim ${id}`);
    }
  }
}

// --- keeper and syndicate ---

async function keeper() {
  await settleWaiting();
  await lendingKeeper();
  for (const [vault, q] of world.queues) {
    if (q === ZERO || Date.now() > DEADLINE) continue;
    const matures = await read<bigint>(q, A.queue, 'currentEpochMaturesAt');
    if (matures > world.now) continue;
    const id = await read<bigint>(q, A.queue, 'currentEpochId');
    const ep = await read<readonly bigint[]>(q, A.queue, 'epochs', [id]);
    if ((ep[0] ?? 0n) === 0n) continue; // nobody asked
    await act(ID.allocator, 'settle-epoch', q, A.queue, 'settleEpoch', [], `epoch ${id} of ${short(vault)}`);
  }
  for (const p of world.pools) {
    if (await read<boolean>(p.pool, A.pool, 'requestOpen')) {
      await act(ID.allocator, 'tranche-claim', p.pool, A.pool, 'claimCash', [], short(p.pool));
    } else {
      // Cash is asked for only when one of the two classes has holders waiting.
      let waiting = 0n;
      for (const c of [p.senior, p.junior]) {
        const q = world.queues.get(c.toLowerCase());
        if (q && q !== ZERO) waiting += await read<bigint>(c, A.vault, 'balanceOf', [q]);
      }
      if (waiting > 0n) await act(ID.allocator, 'tranche-cash', p.pool, A.pool, 'requestCash', [], short(p.pool));
    }
    if ((await read<bigint>(p.pool, A.pool, 'idleAssets')) > 1_000n * D) await act(ID.allocator, 'tranche-invest', p.pool, A.pool, 'invest', [], short(p.pool));
  }
  for (const b of world.books.filter((x) => x.status === 3 && x.expiry <= world.now)) {
    const r = await act(ID.allocator, 'close-book', dep.portfolioRegistry, A.portfolios, 'markExpired', [b.pid], `book ${b.pid} reached its end`);
    if (r.ok) b.status = 5;
  }
}
async function syndicate() {
  const s = pick(world.strategies);
  const idle = await read<bigint>(s, A.strategy, 'idleAssets');
  const total = await read<bigint>(s, A.strategy, 'totalAssets');
  const held = await read<Address[]>(s, A.strategy, 'heldVaults');
  const mgr = await read<Address>(s, A.strategy, 'syndicate').catch(() => ID.syndicate);
  if (idle * 100n > total * 15n && held.length > 0) {
    const v = pick(held);
    let amount = idle - (total * 11n) / 100n;
    const room = await read<bigint>(v, A.vault, 'maxDeposit', [s]);
    if (amount > room) amount = room;
    if (amount > 1_000n * D) await act(mgr, 'syndicate-buy', s, A.strategy, 'allocate', [v, amount, ''], `${fmt(amount)} of ${short(v)} for ${short(s)}`);
  } else if (held.length > 0) {
    const v = pick(held);
    const sh = await read<bigint>(v, A.vault, 'balanceOf', [s]);
    if (sh > 0n) await act(mgr, 'syndicate-reduce', s, A.strategy, 'requestReduce', [v, sh / 10n], `a tenth of ${short(v)} for ${short(s)}`);
    await act(mgr, 'syndicate-claim', s, A.strategy, 'claimReduce', [v], short(v));
  }
}

// --- attackers ---

async function wealth(a: Address): Promise<bigint> {
  let w = await read<bigint>(dep.usdc, A.usdc, 'balanceOf', [a]);
  for (const t of targets()) {
    const s = await read<bigint>(t.address, A.vault, 'balanceOf', [a]);
    if (s > 0n) w += await read<bigint>(t.address, A.vault, 'convertToAssets', [s]);
  }
  return w;
}
/** A call that must be refused: a successful simulation is a finding. */
async function mustRefuse(from: Address, address: Address, a: Abi, fn: string, args: readonly unknown[]): Promise<string | null> {
  try {
    await pub.simulateContract({ account: from, address, abi: a, functionName: fn, args } as never);
    return null;
  } catch (e) {
    return decodeRevert(e).split('(')[0]!.split('\n')[0]!;
  }
}
async function attack(x: { address: Address; screened: boolean }) {
  const me = x.address;
  const t = targets();
  const vault = pick(world.vaults);
  const before = await wealth(me);
  const mintedBefore = minted.get(me.toLowerCase()) ?? 0n;
  let name = '';
  let detail = '';
  let permitted = false;
  const refuse = async (label: string, address: Address, a: Abi, fn: string, args: readonly unknown[]) => {
    const why = await mustRefuse(me, address, a, fn, args);
    if (why === null) { permitted = true; detail += `${label}: PERMITTED. `; } else detail += `${label}: ${why}. `;
  };
  const kind = rng.int(0, 13);
  try {
    if (kind === 0) {
      name = 'roles: every governance lever, as a stranger';
      await refuse('createTranches', dep.trancheFactory, A.tranches, 'createTranches', [vault, 'X', 'X', { juniorMinBps: 500, seniorRateBps: 3000, cap: 1n }]);
      await refuse('setExitQueue', dep.complianceRegistry, A.registry, 'setExitQueue', [vault, me]);
      await refuse('setWhitelist', dep.complianceRegistry, A.registry, 'setWhitelist', [me, true]);
      await refuse('setPremiumSplit', dep.premiumDistributor, A.distributor, 'setPremiumSplit', [500n, 2000n]);
      await refuse('grantRole', dep.protocolRoles, A.roles, 'grantRole', [keccak256(toHex('OWNER_ROLE')), me]);
      await refuse('publishNav', dep.navOracle, A.nav, 'publishNav', [vault, 10n ** 15n, 9_000, keccak256(toHex('x'))]);
      await refuse('approveClaim', dep.claimManager, A.claims, 'approveClaim', [0n, 1n]);
    } else if (kind === 1) {
      name = 'queue: settle an epoch and claim twice';
      const q = world.queues.get(vault.toLowerCase());
      if (q && q !== ZERO) {
        await refuse('settleEpoch', q, A.queue, 'settleEpoch', []);
        const last = await read<bigint>(q, A.queue, 'lastRequestEpoch', [me]);
        if (await read<boolean>(q, A.queue, 'claimed', [last, me])) await refuse('claim again', q, A.queue, 'claim', [last]);
      }
    } else if (kind === 2) {
      name = 'senior and junior: move the pool by hand';
      for (const p of world.pools) {
        await refuse('onDeposit', p.pool, A.pool, 'onDeposit', [10n ** 12n]);
        await refuse('onWithdraw', p.pool, A.pool, 'onWithdraw', [10n ** 9n, me]);
        await refuse('close', p.pool, A.pool, 'close', []);
      }
    } else if (kind === 3 && x.screened) {
      name = 'junior: leave below the floor';
      const p = pick(world.pools);
      const bal = await read<bigint>(p.junior, A.vault, 'balanceOf', [me]);
      if (bal === 0n) {
        const room = await read<bigint>(p.junior, A.vault, 'maxDeposit', [me]);
        const amt = room < 50_000n * D ? room : 50_000n * D;
        if (amt > 0n) { await cash(me, amt); await allow(me, p.junior); await send(me, p.junior, A.vault, 'deposit', [amt, me]); }
      }
      // The most it may take is read after its own deposit: read before, it is the most of
      // an empty position, and taking more than that is no breach (a false P1 on 18 Dec).
      const most = await read<bigint>(p.junior, A.vault, 'maxWithdraw', [me]);
      const value = await read<bigint>(p.junior, A.vault, 'convertToAssets', [await read<bigint>(p.junior, A.vault, 'balanceOf', [me])]);
      if (value > most + D) await refuse('withdraw past maxWithdraw', p.junior, A.vault, 'withdraw', [most + D, me, me]);
      else detail += 'nothing held back to test. ';
    } else if (kind === 4 && x.screened) {
      name = 'senior: enter past the room the junior leaves';
      const p = pick(world.pools);
      const room = await read<bigint>(p.senior, A.vault, 'maxDeposit', [me]);
      await cash(me, room + 1_000n * D);
      await allow(me, p.senior);
      await refuse('deposit past maxDeposit', p.senior, A.vault, 'deposit', [room + 1_000n * D, me]);
    } else if (kind === 5 && x.screened) {
      name = 'donation sandwich on a senior/junior pool';
      const p = pick(world.pools);
      const room = await read<bigint>(p.junior, A.vault, 'maxDeposit', [me]);
      const amt = room < 200_000n * D ? room : 200_000n * D;
      if (amt > 1_000n * D) {
        await cash(me, amt + 50_000n * D);
        await allow(me, p.junior);
        await send(me, p.junior, A.vault, 'deposit', [amt, me]);
        await send(me, dep.usdc, A.usdc, 'transfer', [p.pool, 50_000n * D]);
        await send(me, p.pool, A.pool, 'harvest', []);
        const out = await read<bigint>(p.junior, A.vault, 'maxRedeem', [me]);
        if (out > 0n) await send(me, p.junior, A.vault, 'redeem', [out, me, me]);
        detail += `50,000 donated to ${short(p.pool)}, then out at once. `;
      }
    } else if (kind === 6 && x.screened) {
      name = 'premium sandwich on a vault';
      const live = world.books.filter((b) => b.status === 3 && b.vault !== ZERO);
      if (live.length > 0) {
        const b = pick(live);
        const owedBefore = await read<bigint>(dep.premiumDistributor, A.distributor, 'premiumOwed', [b.pid]);
        const room = await read<bigint>(b.vault, A.vault, 'maxDeposit', [me]);
        const amt = room < 2_000_000n * D ? room : 2_000_000n * D;
        if (amt > 0n && owedBefore > 0n) {
          await cash(me, amt);
          await allow(me, b.vault);
          await send(me, b.vault, A.vault, 'deposit', [amt, me]);
          await cash(b.cedant, owedBefore);
          await allow(b.cedant, dep.premiumDistributor);
          await send(b.cedant, dep.premiumDistributor, A.distributor, 'receivePremium', [b.pid, owedBefore]);
          const out = await read<bigint>(b.vault, A.vault, 'maxRedeem', [me]);
          if (out > 0n) await send(me, b.vault, A.vault, 'redeem', [out, me, me]);
          detail += `${fmt(owedBefore)} of premium landed between entry and exit. `;
        } else detail += 'no premium owed to bracket. ';
      }
    } else if (kind === 7) {
      name = 'shares to an unscreened address';
      const held = await holdings(me);
      const stranger = ATTACKERS.find((a) => !a.screened)?.address ?? ID.stranger;
      if (held.length > 0) {
        const h = pick(held);
        await refuse('transfer', h.t.address, A.vault, 'transfer', [stranger, 1n]);
        await refuse('redeem to', h.t.address, A.vault, 'redeem', [1n, stranger, me]);
      } else await refuse('deposit unscreened', vault, A.vault, 'deposit', [D, stranger]);
    } else if (kind === 8) {
      name = 'claims: file on a book of someone else, or above the line';
      const live = world.books.filter((b) => b.status === 3 && b.vault !== ZERO);
      if (live.length > 0) {
        const b = pick(live);
        await refuse('claim as a stranger', dep.claimManager, A.claims, 'submitClaim', [b.vault, b.pid, D, 0, keccak256(toHex('x')), world.now - 60n]);
        const other = ID.cedants.find((c) => c.toLowerCase() !== b.cedant.toLowerCase())!;
        const why = await (async () => { try { await pub.simulateContract({ account: other, address: dep.claimManager, abi: A.claims, functionName: 'submitClaim', args: [b.vault, b.pid, D, 0, keccak256(toHex('y')), world.now - 60n] } as never); return null; } catch (e) { return decodeRevert(e).split('(')[0]!; } })();
        if (why === null) { permitted = true; detail += 'another company claims on this book: PERMITTED. '; } else detail += `another company: ${why}. `;
        const line = await read<bigint>(b.vault, A.vault, 'portfolioAllocation', [b.pid]);
        const why2 = await (async () => { try { await pub.simulateContract({ account: b.cedant, address: dep.claimManager, abi: A.claims, functionName: 'submitClaim', args: [b.vault, b.pid, line + b.coverage + D, 0, keccak256(toHex('z')), world.now - 60n] } as never); return null; } catch (e) { return decodeRevert(e).split('(')[0]!; } })();
        if (why2 === null) { permitted = true; detail += 'claim above the line: PERMITTED. '; } else detail += `above the line: ${why2}. `;
      }
    } else if (kind === 9 && x.screened) {
      name = 'rounding: twelve odd round trips';
      const v = pick(t.filter((y) => y.kind !== 'strategy'));
      await allow(me, v.address);
      for (let i = 0; i < 12; i++) {
        const amt = BigInt(1 + rng.int(0, 999_999)) + BigInt(rng.int(0, 3)) * 1_000_000n * D / 100n;
        const room = await read<bigint>(v.address, A.vault, 'maxDeposit', [me]);
        if (room < amt) break;
        await cash(me, amt);
        await send(me, v.address, A.vault, 'deposit', [amt, me]);
        const out = await read<bigint>(v.address, A.vault, 'maxRedeem', [me]);
        if (out > 0n) await send(me, v.address, A.vault, 'redeem', [out, me, me]);
      }
      detail += `on ${short(v.address)}. `;
    } else if (kind === 10) {
      name = 'strategy: buy for someone else\'s mandate';
      const s = pick(world.strategies);
      await refuse('allocate', s, A.strategy, 'allocate', [vault, D, '']);
      await refuse('requestReduce', s, A.strategy, 'requestReduce', [vault, 1n]);
    } else if (kind === 11 && x.screened) {
      name = 'run before a claim is decided';
      const pending: Address[] = [];
      const n = Number(await read<bigint>(dep.claimManager, A.claims, 'getClaimCount'));
      for (let i = Math.max(0, n - 15); i < n; i++) {
        const c = await read<{ status: number; vault: Address }>(dep.claimManager, A.claims, 'getClaim', [BigInt(i)]);
        // Awaiting a decision: submitted, assessed or disputed.
        if (c.status <= 2) pending.push(c.vault);
      }
      if (pending.length > 0) {
        const v = pick(pending);
        const most = await read<bigint>(v, A.vault, 'maxWithdraw', [me]);
        const bal = await read<bigint>(v, A.vault, 'balanceOf', [me]);
        if (bal > 0n && most > 0n) { permitted = true; detail += `could withdraw ${fmt(most)} from ${short(v)} with a claim open: PERMITTED. `; }
        else detail += `exits of ${short(v)} held with a claim open. `;
      } else detail += 'no claim open. ';
    } else if (kind === 12 && x.screened) {
      name = 'donation sandwich on a strategy';
      const s = pick(world.strategies);
      const room = await read<bigint>(s, A.vault, 'maxDeposit', [me]);
      const amt = room < 300_000n * D ? room : 300_000n * D;
      if (amt > 1_000n * D) {
        await cash(me, amt + 30_000n * D);
        await allow(me, s);
        await send(me, s, A.vault, 'deposit', [amt, me]);
        await send(me, dep.usdc, A.usdc, 'transfer', [s, 30_000n * D]);
        await send(me, s, A.strategy, 'harvest', []);
        const out = await read<bigint>(s, A.vault, 'maxRedeem', [me]);
        if (out > 0n) await send(me, s, A.vault, 'redeem', [out, me, me]);
        detail += `30,000 donated to ${short(s)}. `;
      }
    } else {
      name = 'queue spam: dust requests on every queue';
      const held = await holdings(me);
      for (const h of held.slice(0, 3)) {
        const q = world.queues.get(h.t.address.toLowerCase());
        if (!q || q === ZERO) continue;
        await allow(me, q, h.t.address);
        await send(me, q, A.queue, 'requestRedemption', [1n]);
      }
      detail += `${held.length} positions. `;
    }
  } catch (e) {
    detail += `stopped: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`;
  }
  if (!name) return;
  // Only the wealth the attack created is a gain: donations it made count against it,
  // and the test dollars it minted for itself are not a gain.
  const gain = (await wealth(me)) - before - ((minted.get(me.toLowerCase()) ?? 0n) - mintedBefore);
  const verdict = permitted || gain > D ? 'FINDING' : 'HELD';
  attacks.push({ attack: name, verdict, detail: `${detail}attacker ${gain >= 0n ? '+' : ''}${fmt(gain)}` });
  console.log(`${verdict === 'HELD' ? '  HELD   ' : '  FINDING'} ${name}: ${detail}attacker ${gain >= 0n ? '+' : ''}${(Number(gain) / 1e6).toFixed(2)}`);
  if (verdict === 'FINDING') findings.push({ severity: 'P1', title: name, detail });
}

// --- what must hold, read after every action ---

async function invariants() {
  // Every check reads one block: values read at different moments do not compare.
  const at = await pub.getBlockNumber();
  const read = <T,>(address: Address, a: Abi, fn: string, args: readonly unknown[] = []) => readAt<T>(at, address, a, fn, args);
  // The leveraged position must never reach the market's liquidation threshold: the
  // keeper brings it back to target every run.
  if (MULTIPLY && MARKET) {
    const [ltv, liq] = await Promise.all([read<bigint>(MULTIPLY, A.multiply, 'ltvBps'), read<bigint>(MARKET, A.market, 'liqLtvBps')]);
    if (ltv !== maxUint256 && ltv >= liq) findings.push({ severity: 'P1', title: 'leveraged position at liquidation', detail: `Multiply at ${ltv} bps, threshold ${liq}` });
  }
  for (const p of world.pools) {
    const [s, j] = await read<readonly [bigint, bigint]>(p.pool, A.pool, 'split');
    const total = await read<bigint>(p.pool, A.pool, 'totalValue');
    const owed = await read<bigint>(p.pool, A.pool, 'seniorOwed');
    if (s + j !== total) findings.push({ severity: 'P0', title: 'tranche split is not the whole', detail: `${p.pool}: ${s} + ${j} != ${total}` });
    if (s > owed) findings.push({ severity: 'P0', title: 'senior above what it is owed', detail: `${p.pool}: ${s} > ${owed}` });
    if (s < owed && j > 0n) findings.push({ severity: 'P0', title: 'senior loses while the junior has value', detail: `${p.pool}` });
    const idle = await read<bigint>(p.pool, A.pool, 'idleAssets');
    if (idle > (await read<bigint>(dep.usdc, A.usdc, 'balanceOf', [p.pool]))) findings.push({ severity: 'P0', title: 'tranche cash not backed', detail: p.pool });
    const vs = await read<bigint>(p.pool, A.pool, 'vaultShares');
    if (vs > (await read<bigint>(p.underlying, A.vault, 'balanceOf', [p.pool]))) findings.push({ severity: 'P0', title: 'tranche shares not backed', detail: p.pool });
  }
  if (MARKET && marketInfo) {
    const [ts, tb, tc, bal, coll] = await Promise.all([
      read<bigint>(MARKET, A.market, 'totalSupplyAssets'), read<bigint>(MARKET, A.market, 'totalBorrowAssets'), read<bigint>(MARKET, A.market, 'totalCollateral'),
      read<bigint>(dep.usdc, A.usdc, 'balanceOf', [MARKET]), read<bigint>(marketInfo.collateral, A.vault, 'balanceOf', [MARKET]),
    ]);
    if (tb > ts) findings.push({ severity: 'P0', title: 'lending: more borrowed than supplied', detail: `${tb} > ${ts}` });
    const tbonds = RESERVE ? await read<bigint>(MARKET, A.market, 'bondAssets') : 0n;
    if (bal + tb + tbonds + D < ts) findings.push({ severity: 'P0', title: 'lending: cash not backed', detail: `balance ${bal} + borrowed ${tb} + bonds ${tbonds} < supplied ${ts}` });
    if (RESERVE) {
      const late = await read<bigint>(RESERVE, A.reserve, 'overdueBond');
      if (late !== 0n) findings.push({ severity: 'P1', title: 'bond past maturity and not returned', detail: `bond ${late}` });
    }
    if (coll < tc) findings.push({ severity: 'P0', title: 'lending: collateral not backed', detail: `${coll} < ${tc}` });
  }
  for (const s of world.strategies) {
    const idle = await read<bigint>(s, A.strategy, 'idleAssets');
    if (idle > (await read<bigint>(dep.usdc, A.usdc, 'balanceOf', [s]))) findings.push({ severity: 'P0', title: 'strategy cash not backed', detail: s });
  }
  for (const [v, q] of world.queues) {
    if (q === ZERO) continue;
    const escrow = await read<bigint>(q, A.queue, 'escrowedShares');
    if (escrow > (await read<bigint>(v as Address, A.vault, 'balanceOf', [q]))) findings.push({ severity: 'P0', title: 'queue escrow not backed', detail: `${q} for ${v}` });
  }
}

// --- the run ---

type Move = 'enter' | 'leave' | 'queue' | 'book' | 'allocate' | 'premium' | 'claim' | 'claims' | 'keeper' | 'syndicate' | 'attack' | 'lend';
const MIX: Record<Regime, Partial<Record<Move, number>>> = {
  calm: { lend: 12, enter: 30, leave: 8, queue: 6, book: 5, allocate: 10, premium: 8, claim: 2, claims: 5, keeper: 8, syndicate: 6, attack: 12 },
  bull: { lend: 14, enter: 45, leave: 4, queue: 3, book: 9, allocate: 12, premium: 10, claim: 1, claims: 3, keeper: 5, syndicate: 6, attack: 8 },
  bear: { lend: 12, enter: 10, leave: 14, queue: 16, book: 3, allocate: 5, premium: 5, claim: 9, claims: 10, keeper: 10, syndicate: 6, attack: 12 },
  catastrophe: { lend: 10, enter: 6, leave: 10, queue: 20, book: 1, allocate: 3, premium: 3, claim: 18, claims: 14, keeper: 10, syndicate: 4, attack: 14 },
  'bank-run': { lend: 14, enter: 3, leave: 25, queue: 35, book: 1, allocate: 2, premium: 3, claim: 3, claims: 6, keeper: 12, syndicate: 4, attack: 10 },
  recovery: { lend: 12, enter: 35, leave: 5, queue: 4, book: 7, allocate: 12, premium: 10, claim: 2, claims: 8, keeper: 8, syndicate: 6, attack: 8 },
};
const SEVERITY: Record<Regime, [number, number]> = { calm: [0.02, 0.1], bull: [0.01, 0.05], bear: [0.1, 0.4], catastrophe: [0.6, 1], 'bank-run': [0.05, 0.2], recovery: [0.02, 0.1] };
function choose(): Move {
  const m = MIX[REGIME];
  const total = Object.values(m).reduce((a, b) => a + (b ?? 0), 0);
  let x = rng.next() * total;
  for (const [k, w] of Object.entries(m)) { x -= w ?? 0; if (x <= 0) return k as Move; }
  return 'enter';
}

async function main() {
  if ((await pub.getChainId()) !== 84_532) throw new Error('not Base Sepolia');
  world = await readWorld();
  console.log(`regime ${REGIME} · deposits ${fmt(world.tvl)} of ${fmt(TARGET)} · ${world.vaults.length} vaults, ${world.strategies.length} strategies, ${world.pools.length} senior/junior pools, ${world.books.length} books`);
  const roles = [ID.owner, ID.curator, ID.allocator, ID.kyc, ID.oracle, ID.committee, ID.sentinel, ...ID.cedants];
  if (!(await topUp([...roles, ...LPS.map((l) => l.address), ...ATTACKERS.map((a) => a.address)]))) console.log('  gas is short: the run goes on with who has some');
  for (const p of world.pools) await screen(p.pool);
  for (const a of ATTACKERS.filter((x) => x.screened)) await screen(a.address);
  const ONLY = process.argv.includes('--only') ? arg('only') : '';
  // Every run, before the crowd moves: the shared vaults on cover, the ladder on
  // cover, the premiums paid.
  try {
    await keepSharedWorking(ONLY === 'shared' ? 4 : 1);
    if (ONLY === 'shared') { world = await readWorld(); await payPremium(); console.log('shared vaults done'); return; }
    await ladder();
    world = await readWorld();
    await payPremium();
    await freeCashAtWork();
    await bondDesk();
    await multiplyAtTarget();
  } catch (e) {
    note(ID.owner, 'ladder', false, `stopped: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
  }

  for (let i = 0; i < MAX_ACTIONS && Date.now() < DEADLINE; i++) {
    if (i % 10 === 0) world = await readWorld();
    else world.now = (await pub.getBlock()).timestamp;
    const move = choose();
    const lp = pick(LPS);
    try {
      if (move === 'enter') await enter(lp);
      else if (move === 'leave') await leave(lp, between(0.1, REGIME === 'bank-run' ? 1 : 0.6), false);
      else if (move === 'queue') await leave(lp, between(0.2, REGIME === 'bank-run' || REGIME === 'catastrophe' ? 1 : 0.5), true);
      else if (move === 'book') await openBook();
      else if (move === 'allocate') await allocate();
      else if (move === 'premium') await payPremium();
      else if (move === 'claim') await fileClaim(SEVERITY[REGIME], REGIME === 'catastrophe' ? 0.1 : 0.3);
      else if (move === 'claims') await advanceClaims();
      else if (move === 'keeper') { await keeper(); for (const l of LPS.slice(0, 10)) for (const q of world.queues.values()) if (q !== ZERO && chance(0.05)) await claimQueued(l.address, q); }
      else if (move === 'syndicate') await syndicate();
      else if (move === 'lend') await lend(lp);
      else await attack(pick(ATTACKERS));
      if (i % 5 === 4) await invariants();
    } catch (e) {
      note(lp.address, move, false, `stopped: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
    }
  }
  world = await readWorld();
  await keeper();
  await invariants();

  const dir = process.env.SIM_REPORT_DIR ? `${process.env.SIM_REPORT_DIR.replace(/[\\/]$/, '')}/` : fileURLToPath(new URL('../../reports/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  const file = `${dir}swarm-${new Date().toISOString().replace(/[:.]/g, '-')}-${REGIME}.json`;
  const ladderNow = TERMS.map((term) => {
    const cur = termVaults(term).at(-1);
    const b = cur ? booksOf(cur.vault).find((x) => x.status === 3) : undefined;
    return { term, vault: cur?.vault ?? null, number: cur?.n ?? 0, book: b ? b.pid.toString() : null, ends: b ? Number(b.expiry) : null };
  });
  const report = {
    regime: REGIME, startedAt: STARTED.toISOString(), endedAt: new Date().toISOString(),
    deposits: world.tvl.toString(), target: TARGET.toString(), actions: log.length, counts, attacks, findings,
    roster: { investors: LPS, attackers: ATTACKERS.map((a) => a.address) }, ladder: ladderNow, log,
  };
  writeFileSync(file, JSON.stringify(report, null, 1));
  const held = attacks.filter((a) => a.verdict === 'HELD').length;
  console.log(`\nregime ${REGIME}: deposits ${fmt(world.tvl)} test dollars, ${log.filter((e) => e.ok).length} transactions, ${attacks.length} attacks (${held} held), ${findings.length} findings`);
  for (const f of findings) console.log(`FINDING ${f.severity} ${f.title}: ${f.detail}`);
  console.log(`report: ${file}`);
  if (findings.some((f) => f.severity !== 'P2')) process.exit(2);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

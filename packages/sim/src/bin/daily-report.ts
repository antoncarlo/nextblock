/**
 * The daily report of the simulation generation, written at midnight in Rome: where the
 * money is, how each strategy is doing, the term ladder, who put in or took out what and
 * when, premiums, claims, and what the swarm did in each of its hourly runs.
 *
 * Everything is read from the chain, except what only the swarm knows (the actions the
 * protocol refused, the attacks and their verdicts): that comes from the JSON reports the
 * hourly runs left. No key is needed: the report only reads.
 *
 *   node --experimental-strip-types src/bin/daily-report.ts --deployment <84532-sim.json> \
 *     --out <folder> [--runs <folder of swarm-*.json>] [--day 2026-12-17] [--map <keys.map.json>]
 *
 * Writes <out>/<day>.md, <out>/<day>.json and <out>/<day>-movimenti.csv.
 *
 * Author: Anton Carlo Santoro
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, http, parseEventLogs, type Abi, type Address, type Log } from 'viem';
import { baseSepolia } from 'viem/chains';

import { fromInvocation } from '../util/invocation.ts';

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${name}`);
}
const dep = JSON.parse(readFileSync(fromInvocation(arg('deployment')), 'utf8'));
const OUT = fromInvocation(arg('out'));
const RUNS = process.argv.includes('--runs') ? fromInvocation(arg('runs')) : null;
const MAP = process.argv.includes('--map') ? JSON.parse(readFileSync(fromInvocation(arg('map')), 'utf8')) as { accounts: { id: string; address: string }[] } : null;
const rpc = process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org';
const TARGET = 100_000_000;
const TZ = 'Europe/Rome';

// --- the day, in Rome ---

function romeDate(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
/** Minutes Rome is ahead of UTC at instant `d`. */
function romeOffset(d: Date): number {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'shortOffset' }).formatToParts(d).find((x) => x.type === 'timeZoneName')!.value;
  const m = /GMT([+-])(\d+)(?::(\d+))?/.exec(p);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
}
// Run at 00:05 in Rome, the day reported is the one that just ended. GitHub starts scheduled
// runs late, by hours at times (the run of 17 Dec started at 03:09 in Rome and reported 18 Dec
// instead): looking twelve hours back still lands on the day that ended.
const DAY = arg('day', romeDate(new Date(Date.now() - 12 * 60 * 60_000)));
const [y, mo, d] = DAY.split('-').map(Number) as [number, number, number];
const startMs = Date.UTC(y, mo - 1, d) - romeOffset(new Date(Date.UTC(y, mo - 1, d, 12))) * 60_000;
const endMs = Math.min(startMs + 86_400_000, Date.now());
const hhmm = (ms: number) => new Intl.DateTimeFormat('it-IT', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
const dayIt = new Intl.DateTimeFormat('it-IT', { timeZone: TZ, day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(startMs + 43_200_000));

// --- chain ---

const pub = createPublicClient({ chain: baseSepolia, batch: { multicall: true }, transport: http(rpc, { retryCount: 6, retryDelay: 800 }) });
const ABI_DIR = new URL('../../../../indexer/abis/', import.meta.url);
const abi = (name: string) => JSON.parse(readFileSync(new URL(`${name}.json`, ABI_DIR), 'utf8')) as Abi;
const A = {
  vault: abi('InsuranceVault'), strategy: abi('StrategyVault'), strategies: abi('StrategyFactory'), vaults: abi('VaultFactory'),
  registry: abi('ComplianceRegistry'), portfolios: abi('PortfolioRegistry'), distributor: abi('PremiumDistributor'),
  claims: abi('ClaimManager'), queue: abi('RedemptionQueue'), tranches: abi('TrancheFactory'), pool: abi('TranchePool'),
  market: abi('LendingMarket'), multiply: abi('MultiplyVault'), reserve: abi('BondReserve'),
};
/** Every event of every protocol contract, one ABI to read any log. */
const ALL_EVENTS: Abi = (() => {
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const f of readdirSync(new URL('.', ABI_DIR))) {
    if (!f.endsWith('.json')) continue;
    for (const e of abi(f.slice(0, -5)) as { type: string; name?: string; inputs?: { type: string }[] }[]) {
      if (e.type !== 'event') continue;
      const sig = `${e.name}(${(e.inputs ?? []).map((i) => i.type).join(',')})`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push(e);
    }
  }
  return out as Abi;
})();
/** The events each kind of contract can emit: the denominator of the coverage. */
const EVENTS_OF: Record<string, string[]> = {
  InsuranceVault: [], StrategyVault: [], TrancheVault: [], TranchePool: [], RedemptionQueue: [], LendingMarket: [], PremiumDistributor: [],
  ClaimManager: [], PortfolioRegistry: [], ComplianceRegistry: [], NavOracle: [], VaultFactory: [], StrategyFactory: [], TrancheFactory: [],
  PoolListing: [], VaultAllocator: [], AIAssessor: [], ClaimReceipt: [], PastPremiumPool: [],
};
for (const k of Object.keys(EVENTS_OF)) EVENTS_OF[k] = (abi(k) as unknown as { type: string; name: string }[]).filter((e) => e.type === 'event').map((e) => e.name);
// Events over a whole day: the Base endpoint answers 200 blocks at a time, publicnode 10,000.
const logsRpc = process.env.LOGS_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com';
const logClients = [logsRpc, rpc].map((url) => createPublicClient({ chain: baseSepolia, transport: http(url, { retryCount: 4, retryDelay: 800 }) }));
/** Once the day's last block is known every read is made at it: balances, prices and
 *  totals are those of midnight in Rome, the same moment the day's moves end at. */
let atBlock: bigint | undefined;
const read = async <T>(address: Address, a: Abi, functionName: string, args: readonly unknown[] = []): Promise<T> =>
  (await pub.readContract({ address, abi: a, functionName, args, blockNumber: atBlock } as never)) as T;
const ZERO = '0x0000000000000000000000000000000000000000';
const usd = (x: bigint | number) => (typeof x === 'bigint' ? Number(x) / 1e6 : x);
const money = (x: bigint | number) => usd(x).toLocaleString('it-IT', { maximumFractionDigits: 0 });
const pct = (x: number, digits = 2) => `${x >= 0 ? '+' : ''}${(x * 100).toLocaleString('it-IT', { maximumFractionDigits: digits, minimumFractionDigits: digits })}%`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** The first block at or after `ts` (seconds). */
async function blockAt(ts: number, head: { number: bigint; timestamp: bigint }): Promise<bigint> {
  if (ts >= Number(head.timestamp)) return head.number;
  // Old blocks are pruned on public nodes: bracket the answer near the head first, from
  // the block rate of the last hundred thousand blocks.
  const back = await pub.getBlock({ blockNumber: head.number - 100_000n });
  const perBlock = (Number(head.timestamp) - Number(back.timestamp)) / 100_000;
  let span = BigInt(Math.ceil((Number(head.timestamp) - ts) / perBlock));
  let lo = head.number - span > 0n ? head.number - span : 0n;
  let hi = head.number;
  for (let step = 1_000n; lo > 0n && Number((await pub.getBlock({ blockNumber: lo })).timestamp) > ts; step *= 2n) {
    hi = lo;
    lo = lo > step ? lo - step : 0n;
  }
  span = 0n;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    const b = await pub.getBlock({ blockNumber: mid });
    if (Number(b.timestamp) < ts) lo = mid + 1n;
    else hi = mid;
  }
  return lo;
}
async function logs(address: Address[], a: Abi, from: bigint, to: bigint): Promise<(Log & { eventName: string; args: Record<string, unknown> })[]> {
  const out: (Log & { eventName: string; args: Record<string, unknown> })[] = [];
  if (address.length === 0) return out;
  let step = 10_000n;
  let client = 0;
  for (let b = from; b <= to; ) {
    const end = b + step - 1n > to ? to : b + step - 1n;
    try {
      const raw = await logClients[client]!.getLogs({ address, fromBlock: b, toBlock: end });
      out.push(...(parseEventLogs({ abi: a, logs: raw, strict: false }) as never[]));
      b = end + 1n;
    } catch (e) {
      if (step > 200n) step = step / 2n < 200n ? 200n : step / 2n;
      else if (client + 1 < logClients.length) { client++; step = 200n; }
      else throw e;
    }
  }
  return out;
}

// --- the swarm's own reports ---

interface Run { regime: string; startedAt?: string; endedAt?: string; actions: number; counts: Record<string, { ok: number; refused: number }>; attacks: { attack: string; verdict: string; detail: string }[]; findings: { severity: string; title: string; detail: string }[]; roster?: { investors: { address: string; kind: string }[]; attackers: string[] }; log: { at: string; actor: string; action: string; ok: boolean; detail: string }[] }
function readRuns(): Run[] {
  if (!RUNS || !existsSync(RUNS)) return [];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (f.isDirectory()) walk(`${dir}/${f.name}`);
      else if (/^swarm-.*\.json$/.test(f.name)) files.push(`${dir}/${f.name}`);
    }
  };
  walk(RUNS);
  const runs = files.map((f) => JSON.parse(readFileSync(f, 'utf8')) as Run);
  return runs
    .filter((r) => { const t = Date.parse(r.startedAt ?? r.log[0]?.at ?? ''); return t >= startMs && t < startMs + 86_400_000; })
    .sort((a, b) => Date.parse(a.startedAt ?? a.log[0]?.at ?? '') - Date.parse(b.startedAt ?? b.log[0]?.at ?? ''));
}

const KIND_IT: Record<string, string> = {
  whale: 'balena', steady: 'risparmiatore', trader: 'trader', panic: 'emotivo', yield: 'cacciatore di rendimento',
  junior: 'compratore junior', senior: 'compratore senior', strategist: 'investitore in strategie',
};
const REGIME_IT: Record<string, string> = { calm: 'calmo', bull: 'rialzo', bear: 'ribasso', catastrophe: 'catastrofe', 'bank-run': 'corsa agli sportelli', recovery: 'ripresa' };
const STATUS_IT = ['presentato', 'valutato', 'contestato', 'approvato', 'pagato', 'respinto'];
const BOOK_IT = ['presentato', 'in esame', 'approvato', 'in copertura', 'sospeso', 'scaduto', 'respinto'];

async function main() {
  if ((await pub.getChainId()) !== 84_532) throw new Error('not Base Sepolia');
  const runs = readRuns();
  const who = new Map<string, string>();
  for (const a of MAP?.accounts ?? []) who.set(a.address.toLowerCase(), a.id);
  for (const r of runs) {
    for (const l of r.roster?.investors ?? []) who.set(l.address.toLowerCase(), `investitore ${KIND_IT[l.kind] ?? l.kind}`);
    for (const a of r.roster?.attackers ?? []) who.set(a.toLowerCase(), 'attaccante');
  }
  const label = (a: string) => `${who.get(a.toLowerCase()) ?? 'esterno'} ${short(a)}`;

  const head = await pub.getBlock();
  const [fromBlock, toBlockRaw] = await Promise.all([blockAt(Math.floor(startMs / 1000), head), blockAt(Math.floor(endMs / 1000), head)]);
  // The day ends at the last block before midnight.
  const toBlock = toBlockRaw > fromBlock && toBlockRaw < head.number ? toBlockRaw - 1n : toBlockRaw;
  atBlock = toBlock;

  // What exists.
  const [vaults, strategies, poolAddrs] = await Promise.all([
    read<Address[]>(dep.vaultFactory, A.vaults, 'getVaults'),
    read<Address[]>(dep.strategyFactory, A.strategies, 'getStrategies'),
    dep.trancheFactory ? read<Address[]>(dep.trancheFactory, A.tranches, 'pools') : Promise.resolve([] as Address[]),
  ]);
  const pools = await Promise.all(poolAddrs.map(async (pool) => ({ pool, senior: await read<Address>(pool, A.pool, 'senior'), junior: await read<Address>(pool, A.pool, 'junior') })));
  const names = new Map<string, string>();

  const vaultRows = await Promise.all(vaults.map(async (v) => {
    const [assets, supply, name, pps] = await Promise.all([
      read<bigint>(v, A.vault, 'totalAssets'), read<bigint>(v, A.vault, 'totalSupply'), read<string>(v, A.vault, 'vaultName').catch(() => ''),
      read<bigint>(v, A.vault, 'convertToAssets', [10n ** 18n]),
    ]);
    // Free cash lent in the market; zero on vaults built before it existed.
    const lent = await read<bigint>(v, A.vault, 'idleInvested').catch(() => 0n);
    names.set(v.toLowerCase(), name || short(v));
    return { address: v, name: name || short(v), assets: usd(assets), supply: supply.toString(), price: usd(pps), lent: usd(lent) };
  }));
  // The leveraged position, on generations that have one.
  const MUL = dep.multiplyVault && !/^0x0+$/.test(dep.multiplyVault) ? (dep.multiplyVault as Address) : null;
  const multiplyRow = MUL
    ? await Promise.all([
        read<bigint>(MUL, A.multiply, 'totalAssets'), read<bigint>(MUL, A.multiply, 'leverageBps'),
        read<bigint>(MUL, A.multiply, 'ltvBps'), read<bigint>(MUL, A.multiply, 'totalSupply'),
        read<bigint>(MUL, A.multiply, 'convertToAssets', [10n ** 12n]),
      ]).then(([assets, lev, ltv, supply, pps]) => ({ address: MUL, assets: usd(assets), leverage: Number(lev) / 10_000, ltvPct: Number(ltv) / 100, supply: supply.toString(), price: usd(pps) }))
    : null;
  const strategyRows = await Promise.all(strategies.map(async (s) => {
    const [assets, idle, name, decimals, held, status, exitsHeld] = await Promise.all([
      read<bigint>(s, A.strategy, 'totalAssets'), read<bigint>(s, A.strategy, 'idleAssets'), read<string>(s, A.strategy, 'name'),
      read<number>(s, A.strategy, 'decimals'), read<Address[]>(s, A.strategy, 'heldVaults'), read<number>(s, A.strategy, 'status'),
      read<boolean>(s, A.strategy, 'exitsHeld'),
    ]);
    const pps = await read<bigint>(s, A.strategy, 'convertToAssets', [10n ** BigInt(decimals)]);
    names.set(s.toLowerCase(), name);
    const weights = await Promise.all(held.map(async (v) => {
      const sh = await read<bigint>(v, A.vault, 'balanceOf', [s]);
      return { vault: v, value: usd(await read<bigint>(v, A.vault, 'convertToAssets', [sh])) };
    }));
    return { address: s, name, assets: usd(assets), idle: usd(idle), price: usd(pps), status, exitsHeld, held: weights };
  }));
  for (const p of pools) { names.set(p.senior.toLowerCase(), `senior di ${short(p.pool)}`); names.set(p.junior.toLowerCase(), `junior di ${short(p.pool)}`); }
  const nameOf = (a: string) => names.get(a.toLowerCase()) ?? short(a);

  // When each strategy was born: its price since then is its track record.
  const recordBlock = await blockAt(Number(dep.timestamp ?? 0), head);
  const created = await logs([dep.strategyFactory], A.strategies, recordBlock, head.number);
  const born = new Map<string, number>();
  // Base makes its blocks at a fixed interval: the time of any block is read off two
  // known ones, with no request per block (thousands of them broke the public node).
  const anchors = (await Promise.all([recordBlock, fromBlock, toBlock, head.number].map((n) => pub.getBlock({ blockNumber: n }))))
    .map((b) => [Number(b.number), Number(b.timestamp) * 1000] as const)
    .sort((x, y) => x[0] - y[0]);
  const tsOf = (bn: bigint) => {
    const n = Number(bn);
    let i = 0;
    while (i < anchors.length - 2 && n > anchors[i + 1]![0]) i++;
    const [n0, t0] = anchors[i]!;
    const [n1, t1] = anchors[i + 1]!;
    return n1 === n0 ? t0 : Math.round(t0 + ((n - n0) * (t1 - t0)) / (n1 - n0));
  };
  const stampAll = async (_bns: bigint[]) => {};
  for (const l of created) if (l.eventName === 'StrategyCreated') born.set(String(l.args.strategy).toLowerCase(), tsOf(l.blockNumber!));

  // Books, the ladder, claims.
  const nBooks = Number(await read<bigint>(dep.portfolioRegistry, A.portfolios, 'getPortfolioCount'));
  const books = await Promise.all(Array.from({ length: nBooks }, (_, i) => BigInt(i)).map(async (pid) => {
    const [p, vault, owed] = await Promise.all([
      read<{ name: string; cedant: Address; status: number; coverageLimit: bigint; cededPremium: bigint; inceptionTime: bigint; expiryTime: bigint }>(dep.portfolioRegistry, A.portfolios, 'getPortfolio', [pid]),
      read<Address>(dep.premiumDistributor, A.distributor, 'portfolioVault', [pid]),
      read<bigint>(dep.premiumDistributor, A.distributor, 'premiumOwed', [pid]).catch(() => 0n),
    ]);
    const line = vault === ZERO ? 0n : await read<bigint>(vault, A.vault, 'portfolioAllocation', [pid]).catch(() => 0n);
    return { pid: Number(pid), name: p.name, cedant: p.cedant, status: Number(p.status), coverage: usd(p.coverageLimit), premium: usd(p.cededPremium), owed: usd(owed), line: usd(line), start: Number(p.inceptionTime), end: Number(p.expiryTime), vault };
  }));
  const ladder = [3, 5, 10, 15].map((term) => {
    const mine = vaultRows.map((v) => ({ v, m: /^(\d+)-Day Term #(\d+)/.exec(v.name) })).filter((x) => x.m && Number(x.m[1]) === term).sort((a, b) => Number(a.m![2]) - Number(b.m![2]));
    const cur = mine.at(-1);
    const book = cur ? books.filter((b) => b.vault.toLowerCase() === cur.v.address.toLowerCase()).at(-1) : undefined;
    return { term, vaults: mine.length, current: cur?.v ?? null, book: book ?? null };
  });
  const nClaims = Number(await read<bigint>(dep.claimManager, A.claims, 'getClaimCount'));
  const claims = await Promise.all(Array.from({ length: nClaims }, (_, i) => BigInt(i)).map(async (id) => {
    const c = await read<{ portfolioId: bigint; vault: Address; requestedAmount: bigint; approvedAmount: bigint; status: number; submittedAt: bigint; challengeDeadline: bigint; frozen: boolean }>(dep.claimManager, A.claims, 'getClaim', [id]);
    return { id: Number(id), book: Number(c.portfolioId), vault: c.vault, requested: usd(c.requestedAmount), approved: usd(c.approvedAmount), status: c.status, submitted: Number(c.submittedAt), deadline: Number(c.challengeDeadline), frozen: c.frozen };
  }));

  // The day's flows.
  const shareHolders = [...vaults, ...strategies, ...pools.flatMap((p) => [p.senior, p.junior])];
  const queues = (await Promise.all(shareHolders.map((v) => read<Address>(dep.complianceRegistry, A.registry, 'exitQueue', [v])))).map((q, i) => ({ q, of: shareHolders[i]! })).filter((x) => x.q !== ZERO);
  const queueOf = new Map(queues.map((x) => [x.q.toLowerCase(), x.of]));
  const internal = new Set([...strategies, ...poolAddrs, ...queues.map((x) => x.q)].map((a) => a.toLowerCase()));
  const [flowLogs, queueLogs, premiumLogs, claimLogs] = await Promise.all([
    logs(shareHolders, A.vault, fromBlock, toBlock),
    logs(queues.map((x) => x.q), A.queue, fromBlock, toBlock),
    logs([dep.premiumDistributor], A.distributor, fromBlock, toBlock),
    logs([dep.claimManager], A.claims, fromBlock, toBlock),
  ]);
  await stampAll([...flowLogs, ...queueLogs, ...premiumLogs, ...claimLogs].map((l) => l.blockNumber!));
  interface Move { at: number; who: string; label: string; what: string; product: string; amount: number; tx: string }
  const moves: Move[] = [];
  for (const l of flowLogs) {
    if (l.eventName !== 'Deposit' && l.eventName !== 'Withdraw') continue;
    const owner = String(l.args.owner);
    const product = nameOf(l.address);
    const isStrategyMove = internal.has(owner.toLowerCase()) || internal.has(String(l.args.sender).toLowerCase());
    const what = l.eventName === 'Deposit' ? (isStrategyMove ? 'acquisto interno' : 'deposito') : (isStrategyMove ? 'vendita interna' : 'prelievo');
    moves.push({ at: tsOf(l.blockNumber!), who: owner, label: internal.has(owner.toLowerCase()) ? `${nameOf(owner)} ${short(owner)}` : label(owner), what, product, amount: usd(l.args.assets as bigint), tx: l.transactionHash! });
  }
  for (const l of queueLogs) {
    if (l.eventName === 'RedemptionRequested') moves.push({ at: tsOf(l.blockNumber!), who: String(l.args.lp), label: label(String(l.args.lp)), what: 'richiesta di uscita (quote)', product: nameOf(queueOf.get(l.address.toLowerCase()) ?? l.address), amount: 0, tx: l.transactionHash! });
    if (l.eventName === 'RedemptionClaimed') moves.push({ at: tsOf(l.blockNumber!), who: String(l.args.lp), label: label(String(l.args.lp)), what: 'uscita incassata', product: nameOf(queueOf.get(l.address.toLowerCase()) ?? l.address), amount: usd(l.args.assetsPaid as bigint), tx: l.transactionHash! });
  }
  moves.sort((a, b) => a.at - b.at);
  const external = moves.filter((m) => m.what === 'deposito' || m.what === 'prelievo' || m.what === 'uscita incassata');
  const deposited = external.filter((m) => m.what === 'deposito').reduce((s, m) => s + m.amount, 0);
  const withdrawn = external.filter((m) => m.what !== 'deposito').reduce((s, m) => s + m.amount, 0);
  const premiums = premiumLogs.filter((l) => l.eventName === 'PremiumReceived').map((l) => ({ at: tsOf(l.blockNumber!), book: Number(l.args.portfolioId), from: String(l.args.from), amount: usd(l.args.grossAmount as bigint), tx: l.transactionHash! }));
  const claimEvents = claimLogs.map((l) => ({ at: tsOf(l.blockNumber!), event: l.eventName, id: Number(l.args.claimId ?? -1) }));

  // The lending market: its state now, and the day's moves.
  const MARKET = dep.lendingMarket && !/^0x0+$/.test(dep.lendingMarket) ? (dep.lendingMarket as Address) : null;
  let lending: null | {
    supplied: number; borrowed: number; utilization: number; aprBorrow: number; collateralShares: string; collateralToken: string;
    lltvBps: number; liqLtvBps: number; positions: { who: string; label: string; debt: number; healthy: boolean }[];
    day: Record<string, { count: number; amount: number }>;
    /** The government bonds bought with idle deposits; absent on generations without the bond book. */
    bonds?: { value: number; open: number; overdue: boolean };
  } = null;
  const RESERVE = dep.bondReserve && !/^0x0+$/.test(dep.bondReserve) ? (dep.bondReserve as Address) : null;
  if (MARKET) {
    const [ts, tb, tc, ct, slope, base, lltv, liq] = await Promise.all([
      read<bigint>(MARKET, A.market, 'totalSupplyAssets'), read<bigint>(MARKET, A.market, 'totalBorrowAssets'), read<bigint>(MARKET, A.market, 'totalCollateral'),
      read<Address>(MARKET, A.market, 'collateralToken'), read<bigint>(MARKET, A.market, 'slopePerSecondWad'), read<bigint>(MARKET, A.market, 'baseRatePerSecondWad'),
      read<bigint>(MARKET, A.market, 'lltvBps'), read<bigint>(MARKET, A.market, 'liqLtvBps'),
    ]);
    const util = ts > 0n ? Number(tb) / Number(ts) : 0;
    const marketLogs = await logs([MARKET], A.market, fromBlock, toBlock);
    await stampAll(marketLogs.map((l) => l.blockNumber!));
    const day: Record<string, { count: number; amount: number }> = {};
    const borrowers = new Set<string>();
    for (const l of marketLogs) {
      const k = l.eventName;
      const amt = usd((l.args.assets ?? l.args.repaid ?? 0n) as bigint);
      (day[k] ??= { count: 0, amount: 0 }).count++;
      day[k]!.amount += amt;
      if (k === 'Borrow' || k === 'CollateralDeposited') borrowers.add(String(l.args.borrower).toLowerCase());
    }
    // Every borrower the day saw, and every wallet the swarm knows.
    for (const r of runs) for (const i of r.roster?.investors ?? []) borrowers.add(i.address.toLowerCase());
    const positions = [];
    for (const b of borrowers) {
      const debt = await read<bigint>(MARKET, A.market, 'borrowAssetsOf', [b as Address]).catch(() => 0n);
      if (debt === 0n) continue;
      const healthy = await read<boolean>(MARKET, A.market, 'isHealthy', [b as Address]).catch(() => true);
      positions.push({ who: b, label: label(b), debt: usd(debt), healthy });
    }
    const perSecond = Number(base + (slope * BigInt(Math.round(util * 1e6))) / 1_000_000n) / 1e18;
    lending = {
      supplied: usd(ts), borrowed: usd(tb), utilization: util, aprBorrow: perSecond * 365 * 86_400, collateralShares: tc.toString(), collateralToken: ct,
      lltvBps: Number(lltv), liqLtvBps: Number(liq), positions, day,
      ...(RESERVE && { bonds: {
        value: usd(await read<bigint>(MARKET, A.market, 'bondAssets')),
        open: (await read<readonly bigint[]>(RESERVE, A.reserve, 'openBonds')).length,
        overdue: (await read<bigint>(RESERVE, A.reserve, 'overdueBond')) !== 0n,
      } }),
    };
  }

  // --- the ledger: coverage, money in and out by actor, waits. Carried from day to day in
  // the JSON; the first report builds it from the birth of the generation.
  const prevLedgerFile = `${OUT}/${romeDate(new Date(startMs - 12 * 3_600_000))}.json`;
  type Ledger = {
    toBlock: string;
    coverage: Record<string, number>;
    investors: Record<string, { in: number; out: number }>;
    lenders: Record<string, { in: number; out: number }>;
    cedants: Record<string, { premium: number; claims: number }>;
    exitsOpen: Record<string, number>;
    exitWaits: number[];
    depositsOpen: Record<string, number>;
    depositWaits: number[];
    /** The generation the ledger belongs to (its ProtocolRoles): a new generation starts a new ledger. */
    generation?: string;
    /** Management fees the vaults have sent to the treasury. */
    vaultFeesPaid?: number;
    /** Claims fees the cedants have paid to the treasury. */
    claimsFeesPaid?: number;
  };
  // Yesterday's ledger is carried only within the same generation: money put into an
  // earlier generation is not in this one's vaults, and counting it would show a loss.
  const carried = existsSync(prevLedgerFile) ? (JSON.parse(readFileSync(prevLedgerFile, 'utf8')) as { ledger?: Ledger }).ledger : undefined;
  const generation = String(dep.protocolRoles).toLowerCase();
  const prevLedger = carried?.generation === generation ? carried : undefined;
  const ledger: Ledger = prevLedger ?? { toBlock: '0', coverage: {}, investors: {}, lenders: {}, cedants: {}, exitsOpen: {}, exitWaits: [], depositsOpen: {}, depositWaits: [] };
  ledger.generation = generation;
  ledger.vaultFeesPaid ??= 0;
  ledger.claimsFeesPaid ??= 0;
  const kindOf = new Map<string, string>();
  for (const v of vaults) kindOf.set(v.toLowerCase(), 'InsuranceVault');
  for (const s of strategies) kindOf.set(s.toLowerCase(), 'StrategyVault');
  for (const p of pools) { kindOf.set(p.pool.toLowerCase(), 'TranchePool'); kindOf.set(p.senior.toLowerCase(), 'TrancheVault'); kindOf.set(p.junior.toLowerCase(), 'TrancheVault'); }
  for (const q of queues) kindOf.set(q.q.toLowerCase(), 'RedemptionQueue');
  const named: [string, string][] = [['premiumDistributor', 'PremiumDistributor'], ['claimManager', 'ClaimManager'], ['portfolioRegistry', 'PortfolioRegistry'],
    ['complianceRegistry', 'ComplianceRegistry'], ['navOracle', 'NavOracle'], ['vaultFactory', 'VaultFactory'], ['strategyFactory', 'StrategyFactory'],
    ['trancheFactory', 'TrancheFactory'], ['poolListing', 'PoolListing'], ['vaultAllocator', 'VaultAllocator'], ['aiAssessor', 'AIAssessor'],
    ['claimReceipt', 'ClaimReceipt'], ['pastPremiumPool', 'PastPremiumPool'], ['lendingMarket', 'LendingMarket']];
  for (const [key, kind] of named) if (dep[key] && !/^0x0+$/.test(dep[key])) kindOf.set(String(dep[key]).toLowerCase(), kind);
  const scanFrom = prevLedger ? BigInt(prevLedger.toBlock) + 1n : recordBlock;
  const allLogs = await logs([...kindOf.keys()] as Address[], ALL_EVENTS, scanFrom, toBlock);
  await stampAll(allLogs.map((l) => l.blockNumber!));
  const coverageToday: Record<string, number> = {};
  const add = (o: Record<string, { in: number; out: number }>, a: string, k: 'in' | 'out', v: number) => { (o[a.toLowerCase()] ??= { in: 0, out: 0 })[k] += v; };
  for (const l of allLogs) {
    const kind = kindOf.get(l.address.toLowerCase()) ?? 'Other';
    const key = `${kind}.${l.eventName}`;
    ledger.coverage[key] = (ledger.coverage[key] ?? 0) + 1;
    if (l.blockNumber! >= fromBlock) coverageToday[key] = (coverageToday[key] ?? 0) + 1;
    const a = l.args as Record<string, unknown>;
    const t = tsOf(l.blockNumber!);
    const isHolding = kind === 'InsuranceVault' || kind === 'StrategyVault' || kind === 'TrancheVault';
    if (isHolding && l.eventName === 'Deposit' && !internal.has(String(a.owner).toLowerCase())) add(ledger.investors, String(a.owner), 'in', usd(a.assets as bigint));
    if (isHolding && l.eventName === 'Withdraw' && !internal.has(String(a.owner).toLowerCase())) add(ledger.investors, String(a.owner), 'out', usd(a.assets as bigint));
    if (kind === 'RedemptionQueue' && l.eventName === 'RedemptionClaimed' && !internal.has(String(a.lp).toLowerCase())) add(ledger.investors, String(a.lp), 'out', usd(a.assetsPaid as bigint));
    if (kind === 'RedemptionQueue' && l.eventName === 'RedemptionRequested') ledger.exitsOpen[`${l.address}|${a.epochId}|${String(a.lp).toLowerCase()}`] = t;
    if (kind === 'RedemptionQueue' && l.eventName === 'RedemptionClaimed') {
      const k = `${l.address}|${a.epochId}|${String(a.lp).toLowerCase()}`;
      if (ledger.exitsOpen[k]) { ledger.exitWaits.push(t - ledger.exitsOpen[k]!); delete ledger.exitsOpen[k]; }
    }
    if (kind === 'StrategyVault' && l.eventName === 'DepositRequested') ledger.depositsOpen[`${l.address}|${String(a.receiver).toLowerCase()}`] ??= t;
    if (kind === 'StrategyVault' && l.eventName === 'DepositRequested') add(ledger.investors, String(a.receiver), 'in', usd(a.assets as bigint));
    if (kind === 'StrategyVault' && l.eventName === 'DepositCancelled') add(ledger.investors, String(a.receiver), 'out', usd(a.assets as bigint));
    if (kind === 'StrategyVault' && (l.eventName === 'DepositSettled' || l.eventName === 'DepositCancelled')) {
      const k = `${l.address}|${String(a.receiver).toLowerCase()}`;
      if (ledger.depositsOpen[k]) { ledger.depositWaits.push(t - ledger.depositsOpen[k]!); delete ledger.depositsOpen[k]; }
      // a settled deposit also emits Deposit; it was already counted when requested
      if (l.eventName === 'DepositSettled') add(ledger.investors, String(a.receiver), 'in', -usd(a.assets as bigint));
    }
    // A loan is cash out of the platform to the investor, a repayment cash back in.
    if (kind === 'LendingMarket' && l.eventName === 'Borrow') add(ledger.investors, String(a.borrower), 'out', usd(a.assets as bigint));
    if (kind === 'LendingMarket' && l.eventName === 'Repay') add(ledger.investors, String(a.borrower), 'in', usd(a.assets as bigint));
    if (kind === 'LendingMarket' && l.eventName === 'Supply') add(ledger.lenders, String(a.lender), 'in', usd(a.assets as bigint));
    if (kind === 'LendingMarket' && l.eventName === 'Withdraw') add(ledger.lenders, String(a.lender), 'out', usd(a.assets as bigint));
    if (kind === 'PremiumDistributor' && l.eventName === 'PremiumReceived') (ledger.cedants[String(a.from).toLowerCase()] ??= { premium: 0, claims: 0 }).premium += usd(a.grossAmount as bigint);
    if (kind === 'InsuranceVault' && l.eventName === 'FeesCollected') ledger.vaultFeesPaid! += usd(a.amount as bigint);
    if (kind === 'ClaimManager' && l.eventName === 'ClaimsFeeCharged') ledger.claimsFeesPaid! += usd(a.fee as bigint);
    if (kind === 'ClaimManager' && l.eventName === 'ClaimPaid') (ledger.cedants[String(a.to).toLowerCase()] ??= { premium: 0, claims: 0 }).claims += usd(a.amount as bigint);
  }
  ledger.toBlock = toBlock.toString();

  // What each investor holds now, everywhere, and what it made.
  const holdersAll = [...vaults, ...strategies, ...pools.flatMap((p) => [p.senior, p.junior])];
  const investorList = Object.keys(ledger.investors);
  const values = await Promise.all(investorList.map(async (inv) => {
    const bals = await Promise.all(holdersAll.map((h) => read<bigint>(h, A.vault, 'balanceOf', [inv as Address]).catch(() => 0n)));
    let v = 0;
    for (let i = 0; i < holdersAll.length; i++) if (bals[i]! > 0n) v += usd(await read<bigint>(holdersAll[i]!, A.vault, 'convertToAssets', [bals[i]!]).catch(() => 0n));
    const pend = await Promise.all(strategies.map((s) => read<bigint>(s, A.strategy, 'pendingDeposit', [inv as Address]).catch(() => 0n)));
    v += pend.reduce((x, y) => x + usd(y), 0);
    // Shares waiting in an exit queue are still the investor's.
    for (const k of Object.keys(ledger.exitsOpen)) {
      const [q, epoch, lp] = k.split('|');
      if (lp !== inv) continue;
      const of = queueOf.get(q!.toLowerCase());
      const sh = await read<bigint>(q as Address, A.queue, 'sharesRequested', [BigInt(epoch!), inv as Address]).catch(() => 0n);
      if (of && sh > 0n) v += usd(await read<bigint>(of, A.vault, 'convertToAssets', [sh]).catch(() => 0n));
    }
    // Collateral posted in the lending market, less what is owed on it.
    if (MARKET) {
      const [coll, debt] = await Promise.all([read<bigint>(MARKET, A.market, 'collateralOf', [inv as Address]).catch(() => 0n), read<bigint>(MARKET, A.market, 'borrowAssetsOf', [inv as Address]).catch(() => 0n)]);
      if (coll > 0n && lending) v += usd(await read<bigint>(lending.collateralToken as Address, A.vault, 'convertToAssets', [coll]).catch(() => 0n));
      v -= usd(debt);
    }
    return v;
  }));
  const investorPnl = investorList.map((a, i) => ({ who: a, label: label(a), in: ledger.investors[a]!.in, out: ledger.investors[a]!.out, now: values[i]!, pnl: values[i]! + ledger.investors[a]!.out - ledger.investors[a]!.in }))
    .filter((x) => x.in > 0);

  // The platform's revenue and the syndicates'.
  const [protoAccrued, protoPaid, uwAccrued, uwPaid] = await Promise.all([
    read<bigint>(dep.premiumDistributor, A.distributor, 'accruedProtocolFees'), read<bigint>(dep.premiumDistributor, A.distributor, 'totalProtocolFeesPaid'),
    read<bigint>(dep.premiumDistributor, A.distributor, 'accruedUnderwritingFees'), read<bigint>(dep.premiumDistributor, A.distributor, 'totalUnderwritingFeesPaid'),
  ]);
  const vaultFees = await Promise.all(vaults.map((v) => read<bigint>(v, A.vault, 'accumulatedFees').catch(() => 0n)));
  const bySyndicate: Record<string, number> = {};
  const acct = await Promise.all(books.map((b) => read<readonly bigint[]>(dep.premiumDistributor, A.distributor, 'premiumAccounting', [BigInt(b.pid)]).catch(() => [0n, 0n, 0n, 0n] as readonly bigint[])));
  const managers = new Map<string, string>();
  for (const v of vaults) managers.set(v.toLowerCase(), await read<Address>(v, A.vault, 'vaultManager').catch(() => ZERO as Address));
  books.forEach((b, i) => { const m = managers.get(b.vault.toLowerCase()) ?? ZERO; if (m !== ZERO) bySyndicate[m.toLowerCase()] = (bySyndicate[m.toLowerCase()] ?? 0) + usd(acct[i]![3]!); });
  let lendingFees = 0;
  if (MARKET) {
    const fr = await read<Address>(MARKET, A.market, 'feeRecipient').catch(() => ZERO as Address);
    if (fr !== ZERO) {
      const [sh, ts2, tsh] = await Promise.all([read<bigint>(MARKET, A.market, 'supplyShares', [fr]), read<bigint>(MARKET, A.market, 'totalSupplyAssets'), read<bigint>(MARKET, A.market, 'totalSupplyShares')]);
      const own = ledger.lenders[fr.toLowerCase()];
      lendingFees = tsh > 0n ? usd((sh * ts2) / tsh) - ((own?.in ?? 0) - (own?.out ?? 0)) : 0;
    }
  }
  const strategyFees = await Promise.all(strategies.map(async (s) => {
    const fr = await read<Address>(s, A.strategy, 'feeRecipient').catch(() => ZERO as Address);
    const sh = fr === ZERO ? 0n : await read<bigint>(s, A.vault, 'balanceOf', [fr]).catch(() => 0n);
    return { strategy: nameOf(s), recipient: fr, value: sh > 0n ? usd(await read<bigint>(s, A.vault, 'convertToAssets', [sh])) : 0 };
  }));
  const economics = {
    platform: { premiumFees: usd(protoAccrued + protoPaid), lendingFees, vaultManagementFees: (ledger.vaultFeesPaid ?? 0) + vaultFees.reduce((x, y) => x + usd(y), 0), claimsFees: ledger.claimsFeesPaid ?? 0 },
    syndicates: { underwritingFees: usd(uwAccrued + uwPaid), bySyndicate, strategyFees },
  };

  // Yesterday, for the changes.
  const prevDay = romeDate(new Date(startMs - 12 * 3_600_000));
  const prevFile = `${OUT}/${prevDay}.json`;
  const prev = existsSync(prevFile) ? JSON.parse(readFileSync(prevFile, 'utf8')) as { platform: number; vaults: { address: string; price: number; assets: number }[]; strategies: { address: string; price: number; assets: number }[] } : null;
  const prevPrice = (list: { address: string; price: number }[] | undefined, a: string) => list?.find((x) => x.address.toLowerCase() === a.toLowerCase())?.price;

  // Gas: the roster pays the swarm's; when it runs dry, the crowd stops.
  const gasWallets = [...new Set([...(MAP?.accounts ?? []).map((a) => a.address), ...runs.flatMap((r) => [...(r.roster?.investors ?? []).map((l) => l.address), ...(r.roster?.attackers ?? [])])].map((a) => a.toLowerCase()))] as Address[];
  const gasBal = await Promise.all(gasWallets.map((a) => pub.getBalance({ address: a })));
  const rosterSet = new Set((MAP?.accounts ?? []).map((a) => a.address.toLowerCase()));
  const gas = {
    roster: gasBal.filter((_, i) => rosterSet.has(gasWallets[i]!)).reduce((s, b) => s + Number(b) / 1e18, 0),
    swarm: gasBal.filter((_, i) => !rosterSet.has(gasWallets[i]!)).reduce((s, b) => s + Number(b) / 1e18, 0),
    richest: Math.max(0, ...gasBal.filter((_, i) => rosterSet.has(gasWallets[i]!)).map((b) => Number(b) / 1e18)),
  };
  const platform = vaultRows.reduce((s, v) => s + v.assets, 0) + strategyRows.reduce((s, x) => s + x.idle, 0);
  // The day's end, so a day written later sees the covers live at its midnight.
  const now = endMs;
  // Capital at work and the premium it earns over a year, by vault: each live book's
  // premium, for the share of its cover the vault holds, at its pace per day.
  const atWork = vaultRows.map((v) => {
    const live = books.filter((b) => b.vault.toLowerCase() === v.address.toLowerCase() && b.status === 3 && b.end * 1000 > now);
    const line = live.reduce((s, b) => s + b.line, 0);
    const annual = live.reduce((s, b) => s + (b.coverage > 0 ? (b.premium * (b.line / b.coverage) * 365 * 86_400) / Math.max(86_400, b.end - b.start) : 0), 0);
    return { address: v.address.toLowerCase(), assets: v.assets, live: live.length, line, annual };
  });
  const workOf = (address: string) => atWork.find((x) => x.address === address.toLowerCase())!;
  const totCap = atWork.reduce((s, x) => s + x.assets, 0);
  const totLine = atWork.reduce((s, x) => s + Math.min(x.line, x.assets), 0);
  const totAnnual = atWork.reduce((s, x) => s + x.annual, 0);

  // --- the swarm ---
  const agent = { runs: runs.length, ok: 0, refused: 0, byAction: {} as Record<string, { ok: number; refused: number }>, attacks: 0, held: 0, findings: [] as Run['findings'], reasons: {} as Record<string, number> };
  for (const r of runs) {
    for (const [k, c] of Object.entries(r.counts)) {
      const t = (agent.byAction[k] ??= { ok: 0, refused: 0 });
      t.ok += c.ok; t.refused += c.refused; agent.ok += c.ok; agent.refused += c.refused;
    }
    agent.attacks += r.attacks.length;
    agent.held += r.attacks.filter((a) => a.verdict === 'HELD').length;
    agent.findings.push(...r.findings);
    for (const e of r.log.filter((x) => !x.ok)) {
      const why = (e.detail.split(': ').slice(1).join(': ') || e.detail).replace(/0x[0-9a-fA-F]{6,}/g, '0x…').replace(/\d[\d,.]*/g, 'N').slice(0, 90);
      const key = `${e.action}: ${why}`;
      agent.reasons[key] = (agent.reasons[key] ?? 0) + 1;
    }
  }

  // --- write ---
  const md: string[] = [];
  md.push(`# Report giornaliero della simulazione: ${dayIt}`, '');
  md.push(`Generazione di simulazione su Base Sepolia (ProtocolRoles ${dep.protocolRoles}), in dollari di prova. Giornata di Roma, blocchi ${fromBlock}-${toBlock}${endMs < startMs + 86_400_000 ? `, parziale fino alle ${hhmm(endMs)}` : ''}. Scritto il ${new Date().toLocaleString('it-IT', { timeZone: TZ })}.`, '');
  md.push('## Sintesi', '');
  const lentAll = vaultRows.reduce((sum, v) => sum + v.lent, 0);
  if (lentAll > 0) md.push(`- **Cassa libera prestata nel mercato:** ${money(lentAll)} da ${vaultRows.filter((v) => v.lent > 0).length} vault, a interesse dai prestiti.`);
  if (multiplyRow) md.push(`- **Multiply 2x:** valore ${money(multiplyRow.assets)}, leva ${multiplyRow.leverage.toFixed(2)}x, rapporto prestito/garanzia ${multiplyRow.ltvPct.toFixed(1)}%, prezzo quota ${multiplyRow.price.toFixed(6)}.`);
  md.push(`- **Capitale al lavoro:** ${money(totLine)} su ${money(totCap)} nei vault (${totCap > 0 ? Math.round((totLine / totCap) * 100) : 0}%); senza copertura ${money(totCap - totLine)}. **Rendimento annuo da premi:** ${totCap > 0 ? pct(totAnnual / totCap) : '-'} sul capitale, ${totLine > 0 ? pct(totAnnual / totLine) : '-'} sulla parte coperta (lordo: prima delle commissioni e dei sinistri; la cassa ferma non rende).`);
  md.push(`- **Denaro in piattaforma:** ${money(platform)} (obiettivo ${money(TARGET)}: ${platform >= TARGET ? 'raggiunto' : `al ${Math.floor((platform / TARGET) * 100)}%`})${prev ? `, ${pct(platform / prev.platform - 1)} rispetto a ieri` : ''}.`);
  md.push(`- **Depositi del giorno:** ${external.filter((m) => m.what === 'deposito').length} per ${money(deposited)}; **uscite:** ${external.filter((m) => m.what !== 'deposito').length} per ${money(withdrawn)}; richieste di uscita in coda: ${moves.filter((m) => m.what.startsWith('richiesta')).length}.`);
  md.push(`- **Investitori diversi che hanno mosso denaro:** ${new Set(external.map((m) => m.who.toLowerCase())).size}.`);
  md.push(`- **Premi versati:** ${premiums.length} per ${money(premiums.reduce((s, p) => s + p.amount, 0))}. Coperture in corso: ${books.filter((b) => b.status === 3 && b.end * 1000 > now).length}; premio ancora dovuto su coperture in corso: ${money(books.filter((b) => b.status === 3 && b.end * 1000 > now).reduce((s, b) => s + b.owed, 0))}.`);
  md.push(`- **Sinistri:** ${claimEvents.filter((e) => e.event === 'ClaimSubmitted').length} nuovi, ${claimEvents.filter((e) => e.event === 'ClaimApproved').length} approvati, ${claimEvents.filter((e) => e.event === 'ClaimPaid').length} pagati, ${claimEvents.filter((e) => e.event === 'ClaimRejected' || e.event === 'ClaimDisputeResolved').length} respinti o decisi dopo contestazione.`);
  md.push(`- **Agenti:** ${runs.length} passaggi dello sciame su 24, ${agent.ok} azioni riuscite e ${agent.refused} rifiutate, ${agent.attacks} attacchi (${agent.held} respinti), ${agent.findings.length} problemi trovati.`);
  md.push(`- **Gas (ETH di prova):** ${gas.roster.toFixed(4)} sui portafogli dei ruoli, ${gas.swarm.toFixed(4)} sui portafogli dello sciame${MAP && gas.richest < 0.004 ? '. **Attenzione: il gas sta finendo, servono ETH di Base Sepolia sui portafogli dei ruoli**' : ''}.`, '');

  // --- economics ---
  const prevEco = existsSync(prevLedgerFile) ? (JSON.parse(readFileSync(prevLedgerFile, 'utf8')) as { economics?: typeof economics }).economics : undefined;
  const dayOf = (now: number, before: number | undefined) => (before === undefined ? '' : ` (oggi ${now - before >= 0 ? '+' : ''}${money(now - before)})`);
  const P = economics.platform;
  md.push('## Economia', '');
  md.push('**Piattaforma (NextBlock)**, cumulato dalla nascita della generazione:', '');
  md.push(`- Commissione di protocollo sui premi: ${money(P.premiumFees)}${dayOf(P.premiumFees, prevEco?.platform.premiumFees)}`);
  md.push(`- Quota di protocollo sugli interessi dei prestiti: ${money(P.lendingFees)}${dayOf(P.lendingFees, prevEco?.platform.lendingFees)}`);
  md.push(`- Commissioni di gestione e di performance dei vault: ${money(P.vaultManagementFees)}${dayOf(P.vaultManagementFees, prevEco?.platform.vaultManagementFees)}`);
  md.push(`- Commissione sui sinistri pagati, a carico delle compagnie: ${money(P.claimsFees ?? 0)}${dayOf(P.claimsFees ?? 0, prevEco?.platform.claimsFees ?? 0)}`);
  md.push(`- **Totale: ${money(P.premiumFees + P.lendingFees + P.vaultManagementFees + (P.claimsFees ?? 0))}**`, '');
  md.push(`**Sindacati**: commissione di sottoscrizione sui premi ${money(economics.syndicates.underwritingFees)}${dayOf(economics.syndicates.underwritingFees, prevEco?.syndicates.underwritingFees)}.`);
  for (const [s, v] of Object.entries(economics.syndicates.bySyndicate)) md.push(`- ${label(s)}: ${money(v)}`);
  for (const f of economics.syndicates.strategyFees) md.push(`- Commissioni della strategia ${f.strategy} (a ${label(f.recipient)}): ${money(f.value)}`);
  md.push('');
  const pos = investorPnl.filter((x) => x.pnl > 0).length;
  const totIn = investorPnl.reduce((s, x) => s + x.in, 0);
  const totPnl = investorPnl.reduce((s, x) => s + x.pnl, 0);
  md.push(`**Investitori**: ${investorPnl.length} hanno versato ${money(totIn)}; risultato complessivo ${totPnl >= 0 ? '+' : ''}${money(totPnl)} (${pct(totIn ? totPnl / totIn : 0)}); ${pos} in guadagno, ${investorPnl.length - pos} in perdita o in pari.`, '');
  md.push('| Investitore | Versato | Ritirato | Valore oggi | Risultato | % |', '|---|---:|---:|---:|---:|---:|');
  for (const x of [...investorPnl].sort((a, b) => b.in - a.in).slice(0, 25)) md.push(`| ${x.label} | ${money(x.in)} | ${money(x.out)} | ${money(x.now)} | ${x.pnl >= 0 ? '+' : ''}${money(x.pnl)} | ${pct(x.in ? x.pnl / x.in : 0)} |`);
  md.push('', '**Compagnie**: premi pagati contro sinistri incassati.', '', '| Compagnia | Premi pagati | Sinistri incassati | Saldo per la compagnia |', '|---|---:|---:|---:|');
  for (const [c, v] of Object.entries(ledger.cedants)) md.push(`| ${label(c)} | ${money(v.premium)} | ${money(v.claims)} | ${v.claims - v.premium >= 0 ? '+' : ''}${money(v.claims - v.premium)} |`);
  md.push('');

  md.push('## Strategie', '');
  md.push('| Strategia | Valore | Prezzo quota | Giorno | Dalla nascita | Annualizzato | Cassa libera | Depositi | Entrate oggi | Uscite oggi |', '|---|---:|---:|---:|---:|---:|---:|---|---:|---:|');
  for (const s of strategyRows) {
    const p0 = prevPrice(prev?.strategies, s.address);
    const b = born.get(s.address.toLowerCase());
    const since = s.price - 1;
    const days = b ? (now - b) / 86_400_000 : 0;
    const annual = days >= 1 ? Math.pow(s.price, 365 / days) - 1 : NaN;
    const ins = moves.filter((m) => m.product === s.name && m.what === 'deposito').reduce((x, m) => x + m.amount, 0);
    const outs = moves.filter((m) => m.product === s.name && (m.what === 'prelievo' || m.what === 'uscita incassata')).reduce((x, m) => x + m.amount, 0);
    md.push(`| ${s.name} | ${money(s.assets)} | ${s.price.toFixed(6)} | ${p0 ? pct(s.price / p0 - 1, 3) : 'n.d.'} | ${pct(since, 3)} | ${Number.isFinite(annual) ? pct(annual) : 'meno di un giorno'} | ${s.assets ? Math.round((s.idle / s.assets) * 100) : 0}% | ${s.exitsHeld ? 'aperti, in attesa della decisione su un sinistro; uscite sospese' : s.status === 2 ? 'aperti' : `stato ${s.status}`} | ${money(ins)} | ${money(outs)} |`);
  }
  md.push('');
  for (const s of strategyRows) {
    md.push(`**${s.name}**, composizione: ${s.held.map((h) => `${nameOf(h.vault)} ${s.assets ? Math.round((h.value / s.assets) * 100) : 0}%`).join(', ') || 'solo cassa'}; cassa ${s.assets ? Math.round((s.idle / s.assets) * 100) : 0}%.`, '');
  }

  md.push('## Scala delle scadenze (3, 5, 10, 15 giorni)', '');
  md.push('| Durata | Vault aperti finora | Vault in corso | Copertura | Dal | Al | Linea allocata | Premio | Premio ancora dovuto | Capitale | Stato |', '|---|---:|---|---:|---|---|---:|---:|---:|---:|---|');
  for (const l of ladder) {
    const b = l.book;
    const when = (t: number) => new Date(t * 1000).toLocaleString('it-IT', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    md.push(`| ${l.term} giorni | ${l.vaults} | ${l.current?.name ?? 'nessuno'} | ${b ? money(b.coverage) : '-'} | ${b ? when(b.start) : '-'} | ${b ? when(b.end) : '-'} | ${b ? money(b.line) : '-'} | ${b ? money(b.premium) : '-'} | ${b ? money(b.owed) : '-'} | ${l.current ? money(l.current.assets) : '-'} | ${b ? BOOK_IT[b.status] : '-'} |`);
  }
  md.push('', 'Ogni vault della scala copre un solo contratto. Alla scadenza il passaggio orario dello sciame apre il vault successivo della stessa durata, gli investitori del precedente si spostano; l\'ultimo contratto di ogni durata finisce a mezzanotte del 31 dicembre.', '');

  md.push('## Vault', '');
  md.push('| Vault | Capitale | Prezzo quota | Giorno | Coperture in corso | Linea allocata | Utilizzo | Premio annuo | Rendimento annuo lordo |', '|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const v of [...vaultRows].sort((a, b) => b.assets - a.assets)) {
    const p0 = prevPrice(prev?.vaults, v.address);
    const w = workOf(v.address);
    md.push(`| ${v.name} | ${money(v.assets)} | ${v.price.toFixed(6)} | ${p0 ? pct(v.price / p0 - 1, 3) : 'n.d.'} | ${w.live} | ${money(w.line)} | ${v.assets > 0 ? Math.round((w.line / v.assets) * 100) : 0}% | ${money(w.annual)} | ${v.assets > 0 ? pct(w.annual / v.assets) : '-'} |`);
  }
  md.push('');

  md.push('## Chi ha depositato o prelevato, cosa e quando', '');
  const shown = external.slice(0, 400);
  md.push('| Ora | Chi | Operazione | Prodotto | Importo |', '|---|---|---|---|---:|');
  for (const m of shown) md.push(`| ${hhmm(m.at)} | ${m.label} | ${m.what} | ${m.product} | ${money(m.amount)} |`);
  if (external.length > shown.length) md.push('', `Mostrate le prime ${shown.length} di ${external.length}: l'elenco completo, anche dei movimenti interni delle strategie, è nel CSV del giorno.`);
  if (external.length === 0) md.push('| - | - | nessun movimento | - | - |');
  md.push('');

  if (lending) {
    const L = lending;
    const d = (k: string) => L.day[k] ?? { count: 0, amount: 0 };
    md.push('## Mercato di prestito', '');
    md.push(`Garanzia: quote di ${nameOf(L.collateralToken)}. Prestito fino al ${L.lltvBps / 100}% del valore della garanzia, liquidazione oltre il ${L.liqLtvBps / 100}%.`, '');
    md.push('| Depositato | Prestato | Utilizzo | Tasso annuo sui prestiti | Posizioni aperte | Posizioni a rischio |', '|---:|---:|---:|---:|---:|---:|');
    md.push(`| ${money(L.supplied)} | ${money(L.borrowed)} | ${pct(L.utilization).replace('+', '')} | ${pct(L.aprBorrow).replace('+', '')} | ${L.positions.length} | ${L.positions.filter((p) => !p.healthy).length} |`, '');
    if (L.bonds) md.push(`Titoli di Stato: ${money(L.bonds.value)} in ${L.bonds.open} acquisti aperti${L.bonds.overdue ? ', **uno scaduto e non ancora incassato**' : ''}. Banca e acquisti sono simulati.`, '');
    md.push('| Movimenti del giorno | Numero | Importo |', '|---|---:|---:|');
    for (const [k, t] of [['Supply', 'Depositi dei prestatori'], ['Withdraw', 'Ritiri dei prestatori'], ['CollateralDeposited', 'Garanzie depositate (quote)'], ['Borrow', 'Prestiti'], ['Repay', 'Rimborsi'], ['CollateralWithdrawn', 'Garanzie ritirate (quote)'], ['Liquidate', 'Liquidazioni'], ['BadDebtRealized', 'Crediti inesigibili']] as const) {
      const v = d(k);
      md.push(`| ${t} | ${v.count} | ${k.startsWith('Collateral') ? '-' : money(v.amount)} |`);
    }
    if (L.positions.length) {
      md.push('', '| Debitore | Debito | Stato |', '|---|---:|---|');
      for (const p of L.positions.sort((x, y) => y.debt - x.debt).slice(0, 30)) md.push(`| ${p.label} | ${money(p.debt)} | ${p.healthy ? 'sana' : 'da liquidare'} |`);
    }
    md.push('');
  }

  md.push('## Premi versati', '');
  if (premiums.length === 0) md.push('Nessun premio versato oggi.');
  else {
    md.push('| Ora | Contratto | Compagnia | Importo |', '|---|---|---|---:|');
    for (const p of premiums) md.push(`| ${hhmm(p.at)} | #${p.book} ${books[p.book]?.name ?? ''} | ${label(p.from)} | ${money(p.amount)} |`);
  }
  md.push('');

  md.push('## Sinistri', '');
  if (claims.length === 0) md.push('Nessun sinistro.');
  else {
    md.push('| # | Contratto | Vault | Richiesto | Approvato | Stato | Fine periodo di contestazione |', '|---:|---|---|---:|---:|---|---|');
    for (const c of claims) md.push(`| ${c.id} | #${c.book} | ${nameOf(c.vault)} | ${money(c.requested)} | ${money(c.approved)} | ${STATUS_IT[c.status] ?? c.status}${c.frozen ? ' (congelato)' : ''} | ${new Date(c.deadline * 1000).toLocaleString('it-IT', { timeZone: TZ })} |`);
  }
  md.push('');

  // --- coverage of the functions ---
  md.push('## Copertura delle funzioni', '');
  md.push('Ogni funzione che cambia lo stato lascia un evento: qui quanti ne ha visti la catena, oggi e dalla nascita della generazione, da chiunque (agenti, persone sul sito). Gli eventi mai visti sono funzioni mai usate.', '');
  const never: string[] = [];
  md.push('| Contratto | Evento | Oggi | Totale |', '|---|---|---:|---:|');
  for (const [kind, events] of Object.entries(EVENTS_OF)) {
    for (const e of events) {
      const k = `${kind}.${e}`;
      const total = ledger.coverage[k] ?? 0;
      if (total === 0) { never.push(k); continue; }
      md.push(`| ${kind} | ${e} | ${coverageToday[k] ?? 0} | ${total} |`);
    }
  }
  const coveredKinds = Object.values(EVENTS_OF).reduce((s, e) => s + e.length, 0);
  md.push('', `Eventi visti almeno una volta: ${coveredKinds - never.length} su ${coveredKinds}.`, '');
  if (never.length) md.push(`**Mai visti** (${never.length}): ${never.join(', ')}.`, '');

  // --- how easy it was ---
  const med = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };
  const hours = (ms: number | null) => (ms === null ? 'n.d.' : `${(ms / 3_600_000).toLocaleString('it-IT', { maximumFractionDigits: 1 })} ore`);
  md.push('## Facilità d\'uso', '');
  md.push(`- Uscite in coda: ${ledger.exitWaits.length} incassate, attesa mediana ${hours(med(ledger.exitWaits))}, la più lunga ${hours(ledger.exitWaits.length ? Math.max(...ledger.exitWaits) : null)}; ${Object.keys(ledger.exitsOpen).length} ancora in attesa.`);
  md.push(`- Depositi in attesa di un sinistro (strategie): ${ledger.depositWaits.length} chiusi, attesa mediana ${hours(med(ledger.depositWaits))}; ${Object.keys(ledger.depositsOpen).length} ancora in attesa.`);
  if (runs.length) {
    const rows = Object.entries(agent.byAction).filter(([, c]) => c.ok + c.refused >= 3).sort((a, b) => b[1].refused / (b[1].ok + b[1].refused) - a[1].refused / (a[1].ok + a[1].refused)).slice(0, 12);
    md.push('', 'Operazioni con più rifiuti oggi (il motivo è nell\'attività degli agenti):', '', '| Operazione | Riuscite | Rifiutate | Rifiuti |', '|---|---:|---:|---:|');
    for (const [k, c] of rows) md.push(`| ${k} | ${c.ok} | ${c.refused} | ${pct(c.refused / (c.ok + c.refused), 0).replace('+', '')} |`);
  }
  md.push('');

  md.push('## Attività degli agenti', '');
  if (runs.length === 0) md.push('Nessun rapporto dei passaggi orari disponibile per questa giornata.');
  else {
    md.push('| Ora | Mercato | Azioni | Riuscite | Rifiutate | Attacchi | Respinti | Problemi |', '|---|---|---:|---:|---:|---:|---:|---:|');
    for (const r of runs) {
      const ok = Object.values(r.counts).reduce((s, c) => s + c.ok, 0);
      const no = Object.values(r.counts).reduce((s, c) => s + c.refused, 0);
      md.push(`| ${hhmm(Date.parse(r.startedAt ?? r.log[0]?.at ?? ''))} | ${REGIME_IT[r.regime] ?? r.regime} | ${r.actions} | ${ok} | ${no} | ${r.attacks.length} | ${r.attacks.filter((a) => a.verdict === 'HELD').length} | ${r.findings.length} |`);
    }
    md.push('', '**Per tipo di azione**', '', '| Azione | Riuscite | Rifiutate |', '|---|---:|---:|');
    for (const [k, c] of Object.entries(agent.byAction).sort((a, b) => b[1].ok + b[1].refused - a[1].ok - a[1].refused)) md.push(`| ${k} | ${c.ok} | ${c.refused} |`);
    const reasons = Object.entries(agent.reasons).sort((a, b) => b[1] - a[1]).slice(0, 12);
    if (reasons.length) {
      md.push('', '**Motivi di rifiuto più frequenti**', '');
      for (const [k, n] of reasons) md.push(`- ${n} volte: ${k}`);
    }
    md.push('', '**Problemi trovati**', '');
    if (agent.findings.length === 0) md.push('Nessuno.');
    for (const f of agent.findings) md.push(`- ${f.severity} ${f.title}: ${f.detail}`);
  }
  md.push('');

  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/${DAY}.md`, md.join('\n'));
  writeFileSync(`${OUT}/${DAY}-movimenti.csv`, ['ora_roma;chi;indirizzo;operazione;prodotto;importo;tx', ...moves.map((m) => [new Date(m.at).toLocaleString('it-IT', { timeZone: TZ }), who.get(m.who.toLowerCase()) ?? '', m.who, m.what, m.product, m.amount.toFixed(2), m.tx].join(';'))].join('\n'));
  writeFileSync(`${OUT}/${DAY}.json`, JSON.stringify({ day: DAY, fromBlock: fromBlock.toString(), toBlock: toBlock.toString(), platform, target: TARGET, gas, lending, economics, ledger, coverageToday, investorPnl, vaults: vaultRows, strategies: strategyRows, ladder, books, claims, premiums, moves, agent }, null, 1));
  console.log(`report ${OUT}/${DAY}.md: platform ${money(platform)}, ${external.length} moves, ${premiums.length} premiums, ${runs.length} swarm runs`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

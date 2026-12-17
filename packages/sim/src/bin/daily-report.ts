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
// Run at 00:05 in Rome, the day reported is the one that just ended.
const DAY = arg('day', romeDate(new Date(Date.now() - 60 * 60_000)));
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
};
// Events over a whole day: the Base endpoint answers 200 blocks at a time, publicnode 10,000.
const logsRpc = process.env.LOGS_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com';
const logClients = [logsRpc, rpc].map((url) => createPublicClient({ chain: baseSepolia, transport: http(url, { retryCount: 4, retryDelay: 800 }) }));
const read = async <T>(address: Address, a: Abi, functionName: string, args: readonly unknown[] = []): Promise<T> =>
  (await pub.readContract({ address, abi: a, functionName, args } as never)) as T;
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
  const [fromBlock, toBlock] = await Promise.all([blockAt(Math.floor(startMs / 1000), head), blockAt(Math.floor(endMs / 1000), head)]);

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
    names.set(v.toLowerCase(), name || short(v));
    return { address: v, name: name || short(v), assets: usd(assets), supply: supply.toString(), price: usd(pps) };
  }));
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
  const stamp = new Map<bigint, number>();
  const stampAll = async (bns: bigint[]) => {
    const todo = [...new Set(bns)].filter((b) => !stamp.has(b));
    for (let i = 0; i < todo.length; i += 50) {
      const got = await Promise.all(todo.slice(i, i + 50).map((b) => pub.getBlock({ blockNumber: b })));
      got.forEach((b) => stamp.set(b.number, Number(b.timestamp) * 1000));
    }
  };
  const tsOf = (bn: bigint) => stamp.get(bn) ?? 0;
  await stampAll(created.map((l) => l.blockNumber!));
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
  const now = Date.now();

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
  md.push(`Generazione di simulazione su Base Sepolia (ProtocolRoles ${dep.protocolRoles}), in dollari di prova. Giornata di Roma, blocchi ${fromBlock}-${toBlock}${endMs < startMs + 86_400_000 ? `, parziale fino alle ${hhmm(endMs)}` : ''}. Scritto il ${new Date(now).toLocaleString('it-IT', { timeZone: TZ })}.`, '');
  md.push('## Sintesi', '');
  md.push(`- **Denaro in piattaforma:** ${money(platform)} (obiettivo ${money(TARGET)}: ${platform >= TARGET ? 'raggiunto' : `al ${Math.floor((platform / TARGET) * 100)}%`})${prev ? `, ${pct(platform / prev.platform - 1)} rispetto a ieri` : ''}.`);
  md.push(`- **Depositi del giorno:** ${external.filter((m) => m.what === 'deposito').length} per ${money(deposited)}; **uscite:** ${external.filter((m) => m.what !== 'deposito').length} per ${money(withdrawn)}; richieste di uscita in coda: ${moves.filter((m) => m.what.startsWith('richiesta')).length}.`);
  md.push(`- **Investitori diversi che hanno mosso denaro:** ${new Set(external.map((m) => m.who.toLowerCase())).size}.`);
  md.push(`- **Premi versati:** ${premiums.length} per ${money(premiums.reduce((s, p) => s + p.amount, 0))}. Coperture in corso: ${books.filter((b) => b.status === 3 && b.end * 1000 > now).length}; premio ancora dovuto su coperture in corso: ${money(books.filter((b) => b.status === 3 && b.end * 1000 > now).reduce((s, b) => s + b.owed, 0))}.`);
  md.push(`- **Sinistri:** ${claimEvents.filter((e) => e.event === 'ClaimSubmitted').length} nuovi, ${claimEvents.filter((e) => e.event === 'ClaimApproved').length} approvati, ${claimEvents.filter((e) => e.event === 'ClaimPaid').length} pagati, ${claimEvents.filter((e) => e.event === 'ClaimRejected' || e.event === 'ClaimDisputeResolved').length} respinti o decisi dopo contestazione.`);
  md.push(`- **Agenti:** ${runs.length} passaggi dello sciame su 24, ${agent.ok} azioni riuscite e ${agent.refused} rifiutate, ${agent.attacks} attacchi (${agent.held} respinti), ${agent.findings.length} problemi trovati.`);
  md.push(`- **Gas (ETH di prova):** ${gas.roster.toFixed(4)} sui portafogli dei ruoli, ${gas.swarm.toFixed(4)} sui portafogli dello sciame${MAP && gas.richest < 0.004 ? '. **Attenzione: il gas sta finendo, servono ETH di Base Sepolia sui portafogli dei ruoli**' : ''}.`, '');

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
    md.push(`| ${s.name} | ${money(s.assets)} | ${s.price.toFixed(6)} | ${p0 ? pct(s.price / p0 - 1, 3) : 'n.d.'} | ${pct(since, 3)} | ${Number.isFinite(annual) ? pct(annual) : 'meno di un giorno'} | ${s.assets ? Math.round((s.idle / s.assets) * 100) : 0}% | ${s.exitsHeld ? 'sospesi: sinistro in decisione su un vault detenuto' : s.status === 2 ? 'aperti' : `stato ${s.status}`} | ${money(ins)} | ${money(outs)} |`);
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
  md.push('| Vault | Capitale | Prezzo quota | Giorno | Coperture in corso | Linea allocata |', '|---|---:|---:|---:|---:|---:|');
  for (const v of [...vaultRows].sort((a, b) => b.assets - a.assets)) {
    const p0 = prevPrice(prev?.vaults, v.address);
    const mine = books.filter((b) => b.vault.toLowerCase() === v.address.toLowerCase() && b.status === 3 && b.end * 1000 > now);
    md.push(`| ${v.name} | ${money(v.assets)} | ${v.price.toFixed(6)} | ${p0 ? pct(v.price / p0 - 1, 3) : 'n.d.'} | ${mine.length} | ${money(mine.reduce((s, b) => s + b.line, 0))} |`);
  }
  md.push('');

  md.push('## Chi ha depositato o prelevato, cosa e quando', '');
  const shown = external.slice(0, 400);
  md.push('| Ora | Chi | Operazione | Prodotto | Importo |', '|---|---|---|---|---:|');
  for (const m of shown) md.push(`| ${hhmm(m.at)} | ${m.label} | ${m.what} | ${m.product} | ${money(m.amount)} |`);
  if (external.length > shown.length) md.push('', `Mostrate le prime ${shown.length} di ${external.length}: l'elenco completo, anche dei movimenti interni delle strategie, è nel CSV del giorno.`);
  if (external.length === 0) md.push('| - | - | nessun movimento | - | - |');
  md.push('');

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
  writeFileSync(`${OUT}/${DAY}.json`, JSON.stringify({ day: DAY, fromBlock: fromBlock.toString(), toBlock: toBlock.toString(), platform, target: TARGET, gas, vaults: vaultRows, strategies: strategyRows, ladder, books, claims, premiums, moves, agent }, null, 1));
  console.log(`report ${OUT}/${DAY}.md: platform ${money(platform)}, ${external.length} moves, ${premiums.length} premiums, ${runs.length} swarm runs`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

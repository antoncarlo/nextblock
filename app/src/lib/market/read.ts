/**
 * Reading the Market from the chain: every vault, strategy and leveraged position, or only the
 * ones asked for. The server uses it for the copy every visitor sees; a page uses it only for
 * the vault a transaction has just touched.
 *
 * Reads go in few large calls. Each call also asks for its own block: a call that did not
 * arrive is then told apart from a contract that refused to answer. The first throws, so a
 * reading is whole or is not used; only the second leaves a figure empty.
 *
 * Author: Anton Carlo Santoro
 */
import { parseAbi, type Abi, type PublicClient } from 'viem';
import { baseSepolia } from 'viem/chains';
import {
  CHAIN_ADDRESSES,
  CLAIM_MANAGER_ABI,
  COMPLIANCE_REGISTRY_ABI,
  INSURANCE_VAULT_ABI,
  NAV_ORACLE_ABI,
  PORTFOLIO_REGISTRY_ABI,
  STRATEGY_FACTORY_ABI,
  VAULT_FACTORY_ABI,
} from '@/config/contracts';
import { getMultiplyAddress, MULTIPLY_ABI } from '@/config/multiply';
import { REDEMPTION_QUEUE_ABI } from '@/config/redemption';
import { decodeStrategy, PER_STRATEGY, STRATEGY_FACTORY, strategyReads } from '@/lib/strategy/reads';
import type { LeverageEntry, MarketReading, SnapshotLine, StrategyEntry, VaultEntry } from './snapshot';

type Addr = `0x${string}`;
type Call = { address: Addr; abi: Abi | readonly unknown[]; functionName: string; args?: readonly unknown[] };
type Read = { status: 'success' | 'failure'; result?: unknown };

/** Calls in one request, and requests at the same time: a shared endpoint refuses more. */
const PER_REQUEST = 160;
const AT_ONCE = 3;
const ZERO = /^0x0{40}$/;

const MULTICALL = baseSepolia.contracts.multicall3.address;
const CLOCK_ABI = parseAbi(['function getBlockNumber() view returns (uint256)', 'function getCurrentBlockTimestamp() view returns (uint256)']);
const CLOCK: Call[] = [
  { address: MULTICALL, abi: CLOCK_ABI, functionName: 'getBlockNumber' },
  { address: MULTICALL, abi: CLOCK_ABI, functionName: 'getCurrentBlockTimestamp' },
];

/** The oldest block and time among the requests of one reading. */
interface Clock {
  block: number;
  at: number;
}

const val = <T,>(r: Read | undefined): T | null => (r?.status === 'success' && r.result !== undefined ? (r.result as T) : null);

async function readAll(client: PublicClient, calls: readonly Call[], clock: Clock): Promise<Read[]> {
  const parts: Call[][] = [];
  for (let i = 0; i < calls.length; i += PER_REQUEST) parts.push(calls.slice(i, i + PER_REQUEST));
  const out: Read[][] = new Array(parts.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < parts.length; i = next++) {
      const res = (await client.multicall({
        allowFailure: true,
        batchSize: 0,
        contracts: [...CLOCK, ...parts[i]!] as never,
      })) as unknown as (Read & { error?: Error })[];
      const block = val<bigint>(res[0]);
      const at = val<bigint>(res[1]);
      if (block === null || at === null) throw res[0]?.error ?? new Error('the chain did not answer');
      clock.block = Math.min(clock.block, Number(block));
      clock.at = Math.min(clock.at, Number(at));
      out[i] = res.slice(CLOCK.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, parts.length) }, worker));
  return out.flat();
}

const VAULT_READS = ['getVaultInfo', 'getVaultAccounting', 'isAwaitingCuration', 'dedicatedCedant', 'getAllocatedPortfolios', 'entryAssets'] as const;
const PER_VAULT = VAULT_READS.length + 3;
const PER_LINE = 5;

interface RawPortfolio {
  lineOfBusiness: string;
  jurisdiction: string;
  cedant: Addr;
  inceptionTime: bigint;
  expiryTime: bigint;
}

async function readVaults(client: PublicClient, vaults: readonly Addr[], clock: Clock): Promise<Omit<VaultEntry, 'block' | 'at'>[]> {
  const book = CHAIN_ADDRESSES[baseSepolia.id]!;
  const first = await readAll(
    client,
    vaults.flatMap((v) => [
      ...VAULT_READS.map((functionName) => ({ address: v, abi: INSURANCE_VAULT_ABI, functionName })),
      { address: book.complianceRegistry, abi: COMPLIANCE_REGISTRY_ABI, functionName: 'vaultPaused', args: [v] },
      { address: book.complianceRegistry, abi: COMPLIANCE_REGISTRY_ABI, functionName: 'exitQueue', args: [v] },
      { address: book.navOracle, abi: NAV_ORACLE_ABI, functionName: 'getNav', args: [v] },
    ]),
    clock,
  );
  const at = (i: number, k: number) => first[i * PER_VAULT + k];
  const lines = vaults.flatMap((vault, i) => (val<readonly bigint[]>(at(i, 4)) ?? []).map((id) => ({ vault, id })));
  const queueOf = (i: number) => {
    const queue = val<Addr>(at(i, 7));
    return queue && !ZERO.test(queue) ? queue : null;
  };
  const queues = [...new Set(vaults.flatMap((_, i) => queueOf(i) ?? []))];
  const second = await readAll(
    client,
    [
      ...lines.flatMap(({ vault, id }) => [
        { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'portfolioAllocation', args: [id] },
        { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'portfolioPremium', args: [id] },
        { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'underwrites', args: [id] },
        { address: book.claimManager, abi: CLAIM_MANAGER_ABI, functionName: 'parametricEligible', args: [id] },
        { address: book.portfolioRegistry, abi: PORTFOLIO_REGISTRY_ABI, functionName: 'getPortfolio', args: [id] },
      ]),
      ...queues.map((address) => ({ address, abi: REDEMPTION_QUEUE_ABI, functionName: 'epochDuration' })),
    ],
    clock,
  );
  const decoded = lines.map(({ vault, id }, i) => {
    const r = (k: number) => second[i * PER_LINE + k];
    const p = val<RawPortfolio>(r(4));
    const line: SnapshotLine = {
      id,
      amount: val<bigint>(r(0)),
      premium: val<bigint>(r(1)),
      underwrites: val<boolean>(r(2)),
      parametric: val<boolean>(r(3)),
      portfolio: p && {
        lineOfBusiness: p.lineOfBusiness,
        jurisdiction: p.jurisdiction,
        cedant: p.cedant,
        inception: Number(p.inceptionTime),
        expiry: Number(p.expiryTime),
      },
    };
    return { vault, line };
  });
  const windows = new Map(queues.map((q, i) => [q, val<bigint>(second[lines.length * PER_LINE + i])]));
  return vaults.map((address, i) => {
    const queue = queueOf(i);
    const window = queue ? windows.get(queue) : null;
    return {
      address,
      info: val<readonly unknown[]>(at(i, 0)),
      accounting: val<readonly bigint[]>(at(i, 1)),
      awaitingCuration: val<boolean>(at(i, 2)),
      dedicatedCedant: val<Addr>(at(i, 3)),
      allocated: val<readonly bigint[]>(at(i, 4)),
      entry: val<bigint>(at(i, 5)),
      paused: val<boolean>(at(i, 6)),
      exitWindow: window ? Number(window) : null,
      attested: at(i, 8)?.status === 'success',
      lines: decoded.filter((d) => d.vault === address).map((d) => d.line),
    };
  });
}

/** Reads these vaults and strategies, and the leveraged position when asked. Throws when any request fails. */
export async function readEntries(
  client: PublicClient,
  ask: { vaults: readonly Addr[]; strategies: readonly Addr[]; leverage: boolean },
): Promise<MarketReading> {
  const clock: Clock = { block: Infinity, at: Infinity };
  const multiply = ask.leverage ? getMultiplyAddress() : undefined;
  const [vaults, rest] = await Promise.all([
    ask.vaults.length > 0 ? readVaults(client, ask.vaults, clock) : [],
    readAll(
      client,
      [
        ...ask.strategies.flatMap((s) => strategyReads(s) as unknown as Call[]),
        ...(multiply ? ['insuranceVault', 'totalAssets', 'targetLtvBps'].map((functionName) => ({ address: multiply, abi: MULTIPLY_ABI, functionName })) : []),
      ],
      clock,
    ),
  ]);
  const read = { block: clock.block, at: clock.at };
  const strategies: StrategyEntry[] = ask.strategies.map((address, i) => ({ ...read, address, row: decodeStrategy(address, rest, i), sheetYield: null }));
  const m = ask.strategies.length * PER_STRATEGY;
  const leverage: LeverageEntry | null = multiply
    ? {
        ...read,
        address: multiply,
        position: { address: multiply, vault: val<Addr>(rest[m]), totalAssets: val<bigint>(rest[m + 1]), targetLtvBps: val<bigint>(rest[m + 2]) },
      }
    : null;
  return { vaults: vaults.map((v) => ({ ...v, ...read })), strategies, leverage };
}

/** The addresses the two factories have created, in their order. */
export async function readLists(client: PublicClient): Promise<{ vaults: Addr[]; strategies: Addr[] }> {
  const factory = CHAIN_ADDRESSES[baseSepolia.id]!.vaultFactory;
  const lists = await readAll(
    client,
    [
      { address: factory, abi: VAULT_FACTORY_ABI, functionName: 'getVaults' },
      ...(STRATEGY_FACTORY ? [{ address: STRATEGY_FACTORY, abi: STRATEGY_FACTORY_ABI, functionName: 'getStrategies' }] : []),
    ],
    { block: Infinity, at: Infinity },
  );
  const vaults = val<readonly Addr[]>(lists[0]);
  const strategies = STRATEGY_FACTORY ? val<readonly Addr[]>(lists[1]) : [];
  if (!vaults || !strategies) throw new Error('the factories did not answer');
  return { vaults: [...vaults], strategies: [...strategies] };
}

/** The whole Market, read once. */
export async function readMarket(client: PublicClient): Promise<MarketReading> {
  return readEntries(client, { ...(await readLists(client)), leverage: true });
}

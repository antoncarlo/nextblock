/**
 * What a strategy says about itself: the reads and how they are decoded, the same for the
 * server's copy of the Market and for the page of one strategy.
 *
 * Author: Anton Carlo Santoro
 */
import { STRATEGY_FACTORY_ABI, STRATEGY_VAULT_ABI } from '@/config/contracts';
import { NEXTBLOCK_OPTIONAL_ADDRESSES } from '@/config/generated/addressBook';
import { decodeMandate, statusFromIndex, type StrategyRow } from '@/lib/strategy/figures';

type Addr = `0x${string}`;
type Read = { status: 'success' | 'failure'; result?: unknown } | undefined;
const ok = (r: Read) => r?.status === 'success';
const big = (r: Read): bigint | null => (ok(r) && typeof r!.result === 'bigint' ? (r!.result as bigint) : null);
const ZERO_HASH = '0x0000000000000000000000000000000000000000000000000000000000000000';

/** The StrategyFactory of this deployment; undefined until it is deployed. */
export const STRATEGY_FACTORY: Addr | undefined = NEXTBLOCK_OPTIONAL_ADDRESSES.strategyFactory;

/** Reads per strategy in the list batch, decoded in this order. */
export const PER_STRATEGY = 12;

export function strategyReads(s: Addr) {
  return [
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'name' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'symbol' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'syndicate' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'status' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'mandate' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'totalAssets' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'idleAssets' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'totalSupply' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'heldVaults' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'fundingDeadline' as const },
    { address: STRATEGY_FACTORY as Addr, abi: STRATEGY_FACTORY_ABI, functionName: 'simulationReport' as const, args: [s] as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'exitsHeld' as const, args: [] as const },
  ];
}

export function decodeStrategy(s: Addr, r: readonly Read[], i: number): StrategyRow {
  const at = (k: number) => r[i * PER_STRATEGY + k];
  const report = at(10);
  return {
    address: s,
    name: ok(at(0)) ? (at(0)!.result as string) : null,
    symbol: ok(at(1)) ? (at(1)!.result as string) : null,
    syndicate: ok(at(2)) ? (at(2)!.result as Addr) : null,
    status: ok(at(3)) ? statusFromIndex(at(3)!.result) : 'unknown',
    mandate: ok(at(4)) ? decodeMandate(at(4)!.result) : null,
    nav: big(at(5)),
    idle: big(at(6)),
    supply: big(at(7)),
    heldVaults: ok(at(8)) ? (at(8)!.result as readonly Addr[]) : null,
    fundingDeadline: big(at(9)),
    simulationAttested: ok(report) ? report!.result !== ZERO_HASH : null,
    exitsHeld: ok(at(11)) ? at(11)!.result === true : null,
  };
}

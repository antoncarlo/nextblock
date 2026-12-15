'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useReadContracts } from 'wagmi';
import { COMPLIANCE_REGISTRY_ABI, INSURANCE_VAULT_ABI } from '@/config/contracts';
import { NEXTBLOCK_ADDRESSES } from '@/config/generated/addressBook';
import { REDEMPTION_QUEUE_ABI } from '@/config/redemption';
import { useFactoryVaults, useStrategies } from '@/hooks/useStrategies';
import { getProtocolSubgraphUrl, queryProtocolSubgraph } from '@/lib/protocol-subgraph/client';
import {
  exitPosition,
  lastEpochToRead,
  queueStanding,
  type QueueStanding,
  parseOpenStrategyExits,
  parseStrategyExitEvents,
  STRATEGY_EXITS_QUERY,
  type ExitPosition,
  type ExitProductKind,
  type StrategyExitEvent,
  type StrategyExitRow,
} from '@/lib/portfolio/queues';

type Addr = `0x${string}`;
type Read = { status: 'success' | 'failure'; result?: unknown } | undefined;
const ZERO: Addr = '0x0000000000000000000000000000000000000000';
const ok = (r: Read) => r?.status === 'success';
const big = (r: Read): bigint | null => (ok(r) && typeof r!.result === 'bigint' ? (r!.result as bigint) : null);
const isZero = (a: string) => /^0x0{40}$/i.test(a);

export interface ExitQueueRow extends ExitPosition {
  product: Addr;
  kind: ExitProductKind;
  name: string | null;
  queue: Addr;
  paused: boolean | null;
  maturesAt: number;
  /** USDC value of the shares asked, at the product's price now */
  value: bigint | null;
  /** for a queued request: its share of the epoch and what the buffer would pay it now */
  standing: QueueStanding | null;
}

/**
 * The wallet's request in every exit queue: each vault of the factory and each strategy has
 * its own RedemptionQueue, named by ComplianceRegistry.exitQueue. Read from the chain in
 * three batches (queues, then epochs, then the wallet's request), so a queue the index does
 * not cover is still seen.
 */
export function useExitQueues(user: Addr | undefined): {
  rows: ExitQueueRow[];
  queuesRead: number;
  isLoading: boolean;
  failed: boolean;
} {
  const registry = NEXTBLOCK_ADDRESSES.complianceRegistry as Addr;
  const { vaults, isLoading: vaultsLoading } = useFactoryVaults();
  const strategies = useStrategies();
  const products = useMemo(
    () => [
      ...vaults.map((v) => ({ address: v, kind: 'vault' as const, name: null as string | null })),
      ...strategies.rows.map((s) => ({ address: s.address, kind: 'strategy' as const, name: s.name })),
    ],
    [vaults, strategies.rows],
  );

  // Batch 1: the queue, the name and the share decimals of each product.
  const first = useReadContracts({
    allowFailure: true,
    contracts: products.flatMap((p) => [
      { address: registry, abi: COMPLIANCE_REGISTRY_ABI, functionName: 'exitQueue' as const, args: [p.address] as const },
      { address: p.address, abi: INSURANCE_VAULT_ABI, functionName: 'name' as const },
      { address: p.address, abi: INSURANCE_VAULT_ABI, functionName: 'decimals' as const },
    ]),
    query: { enabled: products.length > 0, refetchInterval: 60_000 },
  });
  const r1 = (first.data ?? []) as Read[];
  const withQueue = products
    .map((p, i) => {
      const q = r1[i * 3];
      const queue = ok(q) ? (q!.result as Addr) : null;
      const dec = ok(r1[i * 3 + 2]) ? Number(r1[i * 3 + 2]!.result) : null;
      return {
        ...p,
        name: p.name ?? (ok(r1[i * 3 + 1]) ? (r1[i * 3 + 1]!.result as string) : null),
        queue,
        unit: dec === null ? null : 10n ** BigInt(dec),
      };
    })
    .filter((p): p is typeof p & { queue: Addr } => p.queue !== null && !isZero(p.queue));

  const who = user ?? ZERO;
  // Batch 2: the epoch of each queue and the epoch the wallet last asked in.
  const second = useReadContracts({
    allowFailure: true,
    contracts: withQueue.flatMap((p) => [
      { address: p.queue, abi: REDEMPTION_QUEUE_ABI, functionName: 'currentEpochId' as const },
      { address: p.queue, abi: REDEMPTION_QUEUE_ABI, functionName: 'currentEpochMaturesAt' as const },
      { address: p.queue, abi: REDEMPTION_QUEUE_ABI, functionName: 'paused' as const },
      { address: p.queue, abi: REDEMPTION_QUEUE_ABI, functionName: 'lastRequestEpoch' as const, args: [who] as const },
    ]),
    query: { enabled: Boolean(user) && withQueue.length > 0, refetchInterval: 30_000 },
  });
  const r2 = (second.data ?? []) as Read[];
  const epochs = withQueue.map((_, i) => {
    const current = big(r2[i * 4]);
    const last = current === null ? null : lastEpochToRead(current, big(r2[i * 4 + 3]));
    return { current, last };
  });

  // Batch 3: the wallet's request now and in that earlier epoch, and the price of a share.
  const third = useReadContracts({
    allowFailure: true,
    contracts: withQueue.flatMap((p, i) => {
      const cur = epochs[i].current ?? 0n;
      const last = epochs[i].last ?? 0n;
      return [
        { address: p.queue, abi: REDEMPTION_QUEUE_ABI, functionName: 'sharesRequested' as const, args: [cur, who] as const },
        { address: p.queue, abi: REDEMPTION_QUEUE_ABI, functionName: 'sharesRequested' as const, args: [last, who] as const },
        { address: p.queue, abi: REDEMPTION_QUEUE_ABI, functionName: 'epochs' as const, args: [last] as const },
        { address: p.queue, abi: REDEMPTION_QUEUE_ABI, functionName: 'claimed' as const, args: [last, who] as const },
        { address: p.queue, abi: REDEMPTION_QUEUE_ABI, functionName: 'previewClaim' as const, args: [last, who] as const },
        { address: p.address, abi: INSURANCE_VAULT_ABI, functionName: 'convertToAssets' as const, args: [p.unit ?? 1n] as const },
        { address: p.queue, abi: REDEMPTION_QUEUE_ABI, functionName: 'epochs' as const, args: [cur] as const },
        // What the product would pay the queue now: its free buffer, as the single-queue view reads it.
        { address: p.address, abi: INSURANCE_VAULT_ABI, functionName: 'maxWithdraw' as const, args: [p.queue] as const },
      ];
    }),
    query: { enabled: Boolean(user) && second.isSuccess && withQueue.length > 0, refetchInterval: 30_000 },
  });
  const r3 = (third.data ?? []) as Read[];

  const rows: ExitQueueRow[] = [];
  withQueue.forEach((p, i) => {
    const at = (k: number) => r3[i * 8 + k];
    const cur = epochs[i].current;
    if (cur === null || !ok(at(0))) return;
    const last = epochs[i].last;
    const epochTuple = ok(at(2)) ? (at(2)!.result as readonly unknown[]) : null;
    const preview = ok(at(4)) ? (at(4)!.result as readonly bigint[]) : null;
    const pos = exitPosition({
      currentEpochId: cur,
      lastEpoch: last,
      requestedNow: big(at(0)) ?? 0n,
      requestedLast: last === null ? 0n : (big(at(1)) ?? 0n),
      lastSettled: epochTuple ? epochTuple[4] === true : false,
      lastClaimed: ok(at(3)) ? at(3)!.result === true : false,
      previewAssets: preview ? preview[0] : 0n,
      previewShares: preview ? preview[1] : 0n,
    });
    if (pos.state === 'none') return;
    const price = big(at(5));
    const value = price === null || p.unit === null ? null : (pos.shares * price) / p.unit;
    const curTuple = ok(at(6)) ? (at(6)!.result as readonly unknown[]) : null;
    const epochTotal = pos.epochId === cur ? (curTuple ? (curTuple[0] as bigint) : null) : epochTuple ? (epochTuple[0] as bigint) : null;
    const standing = pos.state === 'queued' && epochTotal !== null ? queueStanding(pos.shares, epochTotal, big(at(7)), value) : null;
    rows.push({
      ...pos,
      product: p.address,
      kind: p.kind,
      name: p.name,
      queue: p.queue,
      paused: ok(r2[i * 4 + 2]) ? r2[i * 4 + 2]!.result === true : null,
      maturesAt: Number(big(r2[i * 4 + 1]) ?? 0n),
      value,
      standing,
    });
  });

  return {
    rows,
    queuesRead: withQueue.length,
    isLoading: vaultsLoading || strategies.isLoading || first.isLoading || second.isLoading || third.isLoading,
    failed: first.isError || second.isError || third.isError,
  };
}

/** The strategies' open Reduce requests in vault queues, and their latest Reduce orders. */
export function useStrategyExits(): {
  open: StrategyExitRow[];
  events: StrategyExitEvent[];
  loading: boolean;
  unavailable: boolean;
} {
  const configured = getProtocolSubgraphUrl() !== null;
  const q = useQuery({
    queryKey: ['strategy-exits'],
    enabled: configured,
    refetchInterval: 60_000,
    queryFn: async () => {
      const res = await queryProtocolSubgraph<{ strategyPositions: unknown; strategyOrders: unknown }>(STRATEGY_EXITS_QUERY);
      return { open: parseOpenStrategyExits(res.data.strategyPositions), events: parseStrategyExitEvents(res.data.strategyOrders) };
    },
  });
  return {
    open: q.data?.open ?? [],
    events: q.data?.events ?? [],
    loading: configured && q.isLoading,
    unavailable: !configured || q.isError,
  };
}

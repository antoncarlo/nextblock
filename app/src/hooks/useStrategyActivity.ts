'use client';

import { useQuery } from '@tanstack/react-query';
import { useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { getProtocolSubgraphUrl, queryProtocolSubgraph } from '@/lib/protocol-subgraph/client';

type Addr = `0x${string}`;

export interface StrategyEvent {
  id: string;
  kind: 'DEPOSIT' | 'WITHDRAW' | 'INCREASE' | 'OVERRIDE' | 'REDUCE_REQUEST' | 'REDUCE_CLAIM';
  timestamp: number;
  /** USDC moved, when the event carries it. */
  assets: bigint | null;
  /** The LP for a subscription or redemption. */
  party: Addr | null;
  vault: Addr | null;
  vaultName: string | null;
  txHash: string;
}

interface Raw {
  strategy: {
    orders: { id: string; kind: string; vault: string; assets: string | null; timestamp: string; txHash: string }[];
    flows: { id: string; kind: string; owner: string; assets: string; timestamp: string; txHash: string }[];
  } | null;
}

const QUERY = `query Activity($id: ID!) {
  strategy(id: $id) {
    orders(first: 200, orderBy: timestamp, orderDirection: desc) { id kind vault assets timestamp txHash }
    flows(first: 200, orderBy: timestamp, orderDirection: desc) { id kind owner assets timestamp txHash }
  }
}`;

/** A strategy's subscriptions, redemptions and orders, newest first, with vault names from the chain. */
export function useStrategyActivity(strategy: Addr) {
  const q = useQuery({
    queryKey: ['strategy-activity', strategy.toLowerCase()],
    enabled: getProtocolSubgraphUrl() !== null,
    refetchInterval: 60_000,
    queryFn: async () => (await queryProtocolSubgraph<Raw>(QUERY, { id: strategy.toLowerCase() })).data,
  });
  const s = q.data?.strategy;
  const vaults = [...new Set((s?.orders ?? []).map((o) => o.vault.toLowerCase()))] as Addr[];
  const names = useReadContracts({
    allowFailure: true,
    contracts: vaults.map((v) => ({ address: v, abi: INSURANCE_VAULT_ABI, functionName: 'getVaultInfo' as const })),
    query: { enabled: vaults.length > 0 },
  });
  const nameOf = new Map<string, string>();
  vaults.forEach((v, i) => {
    const r = names.data?.[i];
    if (r?.status === 'success') nameOf.set(v, String((r.result as readonly unknown[])[0]));
  });
  const events: StrategyEvent[] = [
    ...(s?.orders ?? []).map((o) => ({
      id: o.id,
      kind: o.kind as StrategyEvent['kind'],
      timestamp: Number(o.timestamp),
      assets: o.assets === null ? null : BigInt(o.assets),
      party: null,
      vault: o.vault as Addr,
      vaultName: nameOf.get(o.vault.toLowerCase()) ?? null,
      txHash: o.txHash,
    })),
    ...(s?.flows ?? []).map((f) => ({
      id: f.id,
      kind: f.kind as StrategyEvent['kind'],
      timestamp: Number(f.timestamp),
      assets: BigInt(f.assets),
      party: f.owner as Addr,
      vault: null,
      vaultName: null,
      txHash: f.txHash,
    })),
  ].sort((a, b) => b.timestamp - a.timestamp);
  return { events, loading: q.isLoading, failed: q.isError || getProtocolSubgraphUrl() === null };
}

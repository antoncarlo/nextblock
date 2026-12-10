'use client';

import { useQuery } from '@tanstack/react-query';
import { getProtocolSubgraphUrl, queryProtocolSubgraph, VAULT_FLOWS_QUERY, parseVaultFlows, type RawVaultFlow } from '@/lib/protocol-subgraph';
import { sharePriceSeries } from '@/lib/portfolio/figures';
import { useNowSeconds } from '@/hooks/useNowSeconds';

/**
 * Price of one share of a vault over time: assets over shares at every deposit and withdrawal
 * (from the subgraph), then today's price (from the chain). 'unavailable' without the indexer.
 */
export function useVaultPriceSeries(
  vault: `0x${string}` | undefined,
  currentPrice: bigint,
  shareUnit: bigint,
): { state: 'loading' | 'ready' | 'unavailable'; points: { t: number; v: number }[] } {
  const now = Number(useNowSeconds());
  const configured = getProtocolSubgraphUrl() !== null;
  const q = useQuery({
    queryKey: ['vault-flows', vault?.toLowerCase() ?? null],
    enabled: !!vault && configured,
    staleTime: 60_000,
    queryFn: () =>
      queryProtocolSubgraph<{ vaultDeposits: RawVaultFlow[]; vaultWithdrawals: RawVaultFlow[] }>(VAULT_FLOWS_QUERY, {
        vault: (vault as string).toLowerCase(),
        n: 500,
      }),
  });
  if (!configured || q.isError) return { state: 'unavailable', points: [] };
  if (!q.data || now === 0 || shareUnit === 0n || currentPrice === 0n) return { state: 'loading', points: [] };
  const events = [...parseVaultFlows(q.data.data.vaultDeposits ?? []), ...parseVaultFlows(q.data.data.vaultWithdrawals ?? [])];
  const points = sharePriceSeries(events, now, currentPrice, shareUnit).map((p) => ({ t: p.t, v: p.price }));
  return { state: 'ready', points };
}

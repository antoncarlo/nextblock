'use client';

import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { useAccount } from 'wagmi';
import { getProtocolSubgraphUrl, queryProtocolSubgraph, VAULT_FLOWS_QUERY, parseVaultFlows, type RawVaultFlow } from '@/lib/protocol-subgraph';
import { holdingsValueSeries, sharePriceSeries, type HeldSeries } from '@/lib/portfolio/figures';
import { useHoldings } from '@/hooks/useHoldings';
import { useStrategyHoldings } from '@/hooks/useStrategies';
import { useStrategyHistory } from '@/hooks/useStrategyHistory';
import { useNowSeconds } from '@/hooks/useNowSeconds';

/**
 * The value over time of everything the wallet holds today, vaults and strategies together
 * (I-6): today's shares, each at the price its product had at that moment. Vault prices come
 * from the deposits and withdrawals the indexer stores, strategy prices from its hourly and
 * daily readings, today's from the chain. 'unavailable' without the indexer.
 */
export function usePortfolioSeries(): {
  state: 'loading' | 'ready' | 'unavailable' | 'empty';
  points: { t: number; v: number }[];
  products: number;
} {
  const { address } = useAccount();
  const now = Number(useNowSeconds());
  const configured = getProtocolSubgraphUrl() !== null;
  const { vaults, loading: vaultsLoading } = useHoldings();
  const { holdings: strategies, loading: strategiesLoading } = useStrategyHoldings(address);
  const strategyRows = useMemo(() => strategies.map((s) => s.row), [strategies]);
  const history = useStrategyHistory(strategyRows);

  const flows = useQueries({
    queries: vaults.map((v) => ({
      queryKey: ['vault-flows', v.position.address.toLowerCase()],
      enabled: configured,
      staleTime: 60_000,
      queryFn: () =>
        queryProtocolSubgraph<{ vaultDeposits: RawVaultFlow[]; vaultWithdrawals: RawVaultFlow[] }>(VAULT_FLOWS_QUERY, {
          vault: v.position.address.toLowerCase(),
          n: 500,
        }),
    })),
  });

  const products = vaults.length + strategies.length;
  const failed = !configured || flows.some((f) => f.isError) || (strategies.length > 0 && history.state === 'unavailable');
  const waiting =
    vaultsLoading || strategiesLoading || now === 0 || flows.some((f) => !f.data) || (strategies.length > 0 && history.state === 'loading');

  if (failed) return { state: 'unavailable', points: [], products };
  if (waiting) return { state: 'loading', points: [], products };
  if (products === 0) return { state: 'empty', points: [], products };

  const held: HeldSeries[] = [];
  vaults.forEach((v, i) => {
    const unit = v.decimals > 0 ? 10n ** BigInt(v.decimals) : 0n;
    const d = flows[i]!.data!.data;
    const events = [...parseVaultFlows(d.vaultDeposits ?? []), ...parseVaultFlows(d.vaultWithdrawals ?? [])];
    held.push({ shares: v.position.shares, shareUnit: unit, points: v.price > 0n && unit > 0n ? sharePriceSeries(events, now, v.price, unit) : [] });
  });
  for (const s of strategies) {
    const series = history.series.get(s.row.address.toLowerCase()) ?? [];
    held.push({ shares: s.shares, shareUnit: s.decimals > 0 ? 10n ** BigInt(s.decimals) : 0n, points: series.map((p) => ({ t: p.t, price: p.v })) });
  }
  return { state: 'ready', points: holdingsValueSeries(held), products };
}

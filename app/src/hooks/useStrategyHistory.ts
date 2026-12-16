'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getProtocolSubgraphUrl, queryProtocolSubgraph } from '@/lib/protocol-subgraph/client';
import { STRATEGY_HISTORY_QUERY, isNew, lastRepricing, navSeries, type NavPoint, type RawStrategyHistory, type Repricing } from '@/lib/strategy/history';
import type { StrategyRow } from '@/lib/strategy/figures';
import { useNowSeconds } from './useNowSeconds';

export type HistoryState = 'loading' | 'ready' | 'unavailable';

export interface StrategyNews {
  isNew: boolean;
  repriced: Repricing | null;
}

/**
 * Value per nbST of each strategy over time, ending at today's chain read, and what is recent
 * about it. Both by lower-case address.
 */
export function useStrategyHistory(rows: readonly StrategyRow[]): {
  state: HistoryState;
  series: ReadonlyMap<string, NavPoint[]>;
  news: ReadonlyMap<string, StrategyNews>;
} {
  const now = Number(useNowSeconds());
  const configured = getProtocolSubgraphUrl() !== null;
  const ids = useMemo(() => rows.map((r) => r.address.toLowerCase()).sort(), [rows]);
  const q = useQuery({
    queryKey: ['strategy-history', ids],
    enabled: configured && ids.length > 0,
    staleTime: 300_000,
    queryFn: async () => (await queryProtocolSubgraph<{ strategies: RawStrategyHistory[] }>(STRATEGY_HISTORY_QUERY, { ids })).data.strategies,
  });
  const series = useMemo(() => {
    const out = new Map<string, NavPoint[]>();
    if (!q.data) return out;
    for (const r of rows) {
      const id = r.address.toLowerCase();
      const live = now > 0 && r.nav !== null && r.supply !== null ? { t: now, nav: r.nav, supply: r.supply } : null;
      out.set(id, navSeries(q.data.find((s) => s.id === id), live));
    }
    return out;
  }, [q.data, rows, now]);
  const news = useMemo(
    () => new Map<string, StrategyNews>((q.data ?? []).map((s) => [s.id, { isNew: isNew(s, now), repriced: lastRepricing(s, now) }])),
    [q.data, now],
  );
  return { state: !configured || q.isError ? 'unavailable' : q.data ? 'ready' : 'loading', series, news };
}

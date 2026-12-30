'use client';

import { useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MARKET_COPY } from '@/lib/market/refresh';
import { decodeSnapshot, mergeSnapshot, type MarketSnapshot, type VaultEntry } from '@/lib/market/snapshot';

/** How often the page asks for the copy. The chain is not read for it. */
const ASK_EVERY = 30_000;

/**
 * The ready copy of the Market. It is one for every visitor, prepared by the server; here it is
 * only fetched and kept. An answer that does not come, or an older one, never takes away what
 * the page already shows.
 */
export function useMarketSnapshot(): {
  snapshot: MarketSnapshot | undefined;
  /** the entry of an address, vaults only */
  vault: (address: string) => VaultEntry | undefined;
  isLoading: boolean;
  /** no copy has ever arrived */
  failed: boolean;
  refetch: () => void;
} {
  const cache = useQueryClient();
  const q = useQuery({
    queryKey: MARKET_COPY,
    queryFn: async () => {
      const res = await fetch('/api/market');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const next = decodeSnapshot<MarketSnapshot>(await res.text());
      return mergeSnapshot(cache.getQueryData<MarketSnapshot>(MARKET_COPY), next);
    },
    staleTime: ASK_EVERY / 2,
    gcTime: Infinity,
    refetchInterval: ASK_EVERY,
    refetchOnWindowFocus: true,
    retry: 3,
  });
  const byAddress = useMemo(() => new Map((q.data?.vaults ?? []).map((v) => [v.address.toLowerCase(), v])), [q.data]);
  return {
    snapshot: q.data,
    vault: (address) => byAddress.get(address.toLowerCase()),
    isLoading: q.data === undefined && !q.isError,
    failed: q.data === undefined && q.isError,
    refetch: () => void q.refetch(),
  };
}

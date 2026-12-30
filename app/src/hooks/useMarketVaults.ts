'use client';

import { useMemo } from 'react';
import { useMarketSnapshot } from '@/hooks/useMarketSnapshot';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import type { MarketRow } from '@/lib/market/figures';
import { rowOf } from '@/lib/market/snapshot';

/**
 * The rows of these vaults, from the ready copy of the Market: no reading of the chain. The
 * premium earned and the yield still to come move with the clock; the rest changes only when
 * something happens in the vault.
 */
export function useMarketVaults(addresses: readonly `0x${string}`[] | undefined): {
  rows: MarketRow[];
  isLoading: boolean;
} {
  const { vault, snapshot, isLoading } = useMarketSnapshot();
  const now = Number(useNowSeconds());
  const rows = useMemo(
    () => (addresses ?? []).flatMap((a) => vault(a) ?? []).map((e) => rowOf(e, now)),
    // `vault` looks into the snapshot, and changes only with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [addresses, snapshot, now],
  );
  return { rows, isLoading };
}

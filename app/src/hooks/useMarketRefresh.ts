'use client';

import { useCallback, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { PublicClient, TransactionReceipt } from 'viem';
import { refreshFromReceipt } from '@/lib/market/refresh';

/**
 * Called with the receipt of a transaction of this visitor: what it touched is read from the
 * chain and shown at once, without waiting for the copy.
 */
export function useMarketRefresh(): (receipt: TransactionReceipt) => void {
  const client = usePublicClient();
  const cache = useQueryClient();
  return useCallback(
    (receipt) => {
      if (client && receipt.status === 'success') void refreshFromReceipt(client as PublicClient, cache, receipt);
    },
    [client, cache],
  );
}

/** The same, for a receipt that arrives through a hook. */
export function useMarketRefreshOn(receipt: TransactionReceipt | undefined): void {
  const refresh = useMarketRefresh();
  useEffect(() => {
    if (receipt) refresh(receipt);
  }, [receipt, refresh]);
}

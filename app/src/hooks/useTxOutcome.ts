'use client';

import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { useMarketRefresh } from './useMarketRefresh';

/**
 * What actually happened to a transaction.
 *
 * Two traps sit in wagmi's `useWaitForTransactionReceipt`:
 *
 *   - `isSuccess` means the receipt was *fetched*, not that the transaction
 *     *worked*. A reverted transaction produces a receipt like any other.
 *   - For a reverted receipt wagmi does not return the receipt at all: it replays
 *     the call and throws. `data` stays undefined, so code that waited for `data`
 *     to call it done kept spinning forever, and `status === 'reverted'` was never
 *     seen. This is how the lending page hung after a refused supply.
 *
 * This hook asks viem directly, which returns the receipt whatever its status, and
 * bounds the wait. It never conflates the outcomes:
 *
 *   confirmed  the chain executed it and it succeeded
 *   reverted   the chain executed it and it failed: gas was spent, nothing changed
 *   failed     no receipt: the wait timed out or the RPC failed (`error` says which)
 *   pending    still waiting, and only while it is actually waiting
 *
 * Any user-facing success message should be gated on `confirmed`. Nothing else
 * is evidence that the thing was done.
 */
export interface TxOutcome {
  /** Receipt says the transaction succeeded. The only safe basis for "done". */
  confirmed: boolean;
  /** Receipt says the transaction reverted. Gas was spent; state is unchanged. */
  reverted: boolean;
  /** No receipt could be obtained (timeout or RPC failure). The outcome is unknown. */
  failed: boolean;
  /** Why the wait failed, when `failed`. */
  error?: Error;
  /** Submitted and not yet mined. False once any outcome above is known. */
  pending: boolean;
  /** Block number of the receipt, when there is one. */
  blockNumber?: bigint;
}

/** How long to wait for a receipt before reporting `failed`. */
export const TX_RECEIPT_TIMEOUT_MS = 180_000;

export function useTxOutcome(hash: `0x${string}` | undefined): TxOutcome {
  const client = usePublicClient();
  const refreshMarket = useMarketRefresh();

  const { data, error, isError } = useQuery({
    queryKey: ['tx-outcome', client?.chain?.id, hash],
    enabled: Boolean(hash && client),
    queryFn: async () => {
      const receipt = await client!.waitForTransactionReceipt({ hash: hash!, timeout: TX_RECEIPT_TIMEOUT_MS });
      // The new figures of what was touched are shown at once; the outcome does not wait for them.
      refreshMarket(receipt);
      return receipt;
    },
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  const known = Boolean(hash) && data !== undefined;
  const failed = Boolean(hash) && isError;

  return {
    confirmed: known && data?.status === 'success',
    reverted: known && data?.status === 'reverted',
    failed,
    error: failed && error ? error : undefined,
    pending: Boolean(hash) && !known && !failed,
    blockNumber: data?.blockNumber,
  };
}

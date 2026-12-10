'use client';

import { useQuery } from '@tanstack/react-query';
import { useAccount } from 'wagmi';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { getProtocolSubgraphUrl, queryProtocolSubgraph, evaluateStaleness } from '@/lib/protocol-subgraph';
import { parseWalletActivity, walletActivityQuery, type WalletActivity } from '@/lib/portfolio/activity';

const EMPTY: WalletActivity = { items: [], flows: [] };

/**
 * The connected wallet's activity from the protocol subgraph. 'unavailable' when the endpoint
 * is unset or does not answer: chain figures still render, history does not.
 *
 * Past-premium payments exist only from subgraph v5. Against an older endpoint the query is
 * repeated without them, so the rest of the history still shows.
 */
export function useWalletActivity(): { state: 'idle' | 'loading' | 'ready' | 'unavailable'; activity: WalletActivity; stale: boolean } {
  const { address } = useAccount();
  const configured = getProtocolSubgraphUrl() !== null;
  const now = Number(useNowSeconds());

  const query = useQuery({
    queryKey: ['wallet-activity', address?.toLowerCase() ?? null],
    enabled: !!address && configured,
    staleTime: 30_000,
    queryFn: async () => {
      const lower = (address as string).toLowerCase();
      const variables = { owner: lower, lp: lower };
      try {
        return await queryProtocolSubgraph<Record<string, unknown>>(walletActivityQuery(true), variables);
      } catch (e) {
        if (e instanceof Error && /pastPremiumPayments/.test(e.message)) {
          return queryProtocolSubgraph<Record<string, unknown>>(walletActivityQuery(false), variables);
        }
        throw e;
      }
    },
  });

  if (!address) return { state: 'idle', activity: EMPTY, stale: false };
  if (!configured || query.isError) return { state: 'unavailable', activity: EMPTY, stale: false };
  if (query.isPending || !query.data) return { state: 'loading', activity: EMPTY, stale: false };
  const stale = now > 0 && evaluateStaleness(query.data.meta, now).stale;
  return { state: 'ready', activity: parseWalletActivity(query.data.data), stale };
}

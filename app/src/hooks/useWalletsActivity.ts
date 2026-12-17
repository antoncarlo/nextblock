'use client';

import { useQueries } from '@tanstack/react-query';
import { getProtocolSubgraphUrl, queryProtocolSubgraph } from '@/lib/protocol-subgraph';
import { parseWalletActivity, walletActivityQuery, type ActivityItem } from '@/lib/portfolio/activity';

/**
 * The on-chain activity of any set of wallets, from the protocol subgraph: deposits,
 * withdrawals, exit requests and exit payments, past-premium payments. Used by the
 * operator registry, where the wallets are someone else's, not the connected one.
 *
 * As in useWalletActivity, an endpoint without past-premium payments (before v5) is
 * asked again without them.
 */
export type WalletsActivityState = 'idle' | 'loading' | 'ready' | 'unavailable';

async function fetchActivity(wallet: string): Promise<ActivityItem[]> {
  const variables = { owner: wallet, lp: wallet };
  try {
    const r = await queryProtocolSubgraph<Record<string, unknown>>(walletActivityQuery(true), variables);
    return parseWalletActivity(r.data).items;
  } catch (e) {
    if (e instanceof Error && /pastPremiumPayments/.test(e.message)) {
      const r = await queryProtocolSubgraph<Record<string, unknown>>(walletActivityQuery(false), variables);
      return parseWalletActivity(r.data).items;
    }
    throw e;
  }
}

export function useWalletsActivity(wallets: readonly string[]): {
  state: WalletsActivityState;
  byWallet: Map<string, ActivityItem[]>;
  failed: string[];
} {
  const configured = getProtocolSubgraphUrl() !== null;
  const lower = wallets.map((w) => w.toLowerCase());
  const queries = useQueries({
    queries: lower.map((w) => ({
      queryKey: ['wallets-activity', w],
      enabled: configured,
      staleTime: 60_000,
      queryFn: () => fetchActivity(w),
    })),
  });

  const byWallet = new Map<string, ActivityItem[]>();
  const failed: string[] = [];
  queries.forEach((q, i) => {
    if (q.data) byWallet.set(lower[i], q.data);
    if (q.isError) failed.push(lower[i]);
  });

  if (lower.length === 0) return { state: 'idle', byWallet, failed };
  if (!configured || failed.length === lower.length) return { state: 'unavailable', byWallet, failed };
  if (queries.some((q) => q.isPending)) return { state: 'loading', byWallet, failed };
  return { state: 'ready', byWallet, failed };
}

'use client';

import { useQuery } from '@tanstack/react-query';
import { getProtocolSubgraphUrl, queryProtocolSubgraph, WHITELISTED_QUERY } from '@/lib/protocol-subgraph';

/** The count query stops here; the label then reads "1000+". */
export const WHITELISTED_CAP = 1000;

/**
 * Whitelisted LP accounts, as indexed from the compliance registry. Null without the
 * subgraph or when the query fails: the Market then omits the figure.
 */
export function useWhitelistedCount(): { count: number | null } {
  const configured = getProtocolSubgraphUrl() !== null;
  const q = useQuery({
    queryKey: ['market-whitelisted'],
    enabled: configured,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await queryProtocolSubgraph<{ complianceAccounts: { id: string }[] }>(WHITELISTED_QUERY, {
        n: WHITELISTED_CAP,
      });
      return res.data.complianceAccounts?.length ?? 0;
    },
  });
  return { count: q.isSuccess ? q.data : null };
}

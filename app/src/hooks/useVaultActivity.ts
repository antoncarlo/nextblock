'use client';

import { useQuery } from '@tanstack/react-query';
import { getProtocolSubgraphUrl, queryProtocolSubgraph } from '@/lib/protocol-subgraph/client';
import { parseVaultActivity, VAULT_ACTIVITY_QUERY, type VaultActivityRow } from '@/lib/vault/activity';

/**
 * A vault's public activity from the protocol subgraph, newest first. Without a configured
 * subgraph it says so (unavailable) and shows nothing in place of the history.
 */
export function useVaultActivity(vault: `0x${string}`): {
  rows: VaultActivityRow[];
  loading: boolean;
  unavailable: boolean;
} {
  const configured = getProtocolSubgraphUrl() !== null;
  const q = useQuery({
    queryKey: ['vault-activity', vault.toLowerCase()],
    enabled: configured,
    refetchInterval: 60_000,
    queryFn: async () => {
      const res = await queryProtocolSubgraph<{ protocolEvents: unknown }>(VAULT_ACTIVITY_QUERY, { vault: vault.toLowerCase() });
      return parseVaultActivity(res.data.protocolEvents);
    },
  });
  return { rows: q.data ?? [], loading: configured && q.isLoading, unavailable: !configured || q.isError };
}

'use client';

import { useQuery } from '@tanstack/react-query';
import { RISK_MODEL_ATTESTERS } from '@/config/riskModel';
import { getProtocolSubgraphUrl, queryProtocolSubgraph } from '@/lib/protocol-subgraph/client';

const QUERY = `query Attester($id: ID!) { strategy(id: $id) { simulationAttester } }`;

/**
 * Who attested a strategy's simulation, from the indexed SimulationAttested event. Read only
 * while some risk-model attester is recognised: with none, no figure can be public anyway.
 */
export function useStrategyAttester(strategy: `0x${string}` | undefined): string | null {
  const enabled = Boolean(strategy) && RISK_MODEL_ATTESTERS.length > 0 && getProtocolSubgraphUrl() !== null;
  const q = useQuery({
    queryKey: ['strategy-attester', strategy?.toLowerCase()],
    enabled,
    staleTime: 300_000,
    queryFn: async () => {
      const r = await queryProtocolSubgraph<{ strategy: { simulationAttester: string | null } | null }>(QUERY, { id: strategy!.toLowerCase() });
      return r.data.strategy?.simulationAttester ?? null;
    },
  });
  return q.data ?? null;
}

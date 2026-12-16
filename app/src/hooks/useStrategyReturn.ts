'use client';

import { useQuery } from '@tanstack/react-query';
import { useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import type { HeldPosition } from '@/hooks/useStrategies';
import { VAULTS_QUERY, getProtocolSubgraphUrl, parseVaults, queryProtocolSubgraph, type RawVault } from '@/lib/protocol-subgraph';
import { openingValue, strategyReturn, type ReturnParts, type VaultBooks } from '@/lib/returns';
import type { StrategyRow } from '@/lib/strategy/figures';

/** What the return of a strategy is made of; null until every vault it holds has been read. */
export function useStrategyReturn(row: StrategyRow, positions: readonly HeldPosition[]): ReturnParts | null {
  const { data } = useReadContracts({
    allowFailure: true,
    contracts: positions.flatMap((p) => [
      { address: p.vault, abi: INSURANCE_VAULT_ABI, functionName: 'getVaultAccounting' as const },
      { address: p.vault, abi: INSURANCE_VAULT_ABI, functionName: 'totalAssets' as const },
    ]),
    query: { enabled: positions.length > 0, refetchInterval: 60_000 },
  });
  const indexed = useQuery({
    queryKey: ['vault-books'],
    enabled: getProtocolSubgraphUrl() !== null,
    staleTime: 60_000,
    queryFn: async () => parseVaults((await queryProtocolSubgraph<{ vaults: RawVault[] }>(VAULTS_QUERY, { n: 100 })).data.vaults ?? []),
  });
  if (row.nav === null || row.supply === null || row.heldVaults === null || positions.length !== row.heldVaults.length) return null;

  const held: { value: bigint; vault: VaultBooks }[] = [];
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    const books = data?.[2 * i];
    const assets = data?.[2 * i + 1];
    const totals = indexed.data?.find((v) => v.address.toLowerCase() === p.vault.toLowerCase());
    if (p.value === null || !totals || books?.status !== 'success' || assets?.status !== 'success') return null;
    const b = books.result as readonly bigint[];
    held.push({
      value: p.value,
      vault: {
        totalAssets: assets.result as bigint,
        premiumsRecorded: totals.premiumsRecorded,
        unearnedPremiums: b[1],
        claimsPaid: totals.claimsPaid,
        pendingClaims: b[2],
      },
    });
  }
  return strategyReturn(row.nav, openingValue(row.supply, 18), held);
}

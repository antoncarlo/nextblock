'use client';

import { useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import type { PerformanceFee } from '@/lib/fees/performance';

/**
 * The performance fee a vault was created with. A vault from before the fee has no such
 * function: the read fails and the fee is null ("none"), which is what that vault charges.
 */
export function useVaultPerformanceFee(vault: `0x${string}` | undefined): PerformanceFee & { isLoading: boolean } {
  const { data, isLoading } = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'performanceFeeBps' as const },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'hurdleBps' as const },
    ],
    query: { enabled: Boolean(vault), staleTime: 300_000 },
  });
  const big = (i: number) => (data?.[i]?.status === 'success' && typeof data[i].result === 'bigint' ? (data[i].result as bigint) : null);
  return { feeBps: big(0), hurdleBps: big(1), isLoading };
}

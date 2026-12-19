'use client';

import { useReadContracts } from 'wagmi';
import { PREMIUM_DISTRIBUTOR_ABI, isDeployed } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';

export interface VaultPremiumAccounting {
  gross: bigint;
  lpQuota: bigint;
  protocolFees: bigint;
  underwritingFees: bigint;
}

/**
 * The distributor's accounting of the premium received on the portfolios a vault underwrites,
 * summed. Each portfolio is bound to one vault, so nothing is counted twice. Null while any read
 * is missing: a partial sum would understate the premium.
 */
export function useVaultPremiumAccounting(portfolioIds: readonly bigint[]): VaultPremiumAccounting | null {
  const { premiumDistributor } = useAddresses();
  const enabled = isDeployed(premiumDistributor) && portfolioIds.length > 0;
  const { data } = useReadContracts({
    allowFailure: true,
    contracts: portfolioIds.map((id) => ({
      address: premiumDistributor,
      abi: PREMIUM_DISTRIBUTOR_ABI,
      functionName: 'getPremiumAccounting' as const,
      args: [id] as const,
    })),
    query: { enabled, refetchInterval: 60_000 },
  });
  if (!enabled || !data || data.length !== portfolioIds.length) return null;
  const out: VaultPremiumAccounting = { gross: 0n, lpQuota: 0n, protocolFees: 0n, underwritingFees: 0n };
  for (const r of data) {
    if (r.status !== 'success' || !r.result) return null;
    const a = r.result as unknown as VaultPremiumAccounting;
    out.gross += a.gross;
    out.lpQuota += a.lpQuota;
    out.protocolFees += a.protocolFees;
    out.underwritingFees += a.underwritingFees;
  }
  return out;
}

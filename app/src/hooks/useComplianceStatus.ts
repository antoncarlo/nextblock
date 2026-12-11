'use client';

import { useAccount, useReadContracts } from 'wagmi';
import { COMPLIANCE_REGISTRY_ABI } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { kycNotice } from '@/lib/portfolio/figures';

const ZERO = '0x0000000000000000000000000000000000000000' as const;

/**
 * The wallet's standing in the ComplianceRegistry: whether it may hold vault shares now, and
 * when its KYC expires. Null while unknown, never guessed as eligible.
 */
export function useComplianceStatus(): {
  canReceive: boolean | null;
  kycExpiry: number;
  notice: ReturnType<typeof kycNotice>;
} {
  const { address } = useAccount();
  const { complianceRegistry } = useAddresses();
  const holder = address ?? ZERO;
  const now = Number(useNowSeconds());
  const { data } = useReadContracts({
    contracts: [
      { address: complianceRegistry, abi: COMPLIANCE_REGISTRY_ABI, functionName: 'canReceive', args: [holder] },
      { address: complianceRegistry, abi: COMPLIANCE_REGISTRY_ABI, functionName: 'kycExpiry', args: [holder] },
    ],
    query: { enabled: !!address && complianceRegistry !== ZERO, refetchInterval: 60_000 },
  });
  const can = data?.[0]?.status === 'success' ? (data[0].result as boolean) : null;
  const exp = data?.[1]?.status === 'success' ? Number(data[1].result as bigint) : 0;
  return { canReceive: can, kycExpiry: exp, notice: now > 0 ? kycNotice(exp, now) : 'none' };
}

'use client';

import { useReadContract } from 'wagmi';
import { PROTOCOL_ROLES_ABI, isDeployed } from '@/config/contracts';
import { treasuryState, type TreasuryState } from '@/lib/fees/destinations';
import { useAddresses } from './useAddresses';

/**
 * The address the protocol's fees are sent to, as the chain reports it.
 *
 * A deployment made before fees were sent by themselves has no treasury: the
 * read fails there, and the answer is `unknown`, never a guess. Zero is a real
 * answer and means fees are kept where they accrue.
 */
export function useTreasury(): TreasuryState {
  const { protocolRoles } = useAddresses();
  const { data, isError } = useReadContract({
    address: protocolRoles,
    abi: PROTOCOL_ROLES_ABI,
    functionName: 'treasury',
    query: { enabled: isDeployed(protocolRoles), retry: false },
  });
  return treasuryState(isError ? undefined : data);
}

'use client';

import { useReadContracts } from 'wagmi';
import { getMultiplyAddress, MULTIPLY_ABI, MULTIPLY_CHAIN_ID } from '@/config/multiply';
import type { LeveragedVault } from '@/lib/market/cards';

/** The leveraged position of the deployment the app reads, as the Market shows it; null where there is none. */
export function useLeveragedVault(): LeveragedVault | null {
  const address = getMultiplyAddress();
  const { data } = useReadContracts({
    contracts: [
      { chainId: MULTIPLY_CHAIN_ID, address, abi: MULTIPLY_ABI, functionName: 'insuranceVault' },
      { chainId: MULTIPLY_CHAIN_ID, address, abi: MULTIPLY_ABI, functionName: 'totalAssets' },
      { chainId: MULTIPLY_CHAIN_ID, address, abi: MULTIPLY_ABI, functionName: 'targetLtvBps' },
    ],
    query: { enabled: Boolean(address), refetchInterval: 60_000 },
  });
  if (!address || !data) return null;
  const read = <T,>(i: number): T | null => (data[i]?.status === 'success' ? (data[i].result as T) : null);
  return {
    address,
    vault: read<`0x${string}`>(0),
    totalAssets: read<bigint>(1),
    targetLtvBps: read<bigint>(2),
  };
}

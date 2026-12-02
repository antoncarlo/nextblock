'use client';

import { useMemo } from 'react';
import { useReadContract, useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { readDedication, type VaultDedication } from '@/lib/vault/dedication';

/**
 * Whether a vault is dedicated to one company, read from the vault itself.
 *
 * A vault deployed before the rule has no `dedicatedCedant`: the read fails
 * and the vault is reported as shared, which is what it is. The read is not
 * retried, so that answer does not take three attempts to arrive.
 */
export function useVaultDedication(vault: `0x${string}` | undefined): VaultDedication {
  const { data, isError } = useReadContract({
    address: vault,
    abi: INSURANCE_VAULT_ABI,
    functionName: 'dedicatedCedant',
    query: { enabled: Boolean(vault), retry: false },
  });
  return useMemo(() => readDedication({ result: data, failed: isError }), [data, isError]);
}

/** The same for several vaults, in one multicall. Aligned with the list given. */
export function useVaultDedications(vaults: readonly `0x${string}`[] | undefined): VaultDedication[] {
  const contracts = (vaults ?? []).map((address) => ({
    address,
    abi: INSURANCE_VAULT_ABI,
    functionName: 'dedicatedCedant' as const,
  }));
  const { data } = useReadContracts({
    contracts,
    allowFailure: true,
    query: { enabled: Boolean(vaults && vaults.length > 0), retry: false },
  });
  return useMemo(
    () =>
      (vaults ?? []).map((_, i) => {
        const entry = data?.[i];
        return readDedication({ result: entry?.result, failed: entry?.status === 'failure' });
      }),
    [vaults, data],
  );
}

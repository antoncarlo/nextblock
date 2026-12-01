'use client';

import { useMemo } from 'react';
import { useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { POLL_INTERVAL } from '@/config/constants';
import { useVaultAddresses, useMultiVaultInfo } from '@/hooks/useVaultData';
import { usePortfolioCounts } from '@/hooks/useVaultLines';
import { aggregatePlatform, type VaultSnapshot, type PlatformTotals } from '@/lib/platform-metrics';

/**
 * Live protocol snapshot: every deployed vault, read straight from chain.
 *
 * The vault list comes from `VaultFactory.getVaults()`, so a vault deployed
 * tomorrow appears here with no code change — the page grows with the protocol.
 * A vault is counted only when all of its figures were read: one whose read
 * reverts, in whole or in part, is counted separately and excluded from the
 * totals, never silently treated as zero.
 */
export function usePlatformSnapshot(): {
  vaults: VaultSnapshot[];
  totals: PlatformTotals;
  isLoading: boolean;
  hasFactory: boolean;
} {
  const { data: addresses, isLoading: loadingAddresses } = useVaultAddresses();
  const { data: infos, isLoading: loadingInfos } = useMultiVaultInfo(addresses);

  // Capital committed to lines on portfolios: the vault's own running total.
  const committed = useReadContracts({
    contracts: (addresses ?? []).map((address) => ({
      address,
      abi: INSURANCE_VAULT_ABI,
      functionName: 'totalPortfolioAllocated' as const,
    })),
    allowFailure: true,
    query: { refetchInterval: POLL_INTERVAL, enabled: !!addresses && addresses.length > 0 },
  });
  const { counts, isLoading: loadingCounts } = usePortfolioCounts(addresses);

  const { vaults, unreadable } = useMemo(() => {
    if (!addresses || !infos || !committed.data) return { vaults: [] as VaultSnapshot[], unreadable: 0 };

    const out: VaultSnapshot[] = [];
    let bad = 0;

    addresses.forEach((address, i) => {
      const info = infos[i];
      const line = committed.data[i];
      const portfolioCount = counts.get(address.toLowerCase());
      if (
        !info ||
        info.status !== 'success' ||
        !info.result ||
        !line ||
        line.status !== 'success' ||
        typeof line.result !== 'bigint' ||
        portfolioCount === undefined
      ) {
        bad += 1;
        return;
      }
      // getVaultInfo(): name, manager, totalAssets, totalSupply, sharePrice,
      // bufferRatioBps, managementFeeBps, availableBuffer, then two slots that mean
      // different things before and after generation 3, and are not read.
      const t = info.result as unknown as [
        string,
        `0x${string}`,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
      ];
      out.push({
        address,
        name: t[0],
        totalAssets: t[2],
        totalSupply: t[3],
        bufferRatioBps: Number(t[5]),
        availableBuffer: t[7],
        deployedCapital: line.result,
        // Claim reserves are not part of the tuple; the vault reports NAV net of
        // them, so protocol-level reserves are derived per-vault elsewhere and
        // left at zero here rather than guessed.
        pendingClaims: 0n,
        portfolioCount,
      });
    });

    return { vaults: out, unreadable: bad };
  }, [addresses, infos, committed.data, counts]);

  return {
    vaults,
    totals: aggregatePlatform(vaults, unreadable),
    isLoading: loadingAddresses || loadingInfos || committed.isLoading || loadingCounts,
    hasFactory: Boolean(addresses),
  };
}

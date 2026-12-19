'use client';

import { useQuery } from '@tanstack/react-query';
import { useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI, VAULT_ALLOCATOR_ABI } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import {
  getProtocolSubgraphUrl,
  queryProtocolSubgraph,
  VAULTS_QUERY,
  NAV_SERIES_QUERY,
  parseVaults,
  parseNavPoints,
  type RawVault,
  type RawNavPoint,
} from '@/lib/protocol-subgraph';

const ZERO = '0x0000000000000000000000000000000000000000' as const;

export interface VaultAccounting {
  balance: bigint;
  unearnedPremiums: bigint;
  pendingClaims: bigint;
  portfolioAllocated: bigint;
  availableBuffer: bigint;
  capacity: bigint;
}

export interface VaultFigures {
  accounting: VaultAccounting | null;
  totalAssets: bigint | null;
  totalSupply: bigint | null;
  decimals: number;
  /** USDC value of one share (6 decimals); null while unknown. */
  price: bigint | null;
  bufferRatioBps: bigint | null;
  dedicatedCedant: `0x${string}`;
  caps: {
    portfolioBps: bigint;
    cedantBps: bigint;
    portfolioAbs: bigint;
    cedantAbs: bigint;
    investableBase: bigint;
  } | null;
  /** Running totals from the subgraph; null without the indexer. */
  indexed: { premiumsRecorded: bigint; claimsPaid: bigint; claimsReserved: bigint; feesCollected: bigint } | null;
  /** Times of the NAV attestations published for the vault (seconds). */
  attestations: number[];
}

type Read = { status: 'success' | 'failure'; result?: unknown } | undefined;
const big = (r: Read): bigint | null => (r?.status === 'success' && typeof r.result === 'bigint' ? r.result : null);

/** Everything the Performance and Allocation tabs read about one vault, batched. */
export function useVaultFigures(vault: `0x${string}`): VaultFigures {
  const { vaultAllocator } = useAddresses();
  const allocator = (vaultAllocator as `0x${string}` | undefined) ?? ZERO;

  const { data } = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'getVaultAccounting' as const },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'totalAssets' as const },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'totalSupply' as const },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'decimals' as const },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'bufferRatioBps' as const },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'dedicatedCedant' as const },
      { address: allocator, abi: VAULT_ALLOCATOR_ABI, functionName: 'maxPortfolioConcentrationBps' as const },
      { address: allocator, abi: VAULT_ALLOCATOR_ABI, functionName: 'maxCedantConcentrationBps' as const },
      { address: allocator, abi: VAULT_ALLOCATOR_ABI, functionName: 'maxPortfolioExposure' as const },
      { address: allocator, abi: VAULT_ALLOCATOR_ABI, functionName: 'maxCedantExposure' as const },
      { address: allocator, abi: VAULT_ALLOCATOR_ABI, functionName: 'investableBase' as const, args: [vault] as const },
    ],
    query: { refetchInterval: 30_000 },
  });
  const r = (data ?? []) as Read[];
  const decimals = r[3]?.status === 'success' ? Number(r[3].result) : 0;

  const { data: priceData } = useReadContracts({
    allowFailure: true,
    contracts: [{ address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'convertToAssets' as const, args: [decimals > 0 ? 10n ** BigInt(decimals) : 0n] as const }],
    query: { enabled: decimals > 0, refetchInterval: 60_000 },
  });

  const acc = r[0]?.status === 'success' && Array.isArray(r[0].result) ? (r[0].result as readonly bigint[]) : null;
  const caps = [6, 7, 8, 9, 10].map((i) => big(r[i]));

  const configured = getProtocolSubgraphUrl() !== null;
  const indexed = useQuery({
    queryKey: ['vault-indexed', vault.toLowerCase()],
    enabled: configured,
    staleTime: 60_000,
    queryFn: async () => {
      const [vaults, navs] = await Promise.all([
        queryProtocolSubgraph<{ vaults: RawVault[] }>(VAULTS_QUERY, { n: 100 }),
        queryProtocolSubgraph<{ navPoints: RawNavPoint[] }>(NAV_SERIES_QUERY, { vault: vault.toLowerCase(), n: 500 }),
      ]);
      const row = parseVaults(vaults.data.vaults ?? []).find((v) => v.address.toLowerCase() === vault.toLowerCase());
      return { row, navs: parseNavPoints(navs.data.navPoints ?? []) };
    },
  });

  return {
    accounting: acc
      ? {
          balance: acc[0],
          unearnedPremiums: acc[1],
          pendingClaims: acc[2],
          portfolioAllocated: acc[4],
          availableBuffer: acc[5],
          capacity: acc[6],
        }
      : null,
    totalAssets: big(r[1]),
    totalSupply: big(r[2]),
    decimals,
    price: big((priceData ?? [])[0] as Read),
    bufferRatioBps: big(r[4]),
    dedicatedCedant: r[5]?.status === 'success' ? (r[5].result as `0x${string}`) : ZERO,
    caps: caps.every((c) => c !== null)
      ? {
          portfolioBps: caps[0] as bigint,
          cedantBps: caps[1] as bigint,
          portfolioAbs: caps[2] as bigint,
          cedantAbs: caps[3] as bigint,
          investableBase: caps[4] as bigint,
        }
      : null,
    indexed: indexed.data?.row
      ? {
          premiumsRecorded: indexed.data.row.premiumsRecorded,
          claimsPaid: indexed.data.row.claimsPaid,
          claimsReserved: indexed.data.row.claimsReserved,
          feesCollected: indexed.data.row.feesCollected,
        }
      : null,
    attestations: (indexed.data?.navs ?? []).map((n) => n.timestamp),
  };
}

'use client';

import { useMemo } from 'react';
import { useAccount, useReadContracts } from 'wagmi';
import { useVaultAddresses } from '@/hooks/useVaultData';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { decodePositions } from '@/lib/portfolio/positions';

/** One protocol vault seen from the connected wallet's point of view. */
export interface LpPosition {
  address: `0x${string}`;
  /** Human vault name; falls back to the share symbol, then the address. */
  name: string;
  /** nbRV shares held by the wallet in this vault. */
  shares: bigint;
  /** Shares redeemable right now within the vault's free liquidity buffer. */
  instantRedeemable: bigint;
  /** USDC the held shares are currently worth. */
  valueUsdc: bigint;
  /** True when the vault's reads reverted — state unknown, never shown as zero. */
  unreadable: boolean;
}

export interface LpPositions {
  /** Every vault the factory lists, held or not. */
  all: LpPosition[];
  /** Only the vaults where the wallet actually holds shares. */
  held: LpPosition[];
  loading: boolean;
  refetch: () => void;
}

const ZERO = '0x0000000000000000000000000000000000000000' as const;


/**
 * The connected wallet's position across every vault the factory has deployed.
 *
 * The exit screen used to show a single vault — whichever one the redemption
 * queue happened to be bound to — so an LP holding shares in any other vault
 * saw an empty balance and no explanation. Reading all vaults is what lets the
 * interface state, per vault, whether there is anything to withdraw.
 *
 * Vaults whose reads revert are marked `unreadable` rather than folded into the
 * list as a zero balance: an unknown position and an empty position are not the
 * same claim to make to someone about their money.
 */
export function useLpPositions(): LpPositions {
  const { address } = useAccount();
  const { data: vaultAddresses, isLoading: loadingVaults } = useVaultAddresses();

  const vaults = useMemo(
    () => ((vaultAddresses ?? []) as readonly `0x${string}`[]).slice(),
    [vaultAddresses],
  );
  const holder: `0x${string}` = address ?? ZERO;

  const {
    data,
    isLoading: loadingReads,
    refetch,
  } = useReadContracts({
    allowFailure: true,
    contracts: vaults.flatMap((v) => [
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'vaultName' } as const,
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'symbol' } as const,
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'balanceOf', args: [holder] } as const,
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'maxRedeem', args: [holder] } as const,
    ]),
    query: { enabled: vaults.length > 0 },
  });

  // Second read, once the balances are known: what each balance is worth, as the vault converts it.
  const balances = vaults.map((_, i) => {
    const r = data?.[i * 4 + 2];
    return r?.status === 'success' && typeof r.result === 'bigint' ? r.result : 0n;
  });
  const { data: values } = useReadContracts({
    allowFailure: true,
    contracts: vaults.map((v, i) => ({ address: v, abi: INSURANCE_VAULT_ABI, functionName: 'convertToAssets' as const, args: [balances[i]] as const })),
    query: { enabled: vaults.length > 0 && balances.some((b) => b > 0n), refetchInterval: 60_000 },
  });

  const all = useMemo<LpPosition[]>(() => {
    if (!data) return [];
    const reads = vaults.flatMap((_, i) => [...data.slice(i * 4, i * 4 + 4), values?.[i]]);
    return decodePositions(vaults, reads as Parameters<typeof decodePositions>[1]);
  }, [data, values, vaults]);

  const held = useMemo(() => all.filter((p) => p.shares > 0n), [all]);

  return {
    all,
    held,
    loading: loadingVaults || (vaults.length > 0 && loadingReads),
    refetch: () => void refetch(),
  };
}

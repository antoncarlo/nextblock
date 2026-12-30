'use client';

import { useMemo } from 'react';
import { useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { useLpPositions, type LpPosition } from '@/hooks/useLpPositions';
import { useMarketSnapshot } from '@/hooks/useMarketSnapshot';
import { linesHeld } from '@/lib/market/snapshot';
import type { Holding } from '@/lib/portfolio/figures';

export interface HeldVault {
  position: LpPosition;
  decimals: number;
  totalSupply: bigint;
  /** USDC value of one share (6 decimals); 0n while unknown. */
  price: bigint;
}

type Read = { status: 'success' | 'failure'; result?: unknown } | undefined;
const big = (r: Read) => (r?.status === 'success' && typeof r.result === 'bigint' ? r.result : 0n);

/**
 * The vaults the wallet holds, with what each share is worth and the lines each vault carries,
 * ready for the look-through. The figures of the shares are read for the vaults held; the lines
 * come from the ready copy of the Market.
 */
export function useHoldings(): { loading: boolean; vaults: HeldVault[]; holdings: Holding[] } {
  const positions = useLpPositions();
  const held = positions.held.filter((p) => !p.unreadable);
  const { vault, snapshot } = useMarketSnapshot();

  const meta = useReadContracts({
    allowFailure: true,
    contracts: held.flatMap((p) => [
      { address: p.address, abi: INSURANCE_VAULT_ABI, functionName: 'decimals' as const },
      { address: p.address, abi: INSURANCE_VAULT_ABI, functionName: 'totalSupply' as const },
    ]),
    query: { enabled: held.length > 0, refetchInterval: 60_000 },
  });
  const decimals = held.map((_, i) => {
    const r = meta.data?.[i * 2] as Read;
    return r?.status === 'success' ? Number(r.result) : 0;
  });

  const prices = useReadContracts({
    allowFailure: true,
    contracts: held.map((p, i) => ({
      address: p.address,
      abi: INSURANCE_VAULT_ABI,
      functionName: 'convertToAssets' as const,
      args: [decimals[i] > 0 ? 10n ** BigInt(decimals[i]) : 0n] as const,
    })),
    query: { enabled: held.length > 0 && decimals.every((d) => d > 0), refetchInterval: 60_000 },
  });

  return useMemo(() => {
    const vaults: HeldVault[] = held.map((position, i) => ({
      position,
      decimals: decimals[i],
      totalSupply: big(meta.data?.[i * 2 + 1] as Read),
      price: big(prices.data?.[i] as Read),
    }));
    const holdings: Holding[] = vaults.map((v) => ({
      vault: v.position.name,
      shares: v.position.shares,
      totalSupply: v.totalSupply,
      lines: linesHeld(vault(v.position.address)),
    }));
    return { loading: positions.loading, vaults, holdings };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions.loading, positions.held, snapshot, meta.data, prices.data]);
}

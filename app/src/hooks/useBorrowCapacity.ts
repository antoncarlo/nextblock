'use client';

import { useAccount, useReadContract, useReadContracts } from 'wagmi';
import { getLendingMarketAddress, LENDING_MARKET_ABI, NAV_SHARE_ORACLE_ABI } from '@/config/lending';
import { healthFactor, type HealthFactor } from '@/lib/portfolio/figures';

const ZERO = '0x0000000000000000000000000000000000000000' as const;

export interface BorrowCapacity {
  /** A market is configured and answered. */
  available: boolean;
  collateralShares: bigint;
  borrowed: bigint;
  lltvBps: bigint;
  liqLtvBps: bigint;
  /** Collateral value in USDC from the published NAV; null when no valid price is published, undefined while loading. */
  collateralValue: bigint | null | undefined;
  /** The market's own verdict; null while unknown. */
  isHealthy: boolean | null;
  hf: HealthFactor;
}

/** The wallet's position in the lending market, valued at the price the market itself uses. */
export function useBorrowCapacity(): BorrowCapacity {
  const { address } = useAccount();
  const market = getLendingMarketAddress();
  const who = address ?? ZERO;
  const enabled = !!address && !!market;
  const m = market ?? ZERO;

  const { data } = useReadContracts({
    contracts: [
      { address: m, abi: LENDING_MARKET_ABI, functionName: 'collateralOf', args: [who] },
      { address: m, abi: LENDING_MARKET_ABI, functionName: 'borrowAssetsOf', args: [who] },
      { address: m, abi: LENDING_MARKET_ABI, functionName: 'lltvBps' },
      { address: m, abi: LENDING_MARKET_ABI, functionName: 'liqLtvBps' },
      { address: m, abi: LENDING_MARKET_ABI, functionName: 'isHealthy', args: [who] },
      { address: m, abi: LENDING_MARKET_ABI, functionName: 'oracle' },
    ],
    query: { enabled, refetchInterval: 60_000 },
  });
  const ok = (i: number) => data?.[i]?.status === 'success';
  const big = (i: number) => (ok(i) && typeof data?.[i]?.result === 'bigint' ? (data[i].result as bigint) : 0n);
  const collateralShares = big(0);
  const borrowed = big(1);
  // 0n when the read failed: healthFactor then reports 'unknown', never 0.
  const liqLtvBps = big(3);
  const oracle = ok(5) ? (data?.[5]?.result as `0x${string}`) : undefined;

  const price = useReadContract({
    address: oracle ?? ZERO,
    abi: NAV_SHARE_ORACLE_ABI,
    functionName: 'tryPriceCollateralUSDC',
    args: [collateralShares],
    query: { enabled: enabled && !!oracle, refetchInterval: 60_000 },
  });
  const priced = price.data as readonly [boolean, bigint] | undefined;
  const collateralValue = price.isPending || !oracle ? undefined : priced && priced[0] ? priced[1] : null;

  return {
    available: enabled && ok(2),
    collateralShares,
    borrowed,
    lltvBps: big(2),
    liqLtvBps,
    collateralValue,
    isHealthy: ok(4) ? (data?.[4]?.result as boolean) : null,
    hf: healthFactor(collateralValue, borrowed, liqLtvBps),
  };
}

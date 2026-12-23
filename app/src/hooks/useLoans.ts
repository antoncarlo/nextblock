'use client';

import { useAccount, useReadContracts } from 'wagmi';
import { LENDING_CHAIN_ID, LENDING_MARKET_ABI, NAV_SHARE_ORACLE_ABI } from '@/config/lending';
import { useLendingMarketAddresses } from '@/hooks/useLendingMarkets';

type Address = `0x${string}`;
const ZERO = '0x0000000000000000000000000000000000000000' as const;

/** The wallet's position as a borrower in one market. */
export interface Loan {
  market: Address;
  /** The vault whose shares are the collateral. */
  vault: Address;
  collateralShares: bigint;
  borrowed: bigint;
  lltvBps: bigint;
  liqLtvBps: bigint;
  /** Collateral value in USDC from the published NAV; null when no valid price is published, undefined while loading. */
  collateralValue: bigint | null | undefined;
  /** The market's own verdict; null while unknown. */
  isHealthy: boolean | null;
}

export interface Loans {
  /** At least one market answered. */
  available: boolean;
  /** The markets where the wallet has collateral or a debt. */
  loans: Loan[];
  /** Every vault whose shares a market takes as collateral. */
  accepted: readonly Address[];
  borrowed: bigint;
  collateralShares: bigint;
  /** Null when one of the positions has no valid price, undefined while loading. */
  collateralValue: bigint | null | undefined;
}

const FIELDS = ['collateralOf', 'borrowAssetsOf', 'isHealthy', 'collateralToken', 'lltvBps', 'liqLtvBps', 'oracle'] as const;

/** The wallet's loans in every lending market, valued at the price each market itself uses. */
export function useLoans(): Loans {
  const { address } = useAccount();
  const { addresses } = useLendingMarketAddresses();
  const who = address ?? ZERO;
  const enabled = !!address && addresses.length > 0;

  const { data } = useReadContracts({
    contracts: addresses.flatMap((market) => {
      const base = { chainId: LENDING_CHAIN_ID, address: market, abi: LENDING_MARKET_ABI } as const;
      return [
        { ...base, functionName: 'collateralOf', args: [who] },
        { ...base, functionName: 'borrowAssetsOf', args: [who] },
        { ...base, functionName: 'isHealthy', args: [who] },
        { ...base, functionName: 'collateralToken' },
        { ...base, functionName: 'lltvBps' },
        { ...base, functionName: 'liqLtvBps' },
        { ...base, functionName: 'oracle' },
      ] as const;
    }),
    query: { enabled, refetchInterval: 60_000 },
  });
  const read = (i: number, field: (typeof FIELDS)[number]): unknown => {
    const r = data?.[i * FIELDS.length + FIELDS.indexOf(field)];
    return r?.status === 'success' ? r.result : undefined;
  };
  const big = (i: number, field: (typeof FIELDS)[number]) => (read(i, field) as bigint | undefined) ?? 0n;
  const answered = addresses.flatMap((market, i) => (read(i, 'collateralToken') ? [{ market, i }] : []));
  const held = answered.filter(({ i }) => big(i, 'collateralOf') > 0n || big(i, 'borrowAssetsOf') > 0n);

  const prices = useReadContracts({
    contracts: held.map(({ i }) => ({
      chainId: LENDING_CHAIN_ID,
      address: (read(i, 'oracle') as Address | undefined) ?? ZERO,
      abi: NAV_SHARE_ORACLE_ABI,
      functionName: 'tryPriceCollateralUSDC' as const,
      args: [big(i, 'collateralOf')] as const,
    })),
    query: { enabled: enabled && held.length > 0, refetchInterval: 60_000 },
  });

  const loans = held.map(({ market, i }, at): Loan => {
    const r = prices.data?.[at];
    const priced = r?.status === 'success' ? (r.result as readonly [boolean, bigint]) : undefined;
    return {
      market,
      vault: read(i, 'collateralToken') as Address,
      collateralShares: big(i, 'collateralOf'),
      borrowed: big(i, 'borrowAssetsOf'),
      lltvBps: big(i, 'lltvBps'),
      liqLtvBps: big(i, 'liqLtvBps'),
      collateralValue: r === undefined ? undefined : priced && priced[0] ? priced[1] : null,
      isHealthy: (read(i, 'isHealthy') as boolean | undefined) ?? null,
    };
  });

  const values = loans.filter((l) => l.collateralShares > 0n).map((l) => l.collateralValue);
  return {
    available: enabled && answered.length > 0,
    loans,
    accepted: answered.map(({ i }) => read(i, 'collateralToken') as Address),
    borrowed: loans.reduce((sum, l) => sum + l.borrowed, 0n),
    collateralShares: loans.reduce((sum, l) => sum + l.collateralShares, 0n),
    collateralValue: values.includes(undefined) ? undefined : values.includes(null) ? null : (values as bigint[]).reduce((sum, v) => sum + v, 0n),
  };
}

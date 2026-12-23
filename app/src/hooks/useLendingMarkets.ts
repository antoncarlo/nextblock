'use client';

import { useMemo } from 'react';
import { useReadContract, useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { BOND_RESERVE_ABI, getLendingFactoryAddress, getLendingMarketAddress, LENDING_CHAIN_ID, LENDING_MARKET_ABI, LENDING_MARKET_FACTORY_ABI } from '@/config/lending';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { bondIncomePerSecond, lendApy, type OpenBond } from '@/lib/lending/figures';

type Address = `0x${string}`;
const ZERO = '0x0000000000000000000000000000000000000000' as const;
const REFRESH = 60_000;

/** One market: the shares of one vault as collateral, USDC as the loan. */
export interface LendingMarketRow {
  market: Address;
  /** The vault whose shares are the collateral. */
  vault: Address;
  /** Null while unread. */
  name: string | null;
  paused: boolean;
  supplied: bigint;
  borrowed: bigint;
  /** USDC a loan can be paid from now. */
  available: bigint;
  /** A share of one. */
  utilization: number;
  /** What lenders earn in a year at the rates of now; null when a part of it could not be read. */
  apy: number | null;
}

/** The addresses of every open market, from the factory that made them. */
export function useLendingMarketAddresses(): { addresses: readonly Address[]; loading: boolean } {
  const factory = getLendingFactoryAddress();
  const one = getLendingMarketAddress();
  const { data, isPending } = useReadContract({
    chainId: LENDING_CHAIN_ID,
    address: factory ?? ZERO,
    abi: LENDING_MARKET_FACTORY_ABI,
    functionName: 'getMarkets',
    query: { enabled: !!factory, refetchInterval: REFRESH },
  });
  const addresses = useMemo(() => {
    const listed = (data ?? []) as readonly Address[];
    // The market named in the deployment record opens the list, also when the factory does not answer.
    return one ? [one, ...listed.filter((m) => m.toLowerCase() !== one.toLowerCase())] : [...listed];
  }, [data, one]);
  return { addresses, loading: !!factory && isPending };
}

const FIELDS = [
  'collateralToken',
  'totalSupplyAssets',
  'totalBorrowAssets',
  'cash',
  'baseRatePerSecondWad',
  'slopePerSecondWad',
  'protocolFeeBps',
  'paused',
  'bondReserve',
] as const;

/** Every lending market with the figures of the list. A market that does not answer is counted, not shown. */
export function useLendingMarkets(): { rows: LendingMarketRow[]; loading: boolean; unread: number } {
  const { addresses, loading } = useLendingMarketAddresses();
  const now = Number(useNowSeconds());

  const { data, isPending } = useReadContracts({
    contracts: addresses.flatMap((address) => FIELDS.map((functionName) => ({ chainId: LENDING_CHAIN_ID, address, abi: LENDING_MARKET_ABI, functionName }))),
    query: { enabled: addresses.length > 0, refetchInterval: REFRESH },
  });
  const read = (i: number, field: (typeof FIELDS)[number]): unknown => {
    const r = data?.[i * FIELDS.length + FIELDS.indexOf(field)];
    return r?.status === 'success' ? r.result : undefined;
  };
  const vaults = addresses.map((_, i) => (read(i, 'collateralToken') as Address | undefined) ?? ZERO);
  // Absent on a market opened before the bond book.
  const reserves = addresses.map((_, i) => (read(i, 'bondReserve') as Address | undefined) ?? ZERO);

  const names = useReadContracts({
    contracts: vaults.map((address) => ({ chainId: LENDING_CHAIN_ID, address, abi: INSURANCE_VAULT_ABI, functionName: 'vaultName' as const })),
    query: { enabled: vaults.some((v) => v !== ZERO) },
  });
  const open = useReadContracts({
    contracts: reserves.map((address) => ({ chainId: LENDING_CHAIN_ID, address, abi: BOND_RESERVE_ABI, functionName: 'openBonds' as const })),
    query: { enabled: reserves.some((r) => r !== ZERO), refetchInterval: REFRESH },
  });
  const ids = reserves.flatMap((reserve, i) => {
    const r = reserve === ZERO ? undefined : open.data?.[i];
    return r?.status === 'success' ? (r.result as readonly bigint[]).map((id) => ({ i, reserve, id })) : [];
  });
  const bonds = useReadContracts({
    contracts: ids.map(({ reserve, id }) => ({ chainId: LENDING_CHAIN_ID, address: reserve, abi: BOND_RESERVE_ABI, functionName: 'getBond' as const, args: [id] as const })),
    query: { enabled: ids.length > 0 },
  });

  /** Income of a market's bonds; null while they are not read. */
  const income = (i: number): number | null => {
    if (reserves[i] === ZERO) return 0;
    if (open.data?.[i]?.status !== 'success') return null;
    const mine = ids.flatMap((entry, at) => (entry.i === i ? [bonds.data?.[at]] : []));
    if (mine.some((r) => r?.status !== 'success')) return null;
    return bondIncomePerSecond(mine.map((r) => r?.result as unknown as OpenBond), now);
  };

  const rows = addresses.flatMap((market, i): LendingMarketRow[] => {
    const supplied = read(i, 'totalSupplyAssets') as bigint | undefined;
    const borrowed = read(i, 'totalBorrowAssets') as bigint | undefined;
    if (supplied === undefined || borrowed === undefined || vaults[i] === ZERO) return [];
    const base = read(i, 'baseRatePerSecondWad') as bigint | undefined;
    const slope = read(i, 'slopePerSecondWad') as bigint | undefined;
    const fee = read(i, 'protocolFeeBps') as bigint | undefined;
    const bondIncome = income(i);
    const name = names.data?.[i];
    return [
      {
        market,
        vault: vaults[i],
        name: name?.status === 'success' ? (name.result as string) : null,
        paused: read(i, 'paused') === true,
        supplied,
        borrowed,
        available: (read(i, 'cash') as bigint | undefined) ?? (supplied > borrowed ? supplied - borrowed : 0n),
        utilization: supplied > 0n ? Number(borrowed) / Number(supplied) : 0,
        apy:
          base === undefined || slope === undefined || fee === undefined || bondIncome === null
            ? null
            : lendApy({ supplied, borrowed, baseRatePerSecondWad: base, slopePerSecondWad: slope, protocolFeeBps: fee, bondIncome }),
      },
    ];
  });

  const waiting = loading || (addresses.length > 0 && isPending);
  return { rows, loading: waiting, unread: waiting ? 0 : addresses.length - rows.length };
}

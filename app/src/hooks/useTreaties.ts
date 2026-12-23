'use client';

import { useCallback, useMemo } from 'react';
import { useReadContract, useReadContracts } from 'wagmi';
import { erc20Abi } from 'viem';
import { CAPITAL_TERMS_ABI, INSURANCE_VAULT_ABI, STRATEGY_VAULT_ABI, TREATY_DESK_ABI } from '@/config/contracts';
import { NEXTBLOCK_ADDRESSES, NEXTBLOCK_OPTIONAL_ADDRESSES } from '@/config/generated/addressBook';
import { treatyStatus, type TreatyStatus } from '@/lib/treaty/figures';

type Addr = `0x${string}`;
type Read = { status: 'success' | 'failure'; result?: unknown } | undefined;
const ZERO = '0x0000000000000000000000000000000000000000' as const;
const USDC = NEXTBLOCK_ADDRESSES.usdc as Addr;
const big = (r: Read): bigint | null => (r?.status === 'success' && typeof r.result === 'bigint' ? r.result : null);

/** The TreatyDesk of this deployment; undefined until it is deployed, and nothing is read. */
export const TREATY_DESK: Addr | undefined = NEXTBLOCK_OPTIONAL_ADDRESSES.treatyDesk;

export interface TreatyRow {
  id: bigint;
  vault: Addr;
  portfolioId: bigint;
  target: bigint;
  deadline: bigint;
  inception: bigint;
  expiry: bigint;
  previous: bigint;
  status: TreatyStatus;
  required: bigint | null;
  missing: bigint | null;
  renewalAsked: boolean;
  /** USDC of the wallet in this raise. */
  committed: bigint;
  /** USDC of the wallet left out of this raise, to take back. */
  leftOut: bigint;
  /** Shares the wallet keeps for this year. */
  staying: bigint;
}

const PER = 8;

/** Every treaty of the desk on `vault` (or on all), newest first, with what `holder` has in it. */
export function useTreaties(vault: Addr | undefined, holder: Addr | undefined) {
  const desk = TREATY_DESK as Addr;
  const who = holder ?? ZERO;
  const count = useReadContract({
    address: desk,
    abi: TREATY_DESK_ABI,
    functionName: 'treatyCount',
    query: { enabled: Boolean(TREATY_DESK), refetchInterval: 20_000 },
  });
  const ids = useMemo(() => Array.from({ length: Number(count.data ?? 0n) }, (_, i) => BigInt(i + 1)), [count.data]);
  const batch = useReadContracts({
    allowFailure: true,
    contracts: ids.flatMap((id) => [
      { address: desk, abi: TREATY_DESK_ABI, functionName: 'getTreaty' as const, args: [id] as const },
      { address: desk, abi: TREATY_DESK_ABI, functionName: 'statusOf' as const, args: [id] as const },
      { address: desk, abi: TREATY_DESK_ABI, functionName: 'required' as const, args: [id] as const },
      { address: desk, abi: TREATY_DESK_ABI, functionName: 'missing' as const, args: [id] as const },
      { address: desk, abi: TREATY_DESK_ABI, functionName: 'renewalAsked' as const, args: [id] as const },
      { address: desk, abi: TREATY_DESK_ABI, functionName: 'commitmentOf' as const, args: [id, who] as const },
      { address: desk, abi: TREATY_DESK_ABI, functionName: 'leftOutOf' as const, args: [id, who] as const },
      { address: desk, abi: TREATY_DESK_ABI, functionName: 'stayOf' as const, args: [id, who] as const },
    ]),
    query: { enabled: ids.length > 0, refetchInterval: 20_000 },
  });
  const rows = useMemo(() => {
    const r = (batch.data ?? []) as Read[];
    const out: TreatyRow[] = [];
    ids.forEach((id, i) => {
      const at = (k: number) => r[i * PER + k];
      const t = at(0)?.status === 'success' ? (at(0)!.result as Omit<TreatyRow, 'id'>) : null;
      if (!t || (vault && t.vault.toLowerCase() !== vault.toLowerCase())) return;
      out.push({
        id,
        vault: t.vault,
        portfolioId: t.portfolioId,
        target: t.target,
        deadline: BigInt(t.deadline),
        inception: BigInt(t.inception),
        expiry: BigInt(t.expiry),
        previous: t.previous,
        status: treatyStatus(at(1)?.result),
        required: big(at(2)),
        missing: big(at(3)),
        renewalAsked: at(4)?.result === true,
        committed: big(at(5)) ?? 0n,
        leftOut: big(at(6)) ?? 0n,
        staying: big(at(7)) ?? 0n,
      });
    });
    return out.reverse();
  }, [batch.data, ids, vault]);
  const refetch = useCallback(() => {
    void count.refetch();
    void batch.refetch();
  }, [count, batch]);
  return { rows, isLoading: Boolean(TREATY_DESK) && (count.isLoading || (ids.length > 0 && batch.isLoading)), failed: count.isError || batch.isError, refetch };
}

/** What a wallet needs to act on the treaties of a vault. */
export function useTreatyWallet(vault: Addr, user: Addr | undefined) {
  const me = user ?? ZERO;
  const desk = TREATY_DESK ?? ZERO;
  const q = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: USDC, abi: erc20Abi, functionName: 'balanceOf' as const, args: [me] as const },
      { address: USDC, abi: erc20Abi, functionName: 'allowance' as const, args: [me, desk] as const },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'balanceOf' as const, args: [me] as const },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'dedicatedCedant' as const },
      { address: desk, abi: TREATY_DESK_ABI, functionName: 'renewalNotice' as const },
    ],
    query: { enabled: Boolean(TREATY_DESK), refetchInterval: 20_000 },
  });
  const r = (q.data ?? []) as Read[];
  const company = r[3]?.status === 'success' ? (r[3].result as Addr) : null;
  return {
    usdc: big(r[0]) ?? 0n,
    allowance: big(r[1]) ?? 0n,
    shares: big(r[2]) ?? 0n,
    isCompany: Boolean(user && company && company.toLowerCase() === user.toLowerCase()),
    notice: r[4]?.status === 'success' ? BigInt(r[4].result as bigint | number) : null,
    refetch: () => void q.refetch(),
  };
}

// `refresh` brings a position up to date and returns it. Read with a call that is not sent.
const REFRESH_ABI = [
  {
    type: 'function',
    name: 'refresh',
    stateMutability: 'view',
    inputs: [{ name: 'positionId', type: 'uint256' }],
    outputs: [
      { name: 'worth', type: 'uint256' },
      { name: 'unlock', type: 'uint64' },
      { name: 'waiting', type: 'bool' },
    ],
  },
] as const;

export interface TermsPosition {
  id: bigint;
  worth: bigint;
  unlock: bigint;
  waiting: boolean;
  renew: boolean;
}

/** The terms contract of a strategy: null when it has none, undefined until read. */
export function useCapitalTermsAddress(strategy: Addr | undefined): Addr | null | undefined {
  const q = useReadContract({
    address: strategy,
    abi: STRATEGY_VAULT_ABI,
    functionName: 'capitalTerms',
    query: { enabled: Boolean(strategy && TREATY_DESK), retry: false },
  });
  if (!TREATY_DESK || q.isError) return null;
  if (q.data === undefined) return undefined;
  return q.data === ZERO ? null : (q.data as Addr);
}

/** The terms a strategy offers and what the wallet has on them. */
export function useCapitalTerms(strategy: Addr, terms: Addr, user: Addr | undefined) {
  const me = user ?? ZERO;
  const first = useReadContracts({
    allowFailure: true,
    contracts: [
      ...[0n, 1n, 2n, 3n, 4n].map((i) => ({ address: terms, abi: CAPITAL_TERMS_ABI, functionName: 'durations' as const, args: [i] as const })),
      ...[0n, 1n, 2n, 3n, 4n].map((i) => ({ address: terms, abi: CAPITAL_TERMS_ABI, functionName: 'weights' as const, args: [i] as const })),
      { address: terms, abi: CAPITAL_TERMS_ABI, functionName: 'maxWait' as const },
      { address: terms, abi: CAPITAL_TERMS_ABI, functionName: 'positionsOf' as const, args: [me] as const },
      { address: strategy, abi: STRATEGY_VAULT_ABI, functionName: 'maxDeposit' as const, args: [terms] as const },
      { address: strategy, abi: STRATEGY_VAULT_ABI, functionName: 'maxWithdraw' as const, args: [terms] as const },
      { address: USDC, abi: erc20Abi, functionName: 'balanceOf' as const, args: [me] as const },
      { address: USDC, abi: erc20Abi, functionName: 'allowance' as const, args: [me, terms] as const },
    ],
    query: { refetchInterval: 20_000 },
  });
  const r = useMemo(() => (first.data ?? []) as Read[], [first.data]);
  const ids = useMemo(() => (r[11]?.status === 'success' ? (r[11].result as readonly bigint[]) : []), [r]);
  const second = useReadContracts({
    allowFailure: true,
    contracts: ids.flatMap((id) => [
      { address: terms, abi: REFRESH_ABI, functionName: 'refresh' as const, args: [id] as const },
      { address: terms, abi: CAPITAL_TERMS_ABI, functionName: 'getPosition' as const, args: [id] as const },
    ]),
    query: { enabled: ids.length > 0, refetchInterval: 20_000 },
  });
  const r2 = (second.data ?? []) as Read[];
  const positions: TermsPosition[] = [];
  let unread = 0;
  ids.forEach((id, i) => {
    const now = r2[i * 2];
    const rec = r2[i * 2 + 1];
    if (now?.status !== 'success' || rec?.status !== 'success') {
      if (second.data) unread += 1;
      return;
    }
    const [worth, unlock, waiting] = now.result as readonly [bigint, bigint, boolean];
    // A position emptied by a withdrawal stays on record with nothing in it.
    if (worth === 0n) return;
    positions.push({ id, worth, unlock: BigInt(unlock), waiting, renew: (rec.result as { renew: boolean }).renew });
  });
  const seconds = (x: Read) => (x?.status === 'success' ? BigInt(x.result as bigint | number) : null);
  return {
    options: [0, 1, 2, 3, 4].map((i) => ({ term: i, duration: seconds(r[i]), weight: seconds(r[i + 5]) })),
    maxWait: seconds(r[10]),
    room: big(r[12]) ?? 0n,
    cash: big(r[13]) ?? 0n,
    usdc: big(r[14]) ?? 0n,
    allowance: big(r[15]) ?? 0n,
    positions,
    unread,
    isLoading: first.isLoading || (ids.length > 0 && second.isLoading),
    refetch: () => {
      void first.refetch();
      void second.refetch();
    },
  };
}

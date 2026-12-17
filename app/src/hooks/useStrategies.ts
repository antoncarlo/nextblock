'use client';

import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { verifiedFigures, type SheetFigures } from '@/lib/strategy/sheet';
import { useReadContract, useReadContracts, useWriteContract } from 'wagmi';
import { erc20Abi, keccak256, toBytes } from 'viem';
import {
  COMPLIANCE_REGISTRY_ABI,
  INSURANCE_VAULT_ABI,
  PROTOCOL_ROLES_ABI,
  STRATEGY_FACTORY_ABI,
  STRATEGY_VAULT_ABI,
  VAULT_FACTORY_ABI,
} from '@/config/contracts';
import { NEXTBLOCK_ADDRESSES, NEXTBLOCK_OPTIONAL_ADDRESSES } from '@/config/generated/addressBook';
import { decodeMandate, statusFromIndex, type StrategyRow } from '@/lib/strategy/figures';
import { useTxOutcome } from './useTxOutcome';
import { useNowSeconds } from './useNowSeconds';

type Addr = `0x${string}`;
type Read = { status: 'success' | 'failure'; result?: unknown } | undefined;
const ok = (r: Read) => r?.status === 'success';
const big = (r: Read): bigint | null => (ok(r) && typeof r!.result === 'bigint' ? (r!.result as bigint) : null);
const ZERO_HASH = '0x0000000000000000000000000000000000000000000000000000000000000000';
const ZERO_ADDR = '0x0000000000000000000000000000000000000000' as const;

/** The StrategyFactory of this deployment; undefined until it is deployed. */
export const STRATEGY_FACTORY: Addr | undefined = NEXTBLOCK_OPTIONAL_ADDRESSES.strategyFactory;

/** Reads per strategy in the list batch, decoded in this order. */
const PER = 12;

function reads(s: Addr) {
  return [
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'name' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'symbol' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'syndicate' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'status' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'mandate' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'totalAssets' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'idleAssets' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'totalSupply' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'heldVaults' as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'fundingDeadline' as const },
    { address: STRATEGY_FACTORY as Addr, abi: STRATEGY_FACTORY_ABI, functionName: 'simulationReport' as const, args: [s] as const },
    { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'exitsHeld' as const, args: [] as const },
  ];
}

function decode(s: Addr, r: Read[], i: number): StrategyRow {
  const at = (k: number) => r[i * PER + k];
  const report = at(10);
  return {
    address: s,
    name: ok(at(0)) ? (at(0)!.result as string) : null,
    symbol: ok(at(1)) ? (at(1)!.result as string) : null,
    syndicate: ok(at(2)) ? (at(2)!.result as Addr) : null,
    status: ok(at(3)) ? statusFromIndex(at(3)!.result) : 'unknown',
    mandate: ok(at(4)) ? decodeMandate(at(4)!.result) : null,
    nav: big(at(5)),
    idle: big(at(6)),
    supply: big(at(7)),
    heldVaults: ok(at(8)) ? (at(8)!.result as readonly Addr[]) : null,
    fundingDeadline: big(at(9)),
    simulationAttested: ok(report) ? report!.result !== ZERO_HASH : null,
    exitsHeld: ok(at(11)) ? at(11)!.result === true : null,
  };
}

/**
 * Every strategy of the factory, read in one batch. Before the factory is deployed it says
 * so (deployed: false) and reads nothing.
 */
export function useStrategies(): { deployed: boolean; rows: StrategyRow[]; isLoading: boolean; failed: boolean } {
  const list = useReadContract({
    address: STRATEGY_FACTORY,
    abi: STRATEGY_FACTORY_ABI,
    functionName: 'getStrategies',
    query: { enabled: Boolean(STRATEGY_FACTORY), refetchInterval: 30_000 },
  });
  const addrs = useMemo(() => (list.data ?? []) as readonly Addr[], [list.data]);
  const batch = useReadContracts({
    allowFailure: true,
    contracts: addrs.flatMap(reads),
    query: { enabled: addrs.length > 0, refetchInterval: 30_000 },
  });
  // No row before its reads land: a list of unread strategies would show wrong counts
  // ("8 strategies", "0 live") for the second it takes.
  const rows = useMemo(() => {
    if (!batch.data) return [];
    const r = batch.data as Read[];
    return addrs.map((s, i) => decode(s, r, i));
  }, [addrs, batch.data]);
  return {
    deployed: Boolean(STRATEGY_FACTORY),
    rows,
    isLoading: Boolean(STRATEGY_FACTORY) && (list.isLoading || (addrs.length > 0 && batch.isLoading)),
    failed: list.isError,
  };
}

export interface StrategyHolding {
  row: StrategyRow;
  shares: bigint;
  /** What the shares are worth at the strategy's price (convertToAssets). */
  value: bigint | null;
  decimals: number;
}

/** The strategies (nbST) a wallet holds, valued at each strategy's own price. */
export function useStrategyHoldings(user: Addr | undefined): { holdings: StrategyHolding[]; total: bigint; loading: boolean } {
  const { rows, isLoading } = useStrategies();
  const bal = useReadContracts({
    allowFailure: true,
    contracts: rows.flatMap((r) => [
      { address: r.address, abi: STRATEGY_VAULT_ABI, functionName: 'balanceOf' as const, args: [user ?? ZERO_ADDR] as const },
      { address: r.address, abi: STRATEGY_VAULT_ABI, functionName: 'decimals' as const },
    ]),
    query: { enabled: Boolean(user) && rows.length > 0, refetchInterval: 30_000 },
  });
  const held = useMemo(() => {
    const d = (bal.data ?? []) as Read[];
    return rows
      .map((row, i) => ({ row, shares: big(d[i * 2]) ?? 0n, decimals: ok(d[i * 2 + 1]) ? Number(d[i * 2 + 1]!.result) : 0 }))
      .filter((h) => h.shares > 0n);
  }, [rows, bal.data]);
  const val = useReadContracts({
    allowFailure: true,
    contracts: held.map((h) => ({ address: h.row.address, abi: STRATEGY_VAULT_ABI, functionName: 'convertToAssets' as const, args: [h.shares] as const })),
    query: { enabled: held.length > 0, refetchInterval: 30_000 },
  });
  const holdings = useMemo(
    () => held.map((h, i) => ({ ...h, value: big((val.data ?? [])[i] as Read) })),
    [held, val.data],
  );
  return {
    holdings,
    total: holdings.reduce((s, h) => s + (h.value ?? 0n), 0n),
    loading: isLoading || (Boolean(user) && rows.length > 0 && bal.isLoading) || (held.length > 0 && val.isLoading),
  };
}

export interface HeldPosition {
  vault: Addr;
  name: string | null;
  value: bigint | null;
  shares: bigint | null;
  requestOpen: boolean | null;
  queue: Addr | null;
  epochId: bigint | null;
  /** the vault is paused or has a claim undecided */
  vaultHeld: boolean | null;
}

export interface StrategyDetail {
  row: StrategyRow | null;
  positions: HeldPosition[];
  wiring: { whitelisted: boolean | null; kycValid: boolean | null; queueBound: boolean | null; exitQueue: Addr | null };
  user: {
    shares: bigint | null;
    assets: bigint | null;
    maxWithdraw: bigint | null;
    maxDeposit: bigint | null;
    usdc: bigint | null;
    allowance: bigint | null;
    /** USDC the wallet can put in now, at once or waiting on a claim (null on strategies of the first code). */
    depositRoom: bigint | null;
    /** True while money put in waits for a claim on a held vault to be decided. */
    depositsWait: boolean | null;
    /** USDC of this wallet waiting for nbST. */
    pending: bigint | null;
  };
  lockedProfit: bigint | null;
  isLoading: boolean;
  refetch: () => void;
}

/** One strategy, its positions, its governance wiring and what the connected wallet holds. */
export function useStrategy(strategy: Addr | undefined, user: Addr | undefined): StrategyDetail {
  const s = strategy as Addr;
  const registry = NEXTBLOCK_ADDRESSES.complianceRegistry as Addr;
  const usdc = NEXTBLOCK_ADDRESSES.usdc as Addr;
  const me = (user ?? '0x0000000000000000000000000000000000000000') as Addr;
  const first = useReadContracts({
    allowFailure: true,
    contracts: [
      ...reads(s),
      { address: registry, abi: COMPLIANCE_REGISTRY_ABI, functionName: 'whitelisted' as const, args: [s] as const },
      { address: registry, abi: COMPLIANCE_REGISTRY_ABI, functionName: 'kycExpiry' as const, args: [s] as const },
      { address: registry, abi: COMPLIANCE_REGISTRY_ABI, functionName: 'exitQueue' as const, args: [s] as const },
      { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'balanceOf' as const, args: [me] as const },
      { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'maxWithdraw' as const, args: [me] as const },
      { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'maxDeposit' as const, args: [me] as const },
      { address: usdc, abi: erc20Abi, functionName: 'balanceOf' as const, args: [me] as const },
      { address: usdc, abi: erc20Abi, functionName: 'allowance' as const, args: [me, s] as const },
      { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'lockedProfit' as const },
      { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'depositRoom' as const, args: [me] as const },
      { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'depositsWait' as const },
      { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'pendingDeposit' as const, args: [me] as const },
    ],
    query: { enabled: Boolean(strategy && STRATEGY_FACTORY), refetchInterval: 20_000 },
  });
  const r = useMemo(() => (first.data ?? []) as Read[], [first.data]);
  const now = useNowSeconds();
  const row = r.length > 0 ? decode(s, r, 0) : null;
  const held = row?.heldVaults ?? [];
  const second = useReadContracts({
    allowFailure: true,
    contracts: [
      ...held.flatMap((v) => [
        { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'positionValue' as const, args: [v] as const },
        { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'positions' as const, args: [v] as const },
        { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'getVaultInfo' as const },
        { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'balanceOf' as const, args: [s] as const },
        { address: registry, abi: COMPLIANCE_REGISTRY_ABI, functionName: 'vaultPaused' as const, args: [v] as const },
      ]),
      { address: s, abi: STRATEGY_VAULT_ABI, functionName: 'convertToAssets' as const, args: [big(r[PER + 3]) ?? 0n] as const },
    ],
    query: { enabled: r.length > 0, refetchInterval: 20_000 },
  });
  const r2 = useMemo(() => (second.data ?? []) as Read[], [second.data]);
  const positions: HeldPosition[] = held.map((v, i) => {
    const at = (k: number) => r2[i * 5 + k];
    const pos = ok(at(1)) ? (at(1)!.result as readonly [boolean, Addr, bigint, boolean]) : null;
    return {
      vault: v,
      value: big(at(0)),
      // The vault's display name (the first field of getVaultInfo), not its token name.
      name: ok(at(2)) ? String((at(2)!.result as readonly unknown[])[0]) : null,
      shares: big(at(3)),
      requestOpen: pos ? pos[3] : null,
      queue: pos ? pos[1] : null,
      epochId: pos ? pos[2] : null,
      vaultHeld: ok(at(4)) ? at(4)!.result === true : null,
    };
  });
  const kyc = big(r[PER + 1]);
  const exitQueue = ok(r[PER + 2]) ? (r[PER + 2]!.result as Addr) : null;
  const refetch = useCallback(() => {
    void first.refetch();
    void second.refetch();
  }, [first, second]);
  return {
    row,
    positions,
    wiring: {
      whitelisted: ok(r[PER]) ? r[PER]!.result === true : null,
      // Zero until the clock is known on the client: not read yet, not expired.
      kycValid: kyc === null || now === 0n ? null : kyc >= now,
      queueBound: exitQueue === null ? null : !/^0x0{40}$/i.test(exitQueue),
      exitQueue,
    },
    user: {
      shares: big(r[PER + 3]),
      assets: big(r2[held.length * 5]),
      maxWithdraw: big(r[PER + 4]),
      maxDeposit: big(r[PER + 5]),
      usdc: big(r[PER + 6]),
      allowance: big(r[PER + 7]),
      depositRoom: big(r[PER + 9]),
      depositsWait: ok(r[PER + 10]) ? r[PER + 10]!.result === true : null,
      pending: big(r[PER + 11]),
    },
    lockedProfit: big(r[PER + 8]),
    isLoading: first.isLoading,
    refetch,
  };
}

/**
 * The modelled figures of a strategy, from its published sheet, only when the sheet's
 * bytes hash to the mandate's sheetHash. Null when there is no sheet, or it does not match.
 */
export function useStrategySheet(strategy: Addr | undefined, sheetHash: string | undefined): SheetFigures | null {
  const q = useQuery({
    queryKey: ['strategy-sheet', strategy?.toLowerCase(), sheetHash],
    enabled: Boolean(strategy && sheetHash),
    staleTime: Infinity,
    queryFn: async () => {
      const r = await fetch(`/strategy-sheets/${strategy!.toLowerCase()}.json`);
      if (!r.ok) return null;
      return verifiedFigures(await r.text(), sheetHash!);
    },
  });
  return q.data ?? null;
}

/** The role that creates strategies and vaults. */
export const CURATOR_ROLE = keccak256(toBytes('UNDERWRITING_CURATOR_ROLE'));

/** Whether `user` holds UNDERWRITING_CURATOR_ROLE; null until read. */
export function useIsCurator(user: Addr | undefined): boolean | null {
  const q = useReadContract({
    address: NEXTBLOCK_ADDRESSES.protocolRoles as Addr,
    abi: PROTOCOL_ROLES_ABI,
    functionName: 'hasRole',
    args: [CURATOR_ROLE, user ?? '0x0000000000000000000000000000000000000000'],
    query: { enabled: Boolean(user) },
  });
  return q.data === undefined ? null : q.data === true;
}

/** The vaults of the VaultFactory, for the syndicate's pipeline. */
export function useFactoryVaults(): { vaults: readonly Addr[]; isLoading: boolean } {
  const q = useReadContract({
    address: NEXTBLOCK_ADDRESSES.vaultFactory as Addr,
    abi: VAULT_FACTORY_ABI,
    functionName: 'getVaults',
    query: { refetchInterval: 60_000 },
  });
  return { vaults: (q.data ?? []) as readonly Addr[], isLoading: q.isLoading };
}

/**
 * One write with its outcome read from the receipt: confirmed means the chain executed it
 * and it succeeded, never just that a receipt arrived.
 */
export function useStrategyWrite() {
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const outcome = useTxOutcome(hash);
  return { writeContract, hash, isPending, error, reset, ...outcome };
}

'use client';

import { useMemo } from 'react';
import { useReadContracts } from 'wagmi';
import { CLAIM_MANAGER_ABI, COMPLIANCE_REGISTRY_ABI, INSURANCE_VAULT_ABI } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { useAllPortfolios } from '@/hooks/usePortfolioRegistry';
import { decodeMarketRow, type MarketRow } from '@/lib/market/figures';

const ZERO = '0x0000000000000000000000000000000000000000' as const;
/** Reads per vault in the first batch, decoded in this order. */
const PER_VAULT = 7;

type Read = { status: 'success' | 'failure'; result?: unknown } | undefined;
const ok = (r: Read) => r?.status === 'success';
const big = (r: Read): bigint | null => (ok(r) && typeof r!.result === 'bigint' ? (r!.result as bigint) : null);

/**
 * Every vault of the Market, read in two batches: what each vault says about itself, then
 * its pause flag on the compliance registry and its line on each portfolio it has
 * allocated to. The table needs all rows at once, to filter and group them.
 *
 * A read that fails leaves the figure null ("not read"), never zero.
 */
export function useMarketVaults(addresses: readonly `0x${string}`[] | undefined): {
  rows: MarketRow[];
  isLoading: boolean;
} {
  const vaults = useMemo(() => addresses ?? [], [addresses]);
  const { portfolios } = useAllPortfolios();
  const { claimManager } = useAddresses();
  const now = Number(useNowSeconds());

  const first = useReadContracts({
    allowFailure: true,
    contracts: vaults.flatMap((v) => [
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'getVaultInfo' as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'getVaultAccounting' as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'isAwaitingCuration' as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'dedicatedCedant' as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'complianceRegistry' as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'getAllocatedPortfolios' as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'entryAssets' as const },
    ]),
    query: { enabled: vaults.length > 0, refetchInterval: 30_000 },
  });
  const r1 = useMemo(() => (first.data ?? []) as Read[], [first.data]);

  // Second batch: one pause flag per vault, then one line read per allocated portfolio.
  const plan = useMemo(() => {
    const pauses: { vault: `0x${string}`; registry: `0x${string}` | null }[] = [];
    const lines: { vault: `0x${string}`; id: bigint }[] = [];
    vaults.forEach((v, i) => {
      const reg = r1[i * PER_VAULT + 4];
      pauses.push({ vault: v, registry: ok(reg) ? (reg!.result as `0x${string}`) : null });
      const ids = r1[i * PER_VAULT + 5];
      if (ok(ids)) for (const id of ids!.result as readonly bigint[]) lines.push({ vault: v, id });
    });
    return { pauses, lines };
  }, [vaults, r1]);

  const second = useReadContracts({
    allowFailure: true,
    contracts: [
      ...plan.pauses.map((p) => ({
        address: p.registry ?? ZERO,
        abi: COMPLIANCE_REGISTRY_ABI,
        functionName: 'vaultPaused' as const,
        args: [p.vault] as const,
      })),
      ...plan.lines.map((l) => ({
        address: l.vault,
        abi: INSURANCE_VAULT_ABI,
        functionName: 'portfolioAllocation' as const,
        args: [l.id] as const,
      })),
      // The premium each vault received for each portfolio, then how its claims are decided.
      ...plan.lines.map((l) => ({
        address: l.vault,
        abi: INSURANCE_VAULT_ABI,
        functionName: 'portfolioPremium' as const,
        args: [l.id] as const,
      })),
      ...plan.lines.map((l) => ({
        address: claimManager,
        abi: CLAIM_MANAGER_ABI,
        functionName: 'parametricEligible' as const,
        args: [l.id] as const,
      })),
    ],
    query: { enabled: first.isSuccess && plan.pauses.some((p) => p.registry !== null), refetchInterval: 30_000 },
  });
  const r2 = useMemo(() => (second.data ?? []) as Read[], [second.data]);

  const rows = useMemo<MarketRow[]>(() => {
    const descriptors = new Map(
      portfolios.map((p) => [
        p.portfolioId,
        { lineOfBusiness: p.lineOfBusiness, jurisdiction: p.jurisdiction, inception: Number(p.inceptionTime), expiry: Number(p.expiryTime) },
      ]),
    );
    return vaults.map((v, i) => {
      const at = (k: number) => r1[i * PER_VAULT + k];
      const pause = plan.pauses[i]?.registry ? r2[i] : undefined;
      const lineAmounts = new Map<bigint, bigint | null>();
      const premiums = new Map<bigint, bigint | null>();
      const parametric = new Map<bigint, boolean | null>();
      const n = plan.lines.length;
      plan.lines.forEach((l, j) => {
        if (l.vault !== v) return;
        lineAmounts.set(l.id, big(r2[plan.pauses.length + j]));
        premiums.set(l.id, big(r2[plan.pauses.length + n + j]));
        const flag = r2[plan.pauses.length + 2 * n + j];
        parametric.set(l.id, ok(flag) ? flag!.result === true : null);
      });
      return decodeMarketRow({
        address: v,
        info: ok(at(0)) ? (at(0)!.result as readonly unknown[]) : null,
        accounting: ok(at(1)) ? (at(1)!.result as readonly bigint[]) : null,
        awaitingCuration: ok(at(2)) ? at(2)!.result === true : null,
        dedicatedCedant: ok(at(3)) ? (at(3)!.result as `0x${string}`) : null,
        allocated: ok(at(5)) ? (at(5)!.result as readonly bigint[]) : null,
        entry: big(at(6)),
        paused: ok(pause) ? pause!.result === true : null,
        lineAmounts,
        premiums,
        parametric,
        now,
        portfolios: descriptors,
      });
    });
  }, [vaults, r1, r2, plan, portfolios, now]);

  return { rows, isLoading: vaults.length > 0 && (first.isLoading || (first.isSuccess && second.isLoading)) };
}

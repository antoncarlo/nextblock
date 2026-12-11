'use client';

import { useMemo } from 'react';
import { useReadContracts } from 'wagmi';
import { COMPLIANCE_REGISTRY_ABI, INSURANCE_VAULT_ABI } from '@/config/contracts';
import { useAllPortfolios } from '@/hooks/usePortfolioRegistry';
import { vaultStatus, type MarketRow } from '@/lib/market/figures';

const ZERO = '0x0000000000000000000000000000000000000000' as const;
/** Reads per vault in the first batch, decoded in this order. */
const PER_VAULT = 6;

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

  const first = useReadContracts({
    allowFailure: true,
    contracts: vaults.flatMap((v) => [
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'getVaultInfo' as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'getVaultAccounting' as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'isAwaitingCuration' as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'dedicatedCedant' as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'complianceRegistry' as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: 'getAllocatedPortfolios' as const },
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
    ],
    query: { enabled: first.isSuccess && plan.pauses.some((p) => p.registry !== null), refetchInterval: 30_000 },
  });
  const r2 = useMemo(() => (second.data ?? []) as Read[], [second.data]);

  const rows = useMemo<MarketRow[]>(() => {
    const byId = new Map(portfolios.map((p) => [p.portfolioId, p]));
    return vaults.map((v, i) => {
      const info = r1[i * PER_VAULT];
      const acc = r1[i * PER_VAULT + 1];
      const awaiting = r1[i * PER_VAULT + 2];
      const dedicated = r1[i * PER_VAULT + 3];
      const pause = plan.pauses[i]?.registry ? r2[i] : undefined;

      const infoT = ok(info) ? (info!.result as readonly unknown[]) : null;
      const accT = ok(acc) ? (acc!.result as readonly bigint[]) : null;

      // Lines this vault still holds: an allocation above zero.
      let held: number | null = ok(r1[i * PER_VAULT + 5]) ? 0 : null;
      const lob: string[] = [];
      const geo: string[] = [];
      plan.lines.forEach((l, j) => {
        if (l.vault !== v) return;
        const amount = big(r2[plan.pauses.length + j]);
        if (amount === null) {
          held = null;
          return;
        }
        if (amount === 0n) return;
        if (held !== null) held += 1;
        const p = byId.get(l.id);
        if (p) {
          lob.push(p.lineOfBusiness);
          geo.push(p.jurisdiction);
        }
      });

      return {
        address: v,
        name: infoT ? String(infoT[0]) : '',
        status: vaultStatus({
          paused: ok(pause) ? pause!.result === true : null,
          awaitingCuration: ok(awaiting) ? awaiting!.result === true : null,
        }),
        tvl: infoT ? (infoT[2] as bigint) : null,
        cap: accT ? accT[7] : null,
        freeBuffer: accT ? accT[5] : null,
        bufferBps: infoT ? (infoT[5] as bigint) : null,
        lines: [...new Set(lob)],
        jurisdictions: [...new Set(geo)],
        portfolios: held,
        manager: infoT ? (infoT[1] as `0x${string}`) : ZERO,
        dedicatedCedant: ok(dedicated) ? (dedicated!.result as `0x${string}`) : ZERO,
      };
    });
  }, [vaults, r1, r2, plan, portfolios]);

  return { rows, isLoading: vaults.length > 0 && (first.isLoading || (first.isSuccess && second.isLoading)) };
}

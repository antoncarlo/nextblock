'use client';

import { useMemo } from 'react';
import { useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI, STRATEGY_VAULT_ABI } from '@/config/contracts';
import { REDEMPTION_QUEUE_ABI } from '@/config/redemption';
import { useAllPortfolios } from '@/hooks/usePortfolioRegistry';
import { useStrategyHoldings } from '@/hooks/useStrategies';
import { throughStrategy, type Holding, type StrategyVaultPosition } from '@/lib/portfolio/figures';

type Addr = `0x${string}`;
type Read = { status: 'success' | 'failure'; result?: unknown } | undefined;
const ZERO: Addr = '0x0000000000000000000000000000000000000000';
const ok = (r: Read) => r?.status === 'success';
const big = (r: Read): bigint => (ok(r) && typeof r!.result === 'bigint' ? (r!.result as bigint) : 0n);

/**
 * What the wallet is exposed to through the strategies it holds (nbST), as holdings the
 * look-through reads next to the vaults held directly. Read from the chain: the strategy's
 * nbRV in each vault it holds, including shares lodged in that vault's queue, and each
 * vault's lines. A pair whose reads fail is left out rather than counted as zero exposure.
 */
export function useStrategyLookThrough(user: Addr | undefined): { holdings: Holding[]; loading: boolean; strategies: number } {
  const { holdings: held, loading: heldLoading } = useStrategyHoldings(user);
  const { portfolios } = useAllPortfolios();

  const pairs = useMemo(
    () => held.flatMap((h) => (h.row.heldVaults ?? []).map((v) => ({ strategy: h.row.address, vault: v }))),
    [held],
  );

  const first = useReadContracts({
    allowFailure: true,
    contracts: pairs.flatMap((p) => [
      { address: p.vault, abi: INSURANCE_VAULT_ABI, functionName: 'balanceOf' as const, args: [p.strategy] as const },
      { address: p.vault, abi: INSURANCE_VAULT_ABI, functionName: 'totalSupply' as const },
      { address: p.vault, abi: INSURANCE_VAULT_ABI, functionName: 'name' as const },
      { address: p.strategy, abi: STRATEGY_VAULT_ABI, functionName: 'positions' as const, args: [p.vault] as const },
    ]),
    query: { enabled: pairs.length > 0, refetchInterval: 60_000 },
  });
  const r1 = (first.data ?? []) as Read[];
  const pos = pairs.map((_, i) => {
    const t = ok(r1[i * 4 + 3]) ? (r1[i * 4 + 3]!.result as readonly unknown[]) : null;
    return t ? { queue: t[1] as Addr, epochId: t[2] as bigint, requestOpen: t[3] === true } : null;
  });

  const second = useReadContracts({
    allowFailure: true,
    contracts: pairs.flatMap((p, i) => {
      const q = pos[i]?.requestOpen ? pos[i]!.queue : ZERO;
      const e = pos[i]?.epochId ?? 0n;
      return [
        { address: q, abi: REDEMPTION_QUEUE_ABI, functionName: 'epochs' as const, args: [e] as const },
        { address: q, abi: REDEMPTION_QUEUE_ABI, functionName: 'sharesRequested' as const, args: [e, p.strategy] as const },
        { address: q, abi: REDEMPTION_QUEUE_ABI, functionName: 'previewClaim' as const, args: [e, p.strategy] as const },
      ];
    }),
    query: { enabled: pos.some((p) => p?.requestOpen), refetchInterval: 60_000 },
  });
  const r2 = (second.data ?? []) as Read[];

  const vaults = useMemo(() => [...new Set(pairs.map((p) => p.vault.toLowerCase()))] as Addr[], [pairs]);
  const lineReads = useReadContracts({
    allowFailure: true,
    contracts: vaults.flatMap((v) =>
      portfolios.map((pf) => ({ address: v, abi: INSURANCE_VAULT_ABI, functionName: 'portfolioAllocation' as const, args: [pf.portfolioId] as const })),
    ),
    query: { enabled: vaults.length > 0 && portfolios.length > 0, refetchInterval: 60_000 },
  });

  return useMemo(() => {
    const linesOf = (v: Addr): Holding['lines'] => {
      const i = vaults.indexOf(v.toLowerCase() as Addr);
      return portfolios
        .map((pf, j) => ({
          line: big((lineReads.data ?? [])[i * portfolios.length + j] as Read),
          lineOfBusiness: pf.lineOfBusiness,
          jurisdiction: pf.jurisdiction,
          cedant: pf.cedant,
        }))
        .filter((l) => l.line > 0n);
    };
    const out: Holding[] = [];
    for (const h of held) {
      const positions: StrategyVaultPosition[] = [];
      pairs.forEach((p, i) => {
        if (p.strategy !== h.row.address) return;
        const at = (k: number) => r1[i * 4 + k];
        if (!ok(at(0)) || !ok(at(1)) || !pos[i]) return;
        const open = pos[i]!.requestOpen;
        const epoch = open && ok(r2[i * 3]) ? (r2[i * 3]!.result as readonly unknown[]) : null;
        if (open && !epoch) return;
        const preview = open && ok(r2[i * 3 + 2]) ? (r2[i * 3 + 2]!.result as readonly bigint[]) : null;
        positions.push({
          vaultName: ok(at(2)) ? String(at(2)!.result) : p.vault,
          balance: big(at(0)),
          requestOpen: open,
          settled: epoch ? epoch[4] === true : false,
          requested: open ? big(r2[i * 3 + 1]) : 0n,
          returned: preview ? preview[1] : 0n,
          vaultSupply: big(at(1)),
          lines: linesOf(p.vault),
        });
      });
      out.push(...throughStrategy(h.shares, h.row.supply ?? 0n, h.row.name ?? 'strategy', positions));
    }
    const loading = heldLoading || (pairs.length > 0 && (first.isLoading || lineReads.isLoading));
    return { holdings: out, loading, strategies: held.length };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held, pairs, first.data, second.data, lineReads.data, portfolios, vaults, heldLoading]);
}

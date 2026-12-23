'use client';

import { useMemo } from 'react';
import { useReadContract, useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI, VAULT_ALLOCATOR_ABI } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import { useAllPortfolios, usePortfolioCount, usePortfoliosById, type PortfolioView } from '@/hooks/usePortfolioRegistry';
import type { AllocationProposalView } from '@/lib/vault/lines';

const ZERO = '0x0000000000000000000000000000000000000000';

/** One portfolio as this vault sees it. */
export interface VaultLine {
  portfolio: PortfolioView;
  /** USDC this vault has allocated to the portfolio: what it is liable for. */
  line: bigint;
  /** True once the vault has taken on the portfolio's risk; it never goes back to false. */
  underwrites: boolean;
  /** LP-quota premium this vault has received for the portfolio. */
  premium: bigint;
}

export interface VaultLinesData {
  /** This vault's position on every portfolio in the registry; without proposals, only on those it holds. */
  lines: VaultLine[];
  /** Those the vault holds a line on, or has underwritten. */
  held: VaultLine[];
  /** What the vault can still commit, after its liquidity buffer. Undefined while unknown. */
  capacity: bigint | undefined;
  /** Proposals for this vault, newest first. */
  proposals: AllocationProposalView[];
  /** Seconds a proposal stays executable. Undefined while unknown. */
  proposalTtl: bigint | undefined;
  /** The allocator contract, when one is deployed on this chain. */
  allocator: `0x${string}` | undefined;
  isLoading: boolean;
  /** True when a read failed: distinct from "the vault holds no line". */
  isUnavailable: boolean;
  refetch: () => void;
}

/** How many of the latest proposals are read. The allocator numbers them from zero. */
const PROPOSAL_WINDOW = 40;

type Read = { status: 'success' | 'failure'; result?: unknown } | undefined;
const asBig = (r: Read): bigint => (r && r.status === 'success' && typeof r.result === 'bigint' ? r.result : 0n);

/**
 * A vault's lines on ceded portfolios, its free capacity, and the allocation proposals
 * written for it, all read from the contracts.
 *
 * A read that fails is reported as unavailable rather than as an empty book: "this vault
 * holds no line" and "the answer did not arrive" are different statements, and only one
 * of them is about the vault.
 */
export function useVaultLines(
  vaultAddress: `0x${string}` | undefined,
  { proposals: withProposals = true }: { /** Also read the allocation proposals. */ proposals?: boolean } = {},
): VaultLinesData {
  const addresses = useAddresses();
  const rawAllocator = addresses?.vaultAllocator as `0x${string}` | undefined;
  const allocator = rawAllocator && rawAllocator !== ZERO ? rawAllocator : undefined;
  // A list of vaults needs each vault's lines, not its proposals: those reads are left out.
  const proposalsFrom = withProposals ? allocator : undefined;

  // The vault keeps the list of the portfolios it ever took a line on, which is also what
  // `underwrites` answers from: nothing it holds, or was paid for, is outside it. Only the
  // console, which writes new lines, needs the rest of the registry.
  const allocatedRead = useReadContract({
    address: vaultAddress,
    abi: INSURANCE_VAULT_ABI,
    functionName: 'getAllocatedPortfolios',
    query: { enabled: Boolean(vaultAddress), refetchInterval: 30_000 },
  });
  const countOfAll = usePortfolioCount();
  const ids = useMemo(
    () =>
      withProposals
        ? Array.from({ length: Number(countOfAll.data ?? 0n) }, (_, i) => BigInt(i))
        : ((allocatedRead.data ?? []) as readonly bigint[]),
    [withProposals, countOfAll.data, allocatedRead.data],
  );
  const idsRead = withProposals ? countOfAll : allocatedRead;
  const { portfolios, isLoading: rowsLoading, isError: rowsFailed, refetch: refetchPortfolios } = usePortfoliosById(ids);
  const portfoliosLoading = idsRead.isLoading || rowsLoading;
  // A portfolio that did not come back is missing from the rows: the book would be short.
  const portfoliosFailed = idsRead.isError || rowsFailed || (!rowsLoading && portfolios.length < ids.length);

  // Three reads per portfolio, decoded in this order below.
  const perPortfolio = useReadContracts({
    allowFailure: true,
    contracts: portfolios.flatMap((p) => [
      { address: vaultAddress, abi: INSURANCE_VAULT_ABI, functionName: 'portfolioAllocation' as const, args: [p.portfolioId] as const },
      { address: vaultAddress, abi: INSURANCE_VAULT_ABI, functionName: 'underwrites' as const, args: [p.portfolioId] as const },
      { address: vaultAddress, abi: INSURANCE_VAULT_ABI, functionName: 'portfolioPremium' as const, args: [p.portfolioId] as const },
    ]),
    query: { enabled: Boolean(vaultAddress) && portfolios.length > 0, refetchInterval: 30_000 },
  });

  const capacityRead = useReadContract({
    address: vaultAddress,
    abi: INSURANCE_VAULT_ABI,
    functionName: 'underwritingCapacity',
    query: { enabled: Boolean(vaultAddress), refetchInterval: 30_000 },
  });

  const countRead = useReadContract({
    address: proposalsFrom,
    abi: VAULT_ALLOCATOR_ABI,
    functionName: 'getProposalCount',
    query: { enabled: Boolean(proposalsFrom), refetchInterval: 30_000 },
  });
  const ttlRead = useReadContract({
    address: proposalsFrom,
    abi: VAULT_ALLOCATOR_ABI,
    functionName: 'proposalTtl',
    query: { enabled: Boolean(proposalsFrom) },
  });

  const count = typeof countRead.data === 'bigint' ? Number(countRead.data) : 0;
  const firstId = Math.max(0, count - PROPOSAL_WINDOW);
  const proposalIds = useMemo(
    () => Array.from({ length: count - firstId }, (_, i) => BigInt(firstId + i)),
    [count, firstId],
  );
  const proposalsRead = useReadContracts({
    allowFailure: true,
    contracts: proposalIds.map((id) => ({
      address: proposalsFrom,
      abi: VAULT_ALLOCATOR_ABI,
      functionName: 'getProposal' as const,
      args: [id] as const,
    })),
    query: { enabled: Boolean(proposalsFrom) && proposalIds.length > 0, refetchInterval: 30_000 },
  });

  const lines = useMemo<VaultLine[]>(() => {
    const data = perPortfolio.data;
    return portfolios.map((portfolio, i) => {
      const slice = data?.slice(i * 3, i * 3 + 3) as Read[] | undefined;
      return {
        portfolio,
        line: asBig(slice?.[0]),
        underwrites: slice?.[1]?.status === 'success' && slice[1].result === true,
        premium: asBig(slice?.[2]),
      };
    });
  }, [portfolios, perPortfolio.data]);

  const proposals = useMemo<AllocationProposalView[]>(() => {
    if (!vaultAddress) return [];
    const mine = (proposalsRead.data ?? [])
      .filter((r) => r.status === 'success' && r.result)
      .map((r) => r.result as unknown as AllocationProposalView)
      .filter((p) => p.vault.toLowerCase() === vaultAddress.toLowerCase())
      .map((p) => ({ ...p, status: Number(p.status) }));
    return mine.sort((a, b) => Number(b.proposalId - a.proposalId));
  }, [proposalsRead.data, vaultAddress]);

  const anyLineReadFailed = (perPortfolio.data ?? []).some((r) => r.status !== 'success');

  return {
    lines,
    held: lines.filter((l) => l.line > 0n || l.underwrites),
    capacity: typeof capacityRead.data === 'bigint' ? capacityRead.data : undefined,
    proposals,
    proposalTtl: typeof ttlRead.data === 'bigint' ? ttlRead.data : undefined,
    allocator,
    isLoading: portfoliosLoading || perPortfolio.isLoading || capacityRead.isLoading,
    isUnavailable: portfoliosFailed || perPortfolio.isError || capacityRead.isError || anyLineReadFailed,
    refetch: () => {
      void idsRead.refetch();
      refetchPortfolios();
      void perPortfolio.refetch();
      void capacityRead.refetch();
      void countRead.refetch();
      void proposalsRead.refetch();
    },
  };
}

/** The distinct lines of business of the portfolios a vault is on risk for, in the order met. */
export function linesOfBusiness(held: VaultLine[]): string[] {
  const seen = new Set<string>();
  for (const l of held) {
    const lob = l.portfolio.lineOfBusiness.trim();
    if (lob) seen.add(lob);
  }
  return Array.from(seen);
}

/**
 * For each vault of a list, how many portfolios it is on risk for: those it holds a line
 * on, or has underwritten.
 *
 * A vault is in the map only when every one of its reads came back. A vault that is
 * missing was not read, which is not the same as holding nothing.
 */
export function usePortfolioCounts(vaults: readonly `0x${string}`[] | undefined): {
  counts: Map<string, number>;
  isLoading: boolean;
} {
  const list = useMemo(() => vaults ?? [], [vaults]);
  const registryCount = usePortfolioCount();
  const { portfolios, isLoading: portfoliosLoading, isError: portfoliosFailed } = useAllPortfolios();
  const expected = typeof registryCount.data === 'bigint' ? Number(registryCount.data) : undefined;
  // Every portfolio the registry counts must have been read, or the count would be short.
  const registryRead = expected !== undefined && !portfoliosFailed && portfolios.length === expected;

  const reads = useReadContracts({
    allowFailure: true,
    contracts: list.flatMap((vault) =>
      portfolios.flatMap((p) => [
        { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'portfolioAllocation' as const, args: [p.portfolioId] as const },
        { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'underwrites' as const, args: [p.portfolioId] as const },
      ]),
    ),
    query: { enabled: registryRead && list.length > 0 && portfolios.length > 0, refetchInterval: 30_000 },
  });

  const perVault = portfolios.length * 2;
  const counts = useMemo(() => {
    const out = new Map<string, number>();
    if (!registryRead) return out;
    if (perVault === 0) {
      list.forEach((vault) => out.set(vault.toLowerCase(), 0));
      return out;
    }
    const data = reads.data as Read[] | undefined;
    if (!data) return out;
    list.forEach((vault, v) => {
      const slice = data.slice(v * perVault, (v + 1) * perVault);
      if (slice.length < perVault || slice.some((r) => r?.status !== 'success')) return;
      let held = 0;
      for (let i = 0; i < perVault; i += 2) {
        if (asBig(slice[i]) > 0n || slice[i + 1]?.result === true) held += 1;
      }
      out.set(vault.toLowerCase(), held);
    });
    return out;
  }, [list, registryRead, perVault, reads.data]);

  return { counts, isLoading: registryCount.isLoading || portfoliosLoading || reads.isLoading };
}

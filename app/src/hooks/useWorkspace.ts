'use client';

import { useMemo } from 'react';
import { useAccount } from 'wagmi';
import { useAllClaims } from './useClaimLifecycle';
import { useMarketVaults } from './useMarketVaults';
import { useAllPortfolios } from './usePortfolioRegistry';
import { usePremiumStanding } from './usePremiumStanding';
import { useVaultAddresses } from './useVaultData';
import { awaitsReview, claimOpen, premiumPaid, PORTFOLIO } from '@/lib/workspace/figures';

const same = (a: string | null | undefined, b: string | undefined) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/**
 * What a Syndicate answers for: the vaults it manages, the portfolios waiting for a
 * decision, the claims on its vaults. The vaults are the Market's own rows.
 */
export function useSyndicateBook() {
  const { address } = useAccount();
  const addresses = useVaultAddresses();
  const vaults = useMemo(() => ((addresses.data ?? []) as readonly `0x${string}`[]).slice(), [addresses.data]);
  const market = useMarketVaults(vaults);
  const registry = useAllPortfolios();
  const record = useAllClaims();

  const mine = useMemo(() => market.rows.filter((r) => same(r.manager, address)), [market.rows, address]);
  const mineSet = useMemo(() => new Set(mine.map((r) => r.address.toLowerCase())), [mine]);
  const claims = record.claims.filter((c) => mineSet.has(c.vault.toLowerCase()));
  const read = mine.filter((r) => r.tvl !== null);

  return {
    loading: addresses.isLoading || market.isLoading,
    failed: Boolean(addresses.error),
    rows: market.rows,
    mine,
    capital: read.length === 0 ? null : read.reduce((sum, r) => sum + (r.tvl as bigint), 0n),
    portfolios: registry.portfolios,
    portfoliosLoading: registry.isLoading,
    toReview: registry.portfolios.filter((p) => awaitsReview(p.status)),
    claims,
    claimsLoading: record.isLoading,
    claimsFailed: record.isError,
    awaitingDecision: claims.filter((c) => claimOpen(c.status)).length,
    nameOf: (vault: string) => market.rows.find((r) => r.address.toLowerCase() === vault.toLowerCase())?.name ?? null,
    refetch: registry.refetch,
  };
}

/** What a Reinsurer has with the protocol: its portfolios, the premium on them, its claims. */
export function useReinsurerBook() {
  const { address } = useAccount();
  const registry = useAllPortfolios();
  const record = useAllClaims();

  const portfolios = useMemo(() => registry.portfolios.filter((p) => same(p.cedant, address)), [registry.portfolios, address]);
  const ids = useMemo(() => portfolios.map((p) => p.portfolioId), [portfolios]);
  const { standing } = usePremiumStanding(ids);
  const onCover = portfolios.filter((p) => p.status === PORTFOLIO.ACTIVE);
  const claims = record.claims.filter((c) => same(c.claimant, address));

  return {
    loading: registry.isLoading,
    deployed: registry.deployed,
    portfolios,
    onCover,
    coverInForce: onCover.reduce((sum, p) => sum + p.coverageLimit, 0n),
    premiumPaid: premiumPaid(portfolios.map((p) => ({ ceded: p.cededPremium, owed: standing.get(p.portfolioId.toString())?.owed }))),
    standing,
    claims,
    openClaims: claims.filter((c) => claimOpen(c.status)),
    claimsLoading: record.isLoading,
    refetch: registry.refetch,
  };
}

'use client';

import { useReadContract, useReadContracts } from 'wagmi';
import { PREMIUM_DISTRIBUTOR_ABI, isDeployed } from '@/config/contracts';
import { useAddresses } from './useAddresses';
import { poolNamed, premiumStanding, type PremiumStanding } from '@/lib/premium/owed';

/**
 * What the distributor says of the premium of each portfolio: still owed, not
 * settled, set aside for past days, taken out of claims. Read from the chain.
 * A deployment without these views answers nothing, and nothing is shown.
 *
 * Author: Anton Carlo Santoro
 */
export function usePremiumStanding(portfolioIds: readonly bigint[]) {
  const addresses = useAddresses();
  const distributor = addresses.premiumDistributor as `0x${string}`;
  const enabled = isDeployed(distributor) && portfolioIds.length > 0;

  const { data, refetch } = useReadContracts({
    contracts: portfolioIds.flatMap((id) =>
      (['premiumOwed', 'isUnsettled', 'pastPremium', 'premiumOffset'] as const).map((functionName) => ({
        address: distributor,
        abi: PREMIUM_DISTRIBUTOR_ABI,
        functionName,
        args: [id],
      })),
    ),
    allowFailure: true,
    query: { enabled },
  });

  const standing = new Map<string, PremiumStanding>();
  portfolioIds.forEach((id, i) => {
    const reads = data?.slice(i * 4, i * 4 + 4).map((r) => (r.status === 'success' ? r.result : undefined));
    const s = premiumStanding(reads);
    if (s) standing.set(id.toString(), s);
  });
  return { standing, refetch };
}

/** The pool the distributor sets past premium aside in; undefined where there is none. */
export function usePastPremiumPool(): `0x${string}` | undefined {
  const addresses = useAddresses();
  const distributor = addresses.premiumDistributor as `0x${string}`;
  const { data } = useReadContract({
    address: distributor,
    abi: PREMIUM_DISTRIBUTOR_ABI,
    functionName: 'pastPremiumPool',
    query: { enabled: isDeployed(distributor), retry: false },
  });
  return poolNamed(data) ? data : undefined;
}

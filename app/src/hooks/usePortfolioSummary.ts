'use client';

import { useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { getRedemptionQueueAddress } from '@/config/redemption';
import { useLpPositions } from '@/hooks/useLpPositions';
import { useRedemptionQueue } from '@/hooks/useRedemptionQueue';
import { useWalletActivity } from '@/hooks/useWalletActivity';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { useBorrowCapacity } from '@/hooks/useBorrowCapacity';
import { annualisedReturn, gainSinceFirstDeposit, historyUsable, portfolioTotal } from '@/lib/portfolio/figures';

const ZERO = '0x0000000000000000000000000000000000000000' as const;

export interface PortfolioSummary {
  loading: boolean;
  /** Shares held, what sits in the redemption queue and collateral in the lending market, in USDC. */
  totalValue: bigint;
  /** False when collateral could not be valued (no published price): totalValue leaves it out. */
  totalComplete: boolean;
  /** Part of totalValue that is in the queue: requested shares and a settled, uncollected payment. */
  inQueueValue: bigint;
  vaultsHeld: number;
  /** Null while the history is not available, or with no deposit. */
  gain: bigint | null;
  annualised: number | null;
  /** USDC price of one share of the queue's vault (6 decimals); 0n while unknown. */
  queueVaultPrice: bigint;
  queueVaultShareUnit: bigint;
}

/**
 * The figures of the Portfolio hero. Values come from the chain; gain and return also need the
 * wallet's history from the subgraph, and stay empty without it rather than counting from zero.
 */
export function usePortfolioSummary(): PortfolioSummary {
  const positions = useLpPositions();
  const queue = useRedemptionQueue(getRedemptionQueueAddress());
  const activity = useWalletActivity();
  const borrow = useBorrowCapacity();
  const vault = queue.vault ?? ZERO;
  const now = Number(useNowSeconds());

  const { data } = useReadContracts({
    contracts: [{ address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'decimals' }],
    query: { enabled: vault !== ZERO },
  });
  const decimals = data?.[0]?.status === 'success' ? Number(data[0].result) : 0;
  const shareUnit = decimals > 0 ? 10n ** BigInt(decimals) : 0n;
  const { data: priceData } = useReadContracts({
    contracts: [{ address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'convertToAssets', args: [shareUnit] }],
    query: { enabled: vault !== ZERO && shareUnit > 0n, refetchInterval: 60_000 },
  });
  const price = priceData?.[0]?.status === 'success' ? (priceData[0].result as bigint) : 0n;
  const value = (shares: bigint) => (shareUnit > 0n ? (shares * price) / shareUnit : 0n);

  const pendingClaim =
    queue.claimable && queue.claimable.settled && queue.claimable.hasRequest && !queue.claimable.alreadyClaimed
      ? queue.claimable.assetsPaid + value(queue.claimable.sharesReturned)
      : 0n;
  const inQueueValue = value(queue.openEpochRequested) + pendingClaim;
  const held = positions.held.filter((p) => !p.unreadable);
  const { total: totalValue, complete: totalComplete } = portfolioTotal({
    held: held.map((p) => p.valueUsdc),
    inQueue: inQueueValue,
    collateralShares: borrow.collateralShares,
    collateralValue: borrow.collateralValue ?? null,
  });

  // Gain needs complete history and a complete total; otherwise it is not shown.
  const ready = historyUsable(activity.state, activity.stale) && totalComplete && !positions.loading;
  const g = ready ? gainSinceFirstDeposit(activity.activity.flows, totalValue) : null;
  return {
    loading: positions.loading,
    totalValue,
    totalComplete,
    inQueueValue,
    vaultsHeld: held.length,
    gain: g ? g.gain : null,
    annualised: ready && now > 0 ? annualisedReturn(activity.activity.flows, totalValue, now) : null,
    queueVaultPrice: price,
    queueVaultShareUnit: shareUnit,
  };
}

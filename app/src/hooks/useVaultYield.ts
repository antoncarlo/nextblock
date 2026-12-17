'use client';

import { useMemo } from 'react';
import { useReadContract } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { useVaultFigures } from '@/hooks/useVaultFigures';
import { useVaultLines } from '@/hooks/useVaultLines';
import { useVaultActivity } from '@/hooks/useVaultActivity';
import { useVaultPriceSeries } from '@/hooks/useVaultPriceSeries';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { ratio, realizedReturn, vaultYield, type PremiumCollection, type VaultYield } from '@/lib/vault/yield';

export interface VaultYieldFigures {
  /** null until the vault's books and lines have been read */
  yield: VaultYield | null;
  /** portfolio names, by id, for the lines of the breakdown */
  names: Map<bigint, string>;
  /** the return the share price has shown since the first deposit */
  realized: { total: number; days: number; annualized: number | null; since: number; from: 'series' | 'first-deposit' } | null;
  /** capital committed to lines over net assets, and what that is */
  capitalAtWork: { committed: bigint; free: bigint; share: number } | null;
  /** USDC value of one share, 6 decimals (`convertToAssets`) */
  price: bigint | null;
  /** net assets over shares in issue, as a USDC amount per share, 6 decimals */
  navPerShare: bigint | null;
  managementFeeBps: bigint | null;
  /** true when the indexer did not answer: the timing of payments and the history are missing */
  indexerMissing: boolean;
  isLoading: boolean;
}

/**
 * What a vault yields, read from the chain (premium received and still to earn, lines, cover
 * dates, net assets, price) and from the indexer (when each premium was paid, the share-price
 * history). Every figure stays null rather than being guessed when its source did not answer.
 */
export function useVaultYield(vault: `0x${string}`): VaultYieldFigures {
  const f = useVaultFigures(vault);
  const book = useVaultLines(vault, { proposals: false });
  const activity = useVaultActivity(vault);
  const unit = f.decimals > 0 ? 10n ** BigInt(f.decimals) : 0n;
  const series = useVaultPriceSeries(vault, f.price ?? 0n, unit);
  const now = Number(useNowSeconds());
  const fee = useReadContract({ address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'managementFeeBps', query: { refetchInterval: 60_000 } });

  // Premium payments by portfolio, from the vault's own events.
  const paid = useMemo(() => {
    const m = new Map<bigint, PremiumCollection[]>();
    for (const r of activity.rows) {
      if (r.name !== 'PortfolioPremiumRecorded' || r.portfolioId === null || r.amount === null) continue;
      const list = m.get(r.portfolioId) ?? [];
      list.push({ t: r.timestamp, amount: r.amount });
      m.set(r.portfolioId, list);
    }
    return m;
  }, [activity.rows]);

  const a = f.accounting;
  const capital = f.totalAssets;

  const y = useMemo<VaultYield | null>(() => {
    if (!a || capital === null || now === 0 || book.isLoading || book.isUnavailable) return null;
    const lines = book.lines
      .filter((l) => l.premium > 0n || l.line > 0n)
      .map((l) => {
        const list = paid.get(l.portfolio.portfolioId);
        // The payments are used only when they account for all the premium the vault has
        // recorded for the portfolio: a list cut short would misplace the timing.
        const sum = (list ?? []).reduce((s, c) => s + c.amount, 0n);
        return {
          portfolioId: l.portfolio.portfolioId,
          line: l.line,
          premiumReceived: l.premium,
          inception: Number(l.portfolio.inceptionTime),
          expiry: Number(l.portfolio.expiryTime),
          collections: list && sum === l.premium ? list : null,
        };
      });
    return vaultYield({ lines, unearnedOnChain: a.unearnedPremiums, capital, now });
  }, [a, capital, now, book.isLoading, book.isUnavailable, book.lines, paid]);

  const names = useMemo(() => new Map(book.lines.map((l) => [l.portfolio.portfolioId, l.portfolio.name])), [book.lines]);

  const priceNow = f.price;
  let realized: VaultYieldFigures['realized'] = null;
  if (priceNow !== null && now > 0) {
    const p = Number(priceNow) / 1e6;
    if (series.state === 'ready' && series.points.length >= 2) {
      const first = series.points[0];
      const r = realizedReturn({ startPrice: first.v, startTime: first.t, priceNow: p, now });
      if (r) realized = { ...r, since: first.t, from: 'series' };
    } else {
      const deposits = activity.rows.filter((r) => r.name === 'Deposit');
      const firstDeposit = deposits.length > 0 ? deposits[deposits.length - 1].timestamp : 0;
      const r = firstDeposit > 0 ? realizedReturn({ startPrice: 1, startTime: firstDeposit, priceNow: p, now }) : null;
      if (r) realized = { ...r, since: firstDeposit, from: 'first-deposit' };
    }
  }

  let capitalAtWork: VaultYieldFigures['capitalAtWork'] = null;
  if (a && capital !== null && capital > 0n) {
    const committed = a.portfolioAllocated < capital ? a.portfolioAllocated : capital;
    capitalAtWork = { committed, free: capital - committed, share: ratio(committed, capital) };
  }

  const navPerShare =
    capital !== null && f.totalSupply !== null && f.totalSupply > 0n && unit > 0n ? (capital * unit) / f.totalSupply : null;

  return {
    yield: y,
    names,
    realized,
    capitalAtWork,
    price: priceNow,
    navPerShare,
    managementFeeBps: typeof fee.data === 'bigint' ? fee.data : null,
    indexerMissing: activity.unavailable,
    isLoading: y === null && (book.isLoading || !a),
  };
}

'use client';

import { useMemo } from 'react';
import { useReadContracts } from 'wagmi';
import { COMPLIANCE_REGISTRY_ABI } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import { eligibilityReason, type EligibilityReason } from '@/lib/compliance/eligibility';

export { eligibilityLabel, type EligibilityReason } from '@/lib/compliance/eligibility';

/**
 * On-chain eligibility for a set of wallets, with the reason when it fails.
 *
 * `canReceive` is the question the vault asks before minting a share, so it is
 * the verdict. But it is an AND of several conditions, and a bare "not
 * eligible" sends the operator to the wrong remedy — as it did here: a wallet
 * was whitelisted successfully and still could not receive, because
 * `kycExpiry` was 0 and zero is always in the past.
 *
 *     canReceive = !blocked && whitelisted && kycExpiry >= now && jurisdiction not closed
 *
 * So each condition is read separately and the failing one is named. Setting
 * the whitelist without an expiry has no effect at all, and an interface that
 * cannot tell those two states apart sends someone round the same loop twice.
 *
 * A read that fails leaves the entry `undefined` rather than `false`: an
 * unknown state and a denial are different claims.
 */

export interface Eligibility {
  canReceive: boolean;
  whitelisted: boolean;
  blocked: boolean;
  kycExpiry: bigint;
  /** The wallet's jurisdiction is closed to new holders. */
  jurisdictionClosed: boolean;
  reason: EligibilityReason;
}

/** Reads per wallet, in the order they are decoded below. */
const READS = 5;

export function useWhitelistStatuses(wallets: readonly string[]) {
  const { complianceRegistry } = useAddresses();

  const unique = useMemo(() => {
    const seen = new Set<string>();
    for (const w of wallets) {
      if (/^0x[0-9a-fA-F]{40}$/.test(w)) seen.add(w.toLowerCase());
    }
    return [...seen];
  }, [wallets]);

  const { data, isLoading, refetch } = useReadContracts({
    allowFailure: true,
    contracts: unique.flatMap((w) => [
      {
        address: complianceRegistry,
        abi: COMPLIANCE_REGISTRY_ABI,
        functionName: 'canReceive' as const,
        args: [w as `0x${string}`] as const,
      },
      {
        address: complianceRegistry,
        abi: COMPLIANCE_REGISTRY_ABI,
        functionName: 'whitelisted' as const,
        args: [w as `0x${string}`] as const,
      },
      {
        address: complianceRegistry,
        abi: COMPLIANCE_REGISTRY_ABI,
        functionName: 'blocked' as const,
        args: [w as `0x${string}`] as const,
      },
      {
        address: complianceRegistry,
        abi: COMPLIANCE_REGISTRY_ABI,
        functionName: 'kycExpiry' as const,
        args: [w as `0x${string}`] as const,
      },
      {
        // A registry deployed before the jurisdiction rule does not answer this:
        // the read fails and the jurisdiction is taken as not closed.
        address: complianceRegistry,
        abi: COMPLIANCE_REGISTRY_ABI,
        functionName: 'jurisdictionClosedFor' as const,
        args: [w as `0x${string}`] as const,
      },
    ]),
    query: { enabled: unique.length > 0 },
  });

  const byWallet = useMemo(() => {
    const map = new Map<string, Eligibility | undefined>();

    // No clock is read here, deliberately. `canReceive` is the chain's own
    // verdict, evaluated against the chain's own timestamp; comparing an expiry
    // to the browser clock would be a second opinion that can disagree with the
    // one that actually governs. The failing condition is worked out in
    // `eligibilityReason`, from the registry's answers alone.
    unique.forEach((w, i) => {
      const slice = data?.slice(i * READS, i * READS + READS);
      if (!slice || slice[0]?.status !== 'success') {
        map.set(w, undefined);
        return;
      }
      const canReceive = Boolean(slice[0].result);
      const whitelisted = slice[1]?.status === 'success' ? Boolean(slice[1].result) : false;
      const blocked = slice[2]?.status === 'success' ? Boolean(slice[2].result) : false;
      const kycExpiry =
        slice[3]?.status === 'success' && typeof slice[3].result === 'bigint'
          ? (slice[3].result as bigint)
          : 0n;

      const jurisdictionClosed = slice[4]?.status === 'success' && slice[4].result === true;

      const reason = eligibilityReason({ canReceive, blocked, whitelisted, kycExpiry, jurisdictionClosed });
      map.set(w, { canReceive, whitelisted, blocked, kycExpiry, jurisdictionClosed, reason });
    });
    return map;
  }, [unique, data]);

  return {
    byWallet,
    get: (wallet: string) => byWallet.get(wallet.toLowerCase()),
    /** undefined while unknown, so callers can distinguish it from a denial. */
    isAllowed: (wallet: string) => byWallet.get(wallet.toLowerCase())?.canReceive,
    isLoading,
    refetch: () => void refetch(),
  };
}

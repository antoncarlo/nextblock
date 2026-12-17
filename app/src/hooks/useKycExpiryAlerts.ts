'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useReadContracts } from 'wagmi';
import { COMPLIANCE_REGISTRY_ABI } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { getProtocolSubgraphUrl, queryProtocolSubgraph, KYC_EXPIRY_WATCH_QUERY } from '@/lib/protocol-subgraph';
import { kycExpiryAlerts, type KycExpiryAlert, type KycExpiryInput } from '@/lib/admin/user-registry';

/**
 * Wallets whose verification on the ComplianceRegistry has lapsed or lapses within 30 days.
 *
 * The subgraph lists every wallet the registry holds a KYC date for (it cannot be enumerated
 * on-chain); `extraWallets` adds the wallets the console already knows from its own records.
 * Each candidate is then read on the registry itself (kycExpiry, whitelisted, blocked), and
 * the chain's answer is the one used. When a read fails, the indexed value stands in and the
 * row says so. The horizon is measured against the browser clock: it is a reminder, the
 * eligibility verdict itself stays with the registry's canReceive.
 */

export interface KycExpiryRow extends KycExpiryAlert {
  /** 'chain' when the registry answered, 'indexer' when only the subgraph did. */
  source: 'chain' | 'indexer';
}

const READS = 3;
const NONE: readonly string[] = [];
const WATCH_LIMIT = 1000;

interface WatchRow {
  id: string;
  whitelisted: boolean;
  blocked: boolean;
  kycExpiry: string;
}

export function useKycExpiryAlerts({ enabled = true, extraWallets = NONE }: { enabled?: boolean; extraWallets?: readonly string[] } = {}) {
  const { complianceRegistry } = useAddresses();
  const now = Number(useNowSeconds());
  const configured = getProtocolSubgraphUrl() !== null;

  const watch = useQuery({
    queryKey: ['kyc-expiry-watch'],
    enabled: enabled && configured,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const r = await queryProtocolSubgraph<{ complianceAccounts: WatchRow[] }>(KYC_EXPIRY_WATCH_QUERY, { n: WATCH_LIMIT });
      return r.data.complianceAccounts ?? [];
    },
  });

  const indexed = useMemo(() => {
    const m = new Map<string, WatchRow>();
    for (const r of watch.data ?? []) {
      if (/^0x[0-9a-fA-F]{40}$/.test(r.id)) m.set(r.id.toLowerCase(), r);
    }
    return m;
  }, [watch.data]);

  const candidates = useMemo(() => {
    const set = new Set(indexed.keys());
    for (const w of extraWallets) if (/^0x[0-9a-fA-F]{40}$/.test(w)) set.add(w.toLowerCase());
    return [...set];
  }, [indexed, extraWallets]);

  const reads = useReadContracts({
    allowFailure: true,
    contracts: candidates.flatMap((w) =>
      (['kycExpiry', 'whitelisted', 'blocked'] as const).map((functionName) => ({
        address: complianceRegistry,
        abi: COMPLIANCE_REGISTRY_ABI,
        functionName,
        args: [w as `0x${string}`] as const,
      })),
    ),
    query: { enabled: enabled && candidates.length > 0 },
  });

  const { rows, expiryByWallet } = useMemo(() => {
    const inputs: KycExpiryInput[] = [];
    const source = new Map<string, 'chain' | 'indexer'>();
    const expiryByWallet = new Map<string, bigint>();
    candidates.forEach((w, i) => {
      const slice = reads.data?.slice(i * READS, i * READS + READS);
      const ok = slice && slice.every((s) => s?.status === 'success');
      if (ok) {
        const expiry = slice[0].result as bigint;
        inputs.push({ wallet: w, expiry, whitelisted: slice[1].result === true, blocked: slice[2].result === true });
        source.set(w, 'chain');
        expiryByWallet.set(w, expiry);
        return;
      }
      const idx = indexed.get(w);
      if (idx && /^\d+$/.test(idx.kycExpiry)) {
        const expiry = BigInt(idx.kycExpiry);
        inputs.push({ wallet: w, expiry, whitelisted: idx.whitelisted, blocked: idx.blocked });
        source.set(w, 'indexer');
        expiryByWallet.set(w, expiry);
      }
    });
    const rows: KycExpiryRow[] = kycExpiryAlerts(inputs, now).map((a) => ({ ...a, source: source.get(a.wallet) ?? 'indexer' }));
    return { rows, expiryByWallet };
  }, [candidates, reads.data, indexed, now]);

  const loading = enabled && ((configured && watch.isPending) || (candidates.length > 0 && reads.isPending) || now === 0);
  return {
    alerts: rows,
    /** The registry's date per wallet read, chain first: for the registry export. */
    expiryByWallet,
    loading,
    /** The subgraph is not configured or did not answer: only `extraWallets` were checked. */
    indexerUnavailable: !configured || watch.isError,
    /** The subgraph returned its page limit: wallets past it were not checked. */
    truncated: (watch.data?.length ?? 0) >= WATCH_LIMIT,
    checked: candidates.length,
  };
}

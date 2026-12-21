'use client';

import Link from 'next/link';
import { useAccount } from 'wagmi';
import { useMultiVaultInfo, useVaultAddresses } from '@/hooks/useVaultData';
import { useVaultDedications } from '@/hooks/useVaultDedication';
import { vaultsDedicatedTo } from '@/lib/vault/dedication';
import { formatUSDCCompact, shortenAddress } from '@/lib/formatting';

/**
 * The vaults dedicated to the connected company, on its own dashboard.
 *
 * Read from the vaults themselves. A company with no dedicated vault is shown
 * nothing here: its portfolios can still be carried by a shared vault.
 */
export function CedantDedicatedVaults() {
  const { address } = useAccount();
  const { data: vaults } = useVaultAddresses();
  const list = (vaults ?? []) as readonly `0x${string}`[];
  const dedications = useVaultDedications(list);
  const { data: infos } = useMultiVaultInfo(list);

  const mine = vaultsDedicatedTo(
    list.map((v, i) => ({ address: v, dedication: dedications[i] ?? { kind: 'unknown' as const } })),
    address,
  );
  if (mine.length === 0) return null;

  return (
    <section className="p-5 glass" data-dedicated-vaults={mine.length}>
      <h3 className="text-sm font-semibold text-gray-900">
        {mine.length === 1 ? 'Your dedicated vault' : 'Your dedicated vaults'}
      </h3>
      <p className="mt-0.5 max-w-2xl text-xs leading-5 text-gray-500">
        Dedicated to your company: only your portfolios are bound to it and only you pay premium into it.
        The capital belongs to the investors. Your portfolios are still approved by a Syndicate, and your
        claims go through the same steps as any other.
      </p>
      <ul className="mt-3 space-y-2">
        {mine.map((v) => {
          const info = infos?.[list.findIndex((a) => a === v)];
          const tuple =
            info?.status === 'success' && info.result ? (info.result as unknown as [string, string, bigint]) : undefined;
          return (
            <li key={v} className="flex flex-wrap items-center justify-between gap-3 p-3 glass-tile">
              <div className="min-w-0">
                <Link href={`/app/vault/${v}`} className="text-sm font-medium text-gray-900 hover:underline">
                  {tuple?.[0] || shortenAddress(v)}
                </Link>
                <p className="mt-0.5 font-mono text-xs text-gray-400">{shortenAddress(v)}</p>
              </div>
              {tuple && (
                <p className="text-xs text-gray-500">
                  Capital in the vault: <strong className="text-gray-900">{formatUSDCCompact(tuple[2])}</strong>
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

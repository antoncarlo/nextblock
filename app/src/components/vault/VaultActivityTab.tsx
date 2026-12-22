'use client';

import { useState } from 'react';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { FilterChips } from '@/components/ui/FilterChips';
import { OriginChip } from '@/components/ui/OriginChip';
import { useVaultActivity } from '@/hooks/useVaultActivity';
import { VAULT_ACTIVITY_GROUP_LABEL, type VaultActivityGroup, type VaultActivityRow } from '@/lib/vault/activity';
import { formatUSDC, shortenAddress } from '@/lib/formatting';

type Filter = VaultActivityGroup | 'all';
const GROUPS: VaultActivityGroup[] = ['capital', 'underwriting', 'premium', 'claims', 'governance'];

/** Everything that happened to this vault, from the indexed events, newest first. */
export function VaultActivityTab({ vault }: { vault: `0x${string}` }) {
  const { rows, loading, unavailable } = useVaultActivity(vault);
  const [filter, setFilter] = useState<Filter>('all');
  const shown = filter === 'all' ? rows : rows.filter((r) => r.group === filter);

  const columns: Column<VaultActivityRow>[] = [
    {
      key: 'when',
      header: 'Date',
      render: (r) => <span className="whitespace-nowrap text-[13px]">{new Date(r.timestamp * 1000).toLocaleString()}</span>,
    },
    { key: 'what', header: 'Event', render: (r) => <span className="text-gray-900">{r.label}</span> },
    {
      key: 'ref',
      header: 'Reference',
      render: (r) => (
        <span className="text-xs text-gray-600">
          {r.claimId !== null ? `Claim #${r.claimId.toString()}` : r.portfolioId !== null ? `Portfolio #${r.portfolioId.toString()}` : r.actor ? shortenAddress(r.actor) : '—'}
        </span>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (r) => <span className="font-mono text-[13px]">{r.amount === null ? '—' : formatUSDC(r.amount)}</span>,
    },
    {
      key: 'tx',
      header: 'Transaction',
      align: 'right',
      render: (r) => (
        <a href={`https://sepolia.basescan.org/tx/${r.txHash}`} target="_blank" rel="noreferrer" className="text-xs underline" style={{ color: '#1B3A6B' }}>
          {shortenAddress(r.txHash)}
        </a>
      ),
    },
  ];

  return (
    <section className="glass">
      <header className="flex items-start justify-between gap-3 px-5 pt-5">
        <div>
          <p className="section-label">Activity</p>
          <h2 className="mt-1 text-gray-900" style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif", fontSize: 22 }}>
            What happened to this vault
          </h2>
        </div>
        <OriginChip origin="INDEXED" />
      </header>
      <div className="px-5 pt-4">
        <FilterChips
          label="Filter activity by kind"
          chips={[
            { id: 'all' as Filter, label: 'All', count: rows.length },
            ...GROUPS.map((g) => ({ id: g as Filter, label: VAULT_ACTIVITY_GROUP_LABEL[g], count: rows.filter((r) => r.group === g).length })),
          ]}
          value={filter}
          onChange={setFilter}
        />
      </div>
      {unavailable ? (
        <p className="p-6 text-sm text-amber-700">The activity index cannot be read now. The vault itself is unaffected; try again shortly.</p>
      ) : (
        <DataTable
          columns={columns}
          groups={[{ rows: shown }]}
          rowKey={(r) => r.id}
          loading={loading}
          empty={rows.length === 0 ? 'No activity recorded for this vault yet.' : 'Nothing of this kind yet.'}
        />
      )}
      <p className="px-5 pb-5 pt-3 text-xs leading-relaxed text-gray-500">
        Read from the protocol index of the on-chain events, newest first (latest 500). Claim events show their state; the amount a
        claim takes from the vault appears as &quot;Claim paid by the vault&quot;.
      </p>
    </section>
  );
}

'use client';

import { useReadContract } from 'wagmi';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { OriginChip } from '@/components/ui/OriginChip';
import { useWalletActivity } from '@/hooks/useWalletActivity';
import { useLpPositions } from '@/hooks/useLpPositions';
import type { ActivityItem } from '@/lib/portfolio/activity';
import { formatUSDC } from '@/lib/formatting';
import { SHARE_SYMBOL } from '@/lib/disclosure';

const LABEL: Record<ActivityItem['kind'], string> = {
  deposit: 'Deposit',
  withdraw: 'Withdrawal',
  request: 'Redemption request',
  claim: 'Redemption collected',
  pastPremium: 'Past premium received',
};

/** Everything this wallet did with the protocol, newest first, from the subgraph. */
export function ActivityTab() {
  const { state, activity, stale } = useWalletActivity();
  const { all } = useLpPositions();
  // Every vault of a generation has the same share decimals (USDC plus the same offset).
  const { data: dec } = useReadContract({ address: all[0]?.address, abi: INSURANCE_VAULT_ABI, functionName: 'decimals', query: { enabled: !!all[0] } });
  const decimals = typeof dec === 'number' ? dec : 0;
  const fmtShares = (s: bigint) => (decimals > 0 ? (Number(s) / 10 ** decimals).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '—');
  const nameOf = (vault?: string) => all.find((p) => p.address.toLowerCase() === vault?.toLowerCase())?.name ?? '—';

  const columns: Column<ActivityItem>[] = [
    { key: 'date', header: 'Date', render: (i) => new Date(i.timestamp * 1000).toLocaleString() },
    { key: 'type', header: 'Type', render: (i) => <span className="font-semibold text-gray-800">{LABEL[i.kind]}</span> },
    {
      key: 'what',
      header: 'Vault / epoch',
      render: (i) => (i.epochId !== undefined ? `Epoch ${i.epochId.toString()}` : nameOf(i.vault)),
    },
    { key: 'amount', header: 'Amount', align: 'right', render: (i) => <span className="font-mono">{i.assets !== undefined ? formatUSDC(i.assets) : '—'}</span> },
    {
      key: 'shares',
      header: `Shares (${SHARE_SYMBOL})`,
      align: 'right',
      render: (i) => <span className="font-mono">{i.shares !== undefined && i.shares > 0n ? fmtShares(i.shares) : '—'}</span>,
    },
    {
      key: 'tx',
      header: 'Transaction',
      align: 'right',
      render: (i) => (
        <a
          href={`https://sepolia.basescan.org/tx/${i.txHash}`}
          target="_blank"
          rel="noreferrer"
          className="font-mono text-xs"
          style={{ color: '#1B3A6B' }}
        >
          {i.txHash.slice(0, 10)}…
        </a>
      ),
    },
  ];

  return (
    <section className="glass">
      <header className="flex items-start justify-between gap-3 px-5 pt-5">
        <div>
          <p className="section-label">Activity</p>
          <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
            Deposits, withdrawals and redemptions
          </h2>
        </div>
        <OriginChip origin="INDEXED" />
      </header>
      {state === 'unavailable' ? (
        <div className="glass-note glass-note-warn m-5 p-4 text-sm">
          The indexer is not answering, so your history cannot be listed. The figures read from the chain above are still current.
        </div>
      ) : (
        <>
          {stale && <p className="px-5 pt-2 text-xs text-amber-700">The indexer is a few minutes behind the chain.</p>}
          <DataTable
            columns={columns}
            groups={[{ rows: activity.items }]}
            rowKey={(i) => `${i.txHash}-${i.kind}-${i.epochId ?? ''}`}
            loading={state === 'loading'}
            empty="No activity yet."
          />
        </>
      )}
    </section>
  );
}

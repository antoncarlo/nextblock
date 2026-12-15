'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAccount } from 'wagmi';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { HeroStats } from '@/components/ui/HeroStats';
import { OriginChip } from '@/components/ui/OriginChip';
import { useWalletActivity } from '@/hooks/useWalletActivity';
import { useLpPositions } from '@/hooks/useLpPositions';
import { getProtocolSubgraphUrl, queryProtocolSubgraph } from '@/lib/protocol-subgraph/client';
import {
  STATEMENT_LABEL,
  statementCsv,
  statementFor,
  statementMonths,
  type StatementRow,
} from '@/lib/portfolio/statement';
import { formatUSDC, shortenAddress } from '@/lib/formatting';

const STRATEGY_FLOWS = `query StrategyFlows($owner: Bytes!) {
  _meta { block { number } }
  strategyFlows(first: 1000, orderBy: timestamp, orderDirection: desc, where: { owner: $owner }) {
    kind assets shares timestamp txHash strategy { name }
  }
}`;

type RawFlow = { kind: string; assets: string; shares: string; timestamp: string; txHash: string; strategy: { name: string } | null };

/** The wallet's subscriptions and redemptions of strategies (nbST), from the subgraph. */
function useStrategyFlows(owner: string | undefined): StatementRow[] {
  const q = useQuery({
    queryKey: ['strategy-flows', owner?.toLowerCase()],
    enabled: Boolean(owner) && getProtocolSubgraphUrl() !== null,
    staleTime: 30_000,
    queryFn: async () => (await queryProtocolSubgraph<{ strategyFlows: RawFlow[] }>(STRATEGY_FLOWS, { owner: owner!.toLowerCase() })).data.strategyFlows,
  });
  return useMemo(
    () =>
      (q.data ?? [])
        .filter((f) => /^\d+$/.test(f.timestamp) && /^\d+$/.test(f.assets))
        .map((f) => ({
          kind: f.kind === 'DEPOSIT' ? ('strategyDeposit' as const) : ('strategyWithdraw' as const),
          product: f.strategy?.name ?? 'Strategy',
          assets: BigInt(f.assets),
          shares: /^\d+$/.test(f.shares) ? BigInt(f.shares) : null,
          timestamp: Number(f.timestamp),
          txHash: f.txHash,
        })),
    [q.data],
  );
}

/** I-6 Statements: every movement of a month, its totals, and the file to keep. */
export function StatementsTab() {
  const { address } = useAccount();
  const { state, activity } = useWalletActivity();
  const { all } = useLpPositions();
  const strategyRows = useStrategyFlows(address);

  const rows = useMemo<StatementRow[]>(() => {
    const nameOf = (vault?: string) => all.find((p) => p.address.toLowerCase() === vault?.toLowerCase())?.name ?? (vault ? shortenAddress(vault) : 'Vault');
    const vaultRows: StatementRow[] = activity.items.map((i) => ({
      kind: i.kind,
      product: i.epochId !== undefined ? `Epoch ${i.epochId.toString()}` : nameOf(i.vault),
      assets: i.assets ?? null,
      shares: i.shares ?? null,
      timestamp: i.timestamp,
      txHash: i.txHash,
    }));
    return [...vaultRows, ...strategyRows];
  }, [activity.items, all, strategyRows]);

  const months = statementMonths(rows);
  const [picked, setPicked] = useState<string>('');
  const month = picked && months.includes(picked) ? picked : months[0] ?? '';
  const { rows: monthRows, totals } = statementFor(rows, month);

  const download = () => {
    if (!address || !month) return;
    const blob = new Blob([statementCsv(month, monthRows, totals, address)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nextblock-statement-${month}-${address.slice(2, 8).toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const columns: Column<StatementRow>[] = [
    { key: 'date', header: 'Date (UTC)', render: (r) => <span className="whitespace-nowrap text-[13px]">{new Date(r.timestamp * 1000).toISOString().slice(0, 16).replace('T', ' ')}</span> },
    { key: 'type', header: 'Movement', render: (r) => <span className="text-gray-900">{STATEMENT_LABEL[r.kind]}</span> },
    { key: 'product', header: 'Product', render: (r) => r.product },
    { key: 'usdc', header: 'USDC', align: 'right', render: (r) => <span className="font-mono">{r.assets === null ? '—' : formatUSDC(r.assets)}</span> },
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

  if (state === 'unavailable') {
    return <div className="glass p-6 text-sm text-amber-700">The protocol index cannot be read now, so no statement can be drawn up. Your positions are unaffected.</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="glass-pill inline-flex items-center gap-2 text-xs text-gray-600" style={{ padding: '4px 10px', borderRadius: 999 }}>
          Month (UTC)
          <select
            value={month}
            onChange={(e) => setPicked(e.target.value)}
            disabled={months.length === 0}
            className="bg-transparent text-xs font-semibold text-gray-900 focus:outline-none"
            aria-label="Statement month"
          >
            {months.length === 0 ? <option value="">No movement yet</option> : months.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        <button type="button" className="glass-btn glass-btn-secondary glass-btn-sm" onClick={download} disabled={monthRows.length === 0}>
          Download CSV
        </button>
      </div>

      <HeroStats
        items={[
          { label: 'Paid in', value: formatUSDC(totals.paidIn), origin: 'INDEXED', note: 'Vault deposits and strategy subscriptions' },
          { label: 'Received', value: formatUSDC(totals.received), origin: 'INDEXED', note: 'Withdrawals, redemptions, past premium' },
          { label: 'Net cash', value: formatUSDC(totals.net), origin: 'COMPUTED', note: 'Received minus paid in' },
          { label: 'Movements', value: String(totals.movements), origin: 'INDEXED' },
        ]}
      />

      <section className="glass">
        <header className="flex items-start justify-between gap-3 px-5 pt-5">
          <div>
            <p className="section-label">Statement</p>
            <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
              {month || 'No movement yet'}
            </h2>
          </div>
          <OriginChip origin="INDEXED" />
        </header>
        <DataTable columns={columns} groups={[{ rows: monthRows }]} rowKey={(r) => r.txHash + r.kind} loading={state === 'loading'} empty="No movement in this month." />
        <p className="px-5 pb-5 pt-3 text-xs leading-relaxed text-gray-500">
          Every movement of the wallet with the vaults and the strategies, from the protocol index of the on-chain events, in UTC.
          Net cash counts money in and out only: the value of what you still hold is on the Positions tab. The file holds the same
          rows and totals. On the testnet these amounts have no monetary value.
        </p>
      </section>
    </div>
  );
}

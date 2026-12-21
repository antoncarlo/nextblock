'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAccount, useChainId } from 'wagmi';
import { NbTable, TableSkeleton, type NbColumn } from '@/components/nb/Table';
import { Empty } from '@/components/nb/ui';
import { useWalletActivity } from '@/hooks/useWalletActivity';
import { useLpPositions } from '@/hooks/useLpPositions';
import { getProtocolSubgraphUrl, queryProtocolSubgraph } from '@/lib/protocol-subgraph/client';
import { statementCsv, statementFor, statementMonths, type StatementKind, type StatementRow } from '@/lib/portfolio/statement';
import { formatDay, formatDollars, formatMonth, shortAddress } from '@/lib/nb/format';
import { explorerTx } from '@/lib/nb/tx';

const STRATEGY_FLOWS = `query StrategyFlows($owner: Bytes!) {
  _meta { block { number } }
  strategyFlows(first: 1000, orderBy: timestamp, orderDirection: desc, where: { owner: $owner }) {
    kind assets shares timestamp txHash strategy { name }
  }
}`;

type RawFlow = { kind: string; assets: string; shares: string; timestamp: string; txHash: string; strategy: { name: string } | null };

const MOVEMENT: Record<StatementKind, string> = {
  deposit: 'Deposit',
  withdraw: 'Withdrawal',
  request: 'Exit request',
  claim: 'Exit collected',
  pastPremium: 'Late premium received',
  strategyDeposit: 'Strategy deposit',
  strategyWithdraw: 'Strategy withdrawal',
};

/** The wallet's deposits into and withdrawals from strategies, from the index. */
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

/** "2026-12" as "Dec 2026" */
function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return y && m ? formatMonth(Date.UTC(y, m - 1, 1) / 1000) : month;
}

/** Every movement of the wallet in one month, and the same rows as a file to keep. */
export function Statements({ hideWhenEmpty }: { hideWhenEmpty?: boolean }) {
  const { address } = useAccount();
  const chainId = useChainId();
  const { state, activity } = useWalletActivity();
  const { all } = useLpPositions();
  const strategyRows = useStrategyFlows(address);

  const rows = useMemo<StatementRow[]>(() => {
    const nameOf = (vault?: string) => all.find((p) => p.address.toLowerCase() === vault?.toLowerCase())?.name ?? (vault ? shortAddress(vault) : 'Exit queue');
    const vaultRows: StatementRow[] = activity.items.map((i) => ({
      kind: i.kind,
      product: nameOf(i.vault),
      assets: i.assets ?? null,
      shares: i.shares ?? null,
      timestamp: i.timestamp,
      txHash: i.txHash,
    }));
    return [...vaultRows, ...strategyRows];
  }, [activity.items, all, strategyRows]);

  const months = statementMonths(rows);
  const [picked, setPicked] = useState('');
  const month = picked && months.includes(picked) ? picked : (months[0] ?? '');
  const { rows: monthRows, totals } = statementFor(rows, month);

  if (hideWhenEmpty && state === 'ready' && rows.length === 0) return null;

  const download = () => {
    if (!address || !month) return;
    const blob = new Blob([statementCsv(month, monthRows, totals, address)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nextblock-statement-' + month + '-' + address.slice(2, 8).toLowerCase() + '.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const columns: NbColumn<StatementRow>[] = [
    { key: 'date', label: 'Date', cell: (r) => <span className="nb-num">{formatDay(r.timestamp)}</span> },
    { key: 'movement', label: 'Movement', cell: (r) => MOVEMENT[r.kind] },
    { key: 'vault', label: 'Vault', cell: (r) => r.product },
    { key: 'amount', label: 'Amount', align: 'right', cell: (r) => <span className="nb-num">{r.assets === null ? 'Not read' : formatDollars(r.assets)}</span> },
    {
      key: 'tx',
      label: 'Transaction',
      align: 'right',
      cell: (r) => {
        const href = explorerTx(chainId, r.txHash);
        return href ? (
          <a className="nb-link" href={href} target="_blank" rel="noopener noreferrer">
            View
          </a>
        ) : null;
      },
    },
  ];

  return (
    <section className="nb-card" aria-labelledby="statements">
      <div className="nb-card__head nb-card__head--wrap">
        <h2 id="statements" className="nb-h2">
          Statements
        </h2>
        <div className="nb-card__tools">
          {months.length > 1 && (
            <select className="nb-input nb-input--sm" aria-label="Statement month" value={month} onChange={(e) => setPicked(e.target.value)}>
              {months.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          )}
          <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={download} disabled={monthRows.length === 0}>
            Download CSV
          </button>
        </div>
      </div>

      {state === 'unavailable' ? (
        <p className="nb-notice" role="status">
          We could not load your movements. Your positions are not affected.
        </p>
      ) : state === 'loading' || state === 'idle' ? (
        <TableSkeleton rows={3} />
      ) : monthRows.length === 0 ? (
        <Empty title="No movement yet" />
      ) : (
        <NbTable columns={columns} rows={monthRows} rowKey={(r) => r.txHash + r.kind} caption={'Movements of ' + monthLabel(month)} />
      )}
    </section>
  );
}

'use client';

import { publicFigures } from '@/lib/strategy/sheet';
import { RISK_MODEL_ATTESTERS } from '@/config/riskModel';
import { useStrategyAttester } from '@/hooks/useStrategyAttester';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { OriginChip } from '@/components/ui/OriginChip';
import { StrategyBadges } from './StrategyBadges';
import { WATCHLIST_EMPTY, WatchButton } from '@/components/ui/Watch';
import { useWatchlist } from '@/hooks/useWatchlist';
import { watchedRows } from '@/lib/watchlist';
import { Sparkline } from '@/components/ui/Sparkline';
import { StrategiesEmpty } from '@/components/market/StrategiesEmpty';
import { useStrategies, useStrategySheet } from '@/hooks/useStrategies';
import { useStrategyHistory } from '@/hooks/useStrategyHistory';
import { MIN_DAYS_FOR_APY, NEW_DAYS, REPRICED_DAYS, REPRICED_MIN, signedPct, trackRecord } from '@/lib/strategy/history';
import {
  capacityLeft,
  cashShareBps,
  compareMandates,
  filterStrategies,
  fundingProgressBps,
  groupStrategies,
  sharePrice,
  sortStrategies,
  type StrategyFilter,
  type StrategyRow,
  type StrategySort,
} from '@/lib/strategy/figures';
import { formatUSDCCompact, shortenAddress } from '@/lib/formatting';
import { pct, StatusPill } from './StrategyUi';

const MAX_COMPARE = 3;

/**
 * The strategies of the Market (I-2): every published strategy, grouped by status, with
 * what its mandate fixes on-chain and what its vaults hold now. A draft is not shown to
 * investors. Target loss ratio and illustrative APY belong to the strategy sheet and the
 * risk model: they are not invented here.
 */
export function StrategyCatalogue({ status = 'all', sortBy, watchedOnly = false }: { status?: StrategyFilter; sortBy?: StrategySort; watchedOnly?: boolean } = {}) {
  const { deployed, rows, isLoading, failed } = useStrategies();
  const all = useMemo(() => rows.filter((r) => r.status !== 'draft'), [rows]);
  const { list } = useWatchlist();
  const published = useMemo(() => {
    const kept = filterStrategies(watchedOnly ? watchedRows(all, list) : all, status);
    return sortBy ? sortStrategies(kept, sortBy) : kept;
  }, [all, status, sortBy, watchedOnly, list]);
  const [picked, setPicked] = useState<string[]>([]);
  const history = useStrategyHistory(all);

  if (!deployed || (!isLoading && all.length === 0)) return <StrategiesEmpty />;

  const toggle = (a: string) =>
    setPicked((p) => (p.includes(a) ? p.filter((x) => x !== a) : p.length >= MAX_COMPARE ? p : [...p, a]));
  const chosen = published.filter((r) => picked.includes(r.address));

  const columns: Column<StrategyRow>[] = [
    {
      key: 'pick',
      header: '',
      render: (r) => (
        <input
          type="checkbox"
          aria-label={`Compare ${r.name ?? r.address}`}
          checked={picked.includes(r.address)}
          disabled={!picked.includes(r.address) && picked.length >= MAX_COMPARE}
          onChange={() => toggle(r.address)}
        />
      ),
    },
    {
      key: 'strategy',
      header: 'Strategy',
      render: (r) => (
        <span className="flex items-center gap-1">
        <WatchButton address={r.address} name={r.name ?? r.address} />
        <Link href={`/app/strategy/${r.address}`} className="block" style={{ textDecoration: 'none' }}>
          <span className="block text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 15 }}>
            {r.name ?? 'Not read'}
          </span>
          <StrategyBadges news={history.news.get(r.address.toLowerCase())} />
          <span className="block text-xs text-gray-500">
            {r.syndicate ? shortenAddress(r.syndicate) : 'syndicate not read'} · {r.heldVaults ? `${r.heldVaults.length} vaults` : 'vaults not read'}
          </span>
        </Link>
        </span>
      ),
    },
    { key: 'weight', header: 'Max weight', align: 'right', render: (r) => <span className="font-mono text-[13px]">{pct(r.mandate?.maxWeightBps)}</span> },
    {
      key: 'nav',
      header: 'USDC per nbST',
      align: 'right',
      render: (r) => {
        const p = sharePrice(r.nav, r.supply);
        return <span className="font-mono text-[13px]">{p === null ? '—' : `$${(Number(p) / 1e6).toFixed(4)}`}</span>;
      },
    },
    {
      key: 'record',
      header: 'Since start',
      align: 'right',
      render: (r) => {
        const points = history.series.get(r.address.toLowerCase()) ?? [];
        const tr = trackRecord(points);
        if (!tr) {
          return <span className="text-xs text-gray-400">{history.state === 'unavailable' ? 'Not read' : history.state === 'loading' ? '…' : 'No history yet'}</span>;
        }
        const days = Math.floor(tr.days);
        return (
          <span className="inline-flex items-center justify-end gap-2">
            <Sparkline points={points} label={`Value per nbST of ${r.name ?? r.address} since its first subscription`} />
            <span className="text-right">
              <span className="block font-mono text-[13px] text-gray-900">{signedPct(tr.sinceStart)}</span>
              <span className="block whitespace-nowrap text-[11px] text-gray-500">
                {tr.apy === null ? (days < 1 ? 'less than a day' : `${days} ${days === 1 ? 'day' : 'days'}`) : `${signedPct(tr.apy)} APY`}
              </span>
            </span>
          </span>
        );
      },
    },
    {
      key: 'aum',
      header: 'AUM / capacity',
      align: 'right',
      render: (r) => (
        <span className="font-mono text-[13px]">
          {r.nav === null ? 'Not read' : formatUSDCCompact(r.nav)} / {r.mandate ? formatUSDCCompact(r.mandate.hardCap) : '—'}
        </span>
      ),
    },
    {
      key: 'cash',
      header: 'Cash / floor',
      align: 'right',
      render: (r) => (
        <span className="font-mono text-[13px]">
          {pct(cashShareBps(r.idle, r.nav))} / {pct(r.mandate?.bufferFloorBps)}
        </span>
      ),
    },
    {
      key: 'model',
      header: 'Expected / bad year',
      align: 'right',
      render: (r) => <ModelCell row={r} />,
    },
    {
      key: 'fees',
      header: 'Fees',
      align: 'right',
      render: (r) => (
        <span className="font-mono text-[13px]">
          {pct(r.mandate?.managementFeeBps)} / {pct(r.mandate?.performanceFeeBps)}
        </span>
      ),
    },
    {
      key: 'state',
      header: 'Status',
      align: 'right',
      render: (r) =>
        r.status === 'funding' ? (
          <span className="text-xs text-gray-600">{pct(fundingProgressBps(r.nav, r.mandate?.softCap))} of soft cap</span>
        ) : r.exitsHeld ? (
          <span className="text-xs text-amber-700">Claim being decided: exits wait</span>
        ) : (
          <StatusPill status={r.status} />
        ),
    },
  ];

  const groups = groupStrategies(published).map((g) => ({ title: `${g.title} · ${g.rows.length}`, rows: g.rows }));
  const open = published.reduce((n, r) => n + (capacityLeft(r.nav, r.mandate?.hardCap) ?? 0n), 0n);

  return (
    <div className="flex flex-col gap-6">
      <section data-track-section="market_strategies" className="card-institutional overflow-hidden">
        <div className="flex flex-wrap items-end justify-between gap-3" style={{ padding: '20px 16px 8px' }}>
          <div>
            <p className="section-label" style={{ marginBottom: 4 }}>Strategies · curated by syndicates</p>
            <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22, fontWeight: 400, color: '#0F1218' }}>
              {published.length} {published.length === 1 ? 'strategy' : 'strategies'} · {formatUSDCCompact(open)} capacity open
            </h2>
            <p className="mt-1 text-xs text-gray-500">Tick two or three strategies: the comparison below follows your selection.</p>
          </div>
          <OriginChip origin="ON-CHAIN" title="Mandate, NAV, cash and status read from the strategy contracts" />
        </div>
        {failed ? (
          <p className="p-6 text-sm text-red-700">The strategy factory could not be read. Try again in a moment.</p>
        ) : (
          <DataTable columns={columns} groups={groups} rowKey={(r) => r.address} loading={isLoading} empty={watchedOnly ? WATCHLIST_EMPTY : 'No strategy has been published yet.'} />
        )}
        <p className="px-4 pb-4 pt-2 text-xs text-gray-500">
          Maximum weight, buffer floor and fees are fixed by the mandate when the strategy is created and never change. NAV, cash
          and status are read from the contracts. Since start: value per nbST against the first subscription, from hourly reads
          kept by the indexer. NEW: published less than {NEW_DAYS} days ago. RE-PRICED: the value moved by {REPRICED_MIN * 100}% or more
          within an hour in the last {REPRICED_DAYS} days. A realized yearly rate appears after {MIN_DAYS_FOR_APY} days of history. Expected return and bad year appear once the risk model (Wavenure) has attested
          the strategy&apos;s simulation on-chain, from the sheet whose content matches the hash in the mandate: model figures, not results.
        </p>
      </section>

      {chosen.length >= 2 && <Comparison rows={chosen} />}
    </div>
  );
}

/** Expected return and bad year from the strategy's verified sheet, or a dash. */
function ModelCell({ row }: { row: StrategyRow }) {
  const sheet = useStrategySheet(row.address, row.mandate?.sheetHash);
  const f = publicFigures(sheet, useStrategyAttester(row.address), RISK_MODEL_ATTESTERS);
  if (!f) return <span className="text-xs text-gray-400" title="Shown once the risk model (Wavenure) has attested the strategy's simulation">model pending</span>;
  return (
    <span className="inline-flex items-center gap-2">
      <span className="font-mono text-[13px] text-gray-900">{pct(Math.round(f.expectedReturn * 10_000))}</span>
      <span className="font-mono text-[12px] text-red-700">{pct(Math.round(f.badYear * 10_000))}</span>
      <OriginChip origin="MODELLED" title="From the strategy sheet, verified against the hash in the mandate" />
    </span>
  );
}

function Comparison({ rows }: { rows: StrategyRow[] }) {
  const lines = compareMandates(rows);
  return (
    <section className="card-institutional overflow-hidden" style={{ borderColor: 'rgba(27,58,107,0.4)' }}>
      <div style={{ padding: '20px 20px 8px' }}>
        <p className="section-label" style={{ marginBottom: 4 }}>Side-by-side comparison · {rows.length} selected</p>
        <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 20, fontWeight: 400, color: '#0F1218' }}>
          {rows.map((r) => r.name ?? 'Not read').join(' vs ')}
        </h2>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr>
              <th className="px-5 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-gray-500">Parameter</th>
              {rows.map((r) => (
                <th key={r.address} className="px-5 py-2 text-right text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                  {r.name ?? shortenAddress(r.address)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.label} style={{ background: l.kind ? 'rgba(180,83,9,0.06)' : undefined, borderTop: '1px solid rgba(15,18,24,0.06)' }}>
                <td className="px-5 py-2 text-gray-700">{l.label}</td>
                {l.values.map((v, i) => (
                  <td key={i} className="px-5 py-2 text-right font-mono text-[13px] text-gray-900">
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="px-5 pb-4 pt-2 text-xs text-gray-500">
        Shaded rows are where the mandates differ in kind, not only in degree: a higher weight per vault or fewer vaults
        means a more concentrated book.
      </p>
    </section>
  );
}

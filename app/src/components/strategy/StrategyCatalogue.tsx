'use client';

import { publicFigures } from '@/lib/strategy/sheet';
import { RISK_MODEL_ATTESTERS } from '@/config/riskModel';
import { useStrategyAttester } from '@/hooks/useStrategyAttester';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { OriginChip } from '@/components/ui/OriginChip';
import { LoadError, Status } from '@/components/nb/ui';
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
        <span className="nb-namecell">
          <WatchButton address={r.address} name={r.name ?? r.address} />
          <span>
            <Link href={`/app/strategy/${r.address}`} className="nb-link">
              {r.name ?? 'Not read'}
            </Link>
            <StrategyBadges news={history.news.get(r.address.toLowerCase())} />
            <span className="nb-sub">
              {r.syndicate ? `Syndicate ${shortenAddress(r.syndicate)}` : 'Syndicate not read'}, {r.heldVaults ? `${r.heldVaults.length} ${r.heldVaults.length === 1 ? 'vault' : 'vaults'}` : 'vaults not read'}
            </span>
          </span>
        </span>
      ),
    },
    { key: 'weight', header: 'Most in one vault', align: 'right', render: (r) => <span className="nb-num">{pct(r.mandate?.maxWeightBps)}</span> },
    {
      key: 'nav',
      header: 'USDC per nbST',
      align: 'right',
      render: (r) => {
        const p = sharePrice(r.nav, r.supply);
        return <span className="nb-num">{p === null ? 'Not read' : `$${(Number(p) / 1e6).toFixed(4)}`}</span>;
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
          return <span className="nb-sub">{history.state === 'unavailable' ? 'Not read' : history.state === 'loading' ? 'Reading' : 'No history yet'}</span>;
        }
        const days = Math.floor(tr.days);
        return (
          <span className="nb-sparkcell">
            <Sparkline points={points} label={`Value of one share of ${r.name ?? r.address} since its first deposit`} />
            <span>
              <span className="nb-num">{signedPct(tr.sinceStart)}</span>
              <span className="nb-sub">
                {tr.apy === null ? (days < 1 ? 'less than a day' : `${days} ${days === 1 ? 'day' : 'days'}`) : `${signedPct(tr.apy)} a year`}
              </span>
            </span>
          </span>
        );
      },
    },
    {
      key: 'aum',
      header: 'Held, of its limit',
      align: 'right',
      render: (r) => (
        <span className="nb-num">
          {r.nav === null ? 'Not read' : formatUSDCCompact(r.nav)} of {r.mandate ? formatUSDCCompact(r.mandate.hardCap) : 'not read'}
        </span>
      ),
    },
    {
      key: 'cash',
      header: 'Free cash, floor',
      align: 'right',
      render: (r) => (
        <span className="nb-num">
          {pct(cashShareBps(r.idle, r.nav))}, floor {pct(r.mandate?.bufferFloorBps)}
        </span>
      ),
    },
    {
      key: 'model',
      header: 'Expected yield, bad year',
      align: 'right',
      render: (r) => <ModelCell row={r} />,
    },
    {
      key: 'fees',
      header: 'Fees',
      align: 'right',
      render: (r) => (
        <span className="nb-num">
          {pct(r.mandate?.managementFeeBps)} and {pct(r.mandate?.performanceFeeBps)}
        </span>
      ),
    },
    {
      key: 'state',
      header: 'Status',
      align: 'right',
      render: (r) =>
        r.status === 'funding' ? (
          <span className="nb-sub">{pct(fundingProgressBps(r.nav, r.mandate?.softCap))} of the amount it needs to start</span>
        ) : r.exitsHeld ? (
          <Status tone="danger">Exits wait for a claim</Status>
        ) : (
          <StatusPill status={r.status} />
        ),
    },
  ];

  const groups = groupStrategies(published).map((g) => ({ title: `${g.title} (${g.rows.length})`, rows: g.rows }));
  const open = published.reduce((n, r) => n + (capacityLeft(r.nav, r.mandate?.hardCap) ?? 0n), 0n);

  return (
    <div className="nb-stack">
      <section data-track-section="market_strategies" className="nb-card">
        <div className="nb-card__head nb-card__head--wrap">
          <h2 className="nb-h2">
            {published.length} {published.length === 1 ? 'strategy' : 'strategies'}, {formatUSDCCompact(open)} still open
          </h2>
          <OriginChip origin="ON-CHAIN" title="Terms, value, cash and status are read from the strategies on chain" />
        </div>
        <p className="nb-card__lead">Tick two or three strategies to compare them below.</p>
        {failed ? (
          <LoadError />
        ) : (
          <DataTable columns={columns} groups={groups} rowKey={(r) => r.address} loading={isLoading} empty={watchedOnly ? WATCHLIST_EMPTY : 'No strategy has been published yet.'} />
        )}
        <p className="nb-sheet__note">
          The most a strategy may hold in one vault, its floor of free cash and its fees are fixed when it is created and never
          change. Value, cash and status are read on chain. Since start compares the value of one share with the first
          deposit, from hourly readings. A strategy is marked new for {NEW_DAYS} days, and re-priced when its value moved by{' '}
          {REPRICED_MIN * 100}% or more within an hour in the last {REPRICED_DAYS} days. A yearly rate appears after{' '}
          {MIN_DAYS_FOR_APY} days of history. Expected yield and bad year appear once the risk model has confirmed the
          strategy&apos;s simulation on chain: they are model figures, not results.
        </p>
      </section>

      {chosen.length >= 2 && <Comparison rows={chosen} />}
    </div>
  );
}

/** Expected return and bad year from the strategy's verified sheet, or a plain word. */
function ModelCell({ row }: { row: StrategyRow }) {
  const sheet = useStrategySheet(row.address, row.mandate?.sheetHash);
  const f = publicFigures(sheet, useStrategyAttester(row.address), RISK_MODEL_ATTESTERS);
  if (!f) {
    return (
      <span className="nb-sub" title="Shown once the risk model has confirmed the strategy's simulation">
        Model pending
      </span>
    );
  }
  return (
    <span className="nb-num">
      {pct(Math.round(f.expectedReturn * 10_000))}, {pct(Math.round(f.badYear * 10_000))}
    </span>
  );
}

function Comparison({ rows }: { rows: StrategyRow[] }) {
  const lines = compareMandates(rows);
  return (
    <section className="nb-card" aria-live="polite">
      <div className="nb-card__head">
        <h2 className="nb-h2">Side by side</h2>
      </div>
      <div className="nb-table-wrap nb-table-wrap--scroll">
        <table className="nb-table nb-table--wide nb-table--keep">
          <thead>
            <tr>
              <th scope="col">Term</th>
              {rows.map((r) => (
                <th key={r.address} scope="col" className="nb-right">
                  {r.name ?? shortenAddress(r.address)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.label}>
                <th scope="row">
                  {l.label}
                  {l.kind && <span className="nb-sub">Differs in kind</span>}
                </th>
                {l.values.map((v, i) => (
                  <td key={i} className="nb-right nb-num" data-label={rows[i]?.name ?? "Strategy"}>
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="nb-sheet__note">
        Rows marked as differing in kind are where the strategies are built differently, not only set differently: more
        in one vault, or fewer vaults, means a more concentrated book.
      </p>
    </section>
  );
}

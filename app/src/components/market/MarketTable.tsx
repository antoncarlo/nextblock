'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { WatchButton } from '@/components/ui/Watch';
import { formatUSDCCompact, shortenAddress } from '@/lib/formatting';
import { formatApyRangeBps, type OfferingTerms } from '@/lib/offering/terms';
import {
  capUsage,
  freeBufferShare,
  groupByStatus,
  type MarketRow,
  type MarketStatus,
} from '@/lib/market/figures';

const ZERO = '0x0000000000000000000000000000000000000000';

export const STATUS_LABEL: Record<MarketStatus, string> = {
  live: 'Live',
  curation: 'Open for curation',
  paused: 'Paused',
  unknown: 'Status not read',
};

const GROUP_TITLE: Record<MarketStatus, string> = {
  live: 'Live: curated by a syndicate',
  curation: 'Open for curation: no syndicate yet',
  paused: 'Paused by the Sentinel: no funds move',
  unknown: 'Status not read',
};

const STATUS_TONE: Record<MarketStatus, { color: string; background: string }> = {
  live: { color: '#047857', background: 'rgba(4,120,87,0.08)' },
  curation: { color: '#B45309', background: 'rgba(180,83,9,0.08)' },
  paused: { color: '#B91C1C', background: 'rgba(185,28,28,0.08)' },
  unknown: { color: '#4B5563', background: 'rgba(75,85,99,0.08)' },
};

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="glass-pill" style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, color: '#4A4A4A', whiteSpace: 'nowrap' }}>
      {children}
    </span>
  );
}

const NotRead = () => <span className="text-xs text-gray-400">Not read</span>;

/**
 * The vaults of the Market, grouped by status. Every figure is read from the vault
 * contracts; the APY column exists only when a curator has published offering terms.
 */
export function MarketTable({
  rows,
  loading,
  terms,
  empty,
  heldBy,
}: {
  rows: readonly MarketRow[];
  loading?: boolean;
  terms: Map<string, OfferingTerms>;
  empty: ReactNode;
  /** Strategies holding each vault (lowercase address); the column shows once any is held. */
  heldBy?: Map<string, number>;
}) {
  const showApy = rows.some((r) => terms.has(r.address.toLowerCase()));

  const columns: Column<MarketRow>[] = [
    {
      key: 'vault',
      header: 'Vault',
      render: (r) => {
        const t = terms.get(r.address.toLowerCase());
        const syndicate =
          r.manager === null ? 'Syndicate not read' : r.manager === ZERO ? 'No syndicate yet' : t?.managerName ?? shortenAddress(r.manager);
        return (
          <span className="flex items-center gap-1">
          <WatchButton address={r.address} name={r.name || r.address} />
          <Link href={`/app/vault/${r.address}`} className="block" style={{ textDecoration: 'none' }}>
            <span className="block text-[15px] text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif" }}>
              {r.name || shortenAddress(r.address)}
            </span>
            <span className="block text-xs text-gray-500">
              {syndicate}
              {r.dedicatedCedant !== null && r.dedicatedCedant !== ZERO && <> · dedicated to {shortenAddress(r.dedicatedCedant)}</>}
            </span>
          </Link>
          </span>
        );
      },
    },
    {
      key: 'book',
      header: 'Line · Geo',
      render: (r) =>
        r.lines === null || r.jurisdictions === null ? (
          <NotRead />
        ) : r.lines.length + r.jurisdictions.length === 0 ? (
          <span className="text-xs text-gray-400">No line yet</span>
        ) : (
          <span className="flex flex-wrap gap-1">
            {r.lines.map((l) => <Chip key={'l' + l}>{l}</Chip>)}
            {r.jurisdictions.map((j) => <Chip key={'j' + j}>{j}</Chip>)}
          </span>
        ),
    },
    {
      key: 'portfolios',
      header: 'Portfolios',
      align: 'right',
      render: (r) => (r.portfolios === null ? <NotRead /> : <span className="tabular-nums">{r.portfolios}</span>),
    },
    {
      key: 'expected',
      header: 'Exp. yield',
      align: 'right',
      render: (r) =>
        r.expectedYield === null ? (
          <NotRead />
        ) : (
          <span
            className="tabular-nums text-gray-700"
            title="Yearly, on the vault's capital, from the premium already received and still to earn, if no claim is paid. Each premium is taken as paid at the start of its cover."
          >
            {(r.expectedYield * 100).toFixed(2)}%
          </span>
        ),
    },
    ...(showApy
      ? [
          {
            key: 'apy',
            header: 'Illustr. APY',
            align: 'right' as const,
            render: (r: MarketRow) => {
              const t = terms.get(r.address.toLowerCase());
              return t ? (
                <span className="tabular-nums text-gray-700" title="Illustrative, set by the issuer">
                  {formatApyRangeBps(t.targetApyMinBps, t.targetApyMaxBps)}
                </span>
              ) : (
                <span className="text-gray-400">—</span>
              );
            },
          },
        ]
      : []),
    {
      key: 'tvl',
      header: 'TVL / Capacity',
      align: 'right',
      render: (r) => {
        if (r.tvl === null) return <NotRead />;
        const use = capUsage(r.entry, r.cap);
        return (
          <span className="block tabular-nums">
            {formatUSDCCompact(r.tvl)} <span className="text-gray-400">/ {r.cap === null ? '—' : r.cap === 0n ? 'No cap' : formatUSDCCompact(r.cap)}</span>
            {use !== null && (
              <span className="mt-1 block h-1 w-full overflow-hidden rounded-full" style={{ background: 'rgba(15,18,24,0.08)' }}>
                <span className="block h-full rounded-full" style={{ width: `${Math.min(use, 1) * 100}%`, background: '#1B3A6B' }} />
              </span>
            )}
          </span>
        );
      },
    },
    {
      key: 'buffer',
      header: 'Free buffer',
      align: 'right',
      render: (r) => {
        const share = freeBufferShare(r.freeBuffer, r.tvl);
        return (
          <span className="block tabular-nums">
            {r.freeBuffer === null ? <NotRead /> : share === null ? <span className="text-gray-400">—</span> : pct(share)}
            {r.bufferBps !== null && (
              <span className="block text-[11px] text-gray-400">floor {(Number(r.bufferBps) / 100).toFixed(0)}%</span>
            )}
          </span>
        );
      },
    },
    ...(heldBy && heldBy.size > 0
      ? [
          {
            key: 'heldBy',
            header: 'Held by',
            align: 'right' as const,
            render: (r: MarketRow) => {
              const n = heldBy.get(r.address.toLowerCase()) ?? 0;
              return <span className="text-xs text-gray-700">{n === 0 ? '—' : n === 1 ? '1 strategy' : `${n} strategies`}</span>;
            },
          },
        ]
      : []),
    {
      key: 'status',
      header: 'Status',
      align: 'right',
      render: (r) => (
        <span
          className="glass-pill"
          style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.06em', padding: '2px 8px', borderRadius: 999, textTransform: 'uppercase', whiteSpace: 'nowrap', ...STATUS_TONE[r.status] }}
        >
          {STATUS_LABEL[r.status]}
        </span>
      ),
    },
  ];

  return (
    <>
      <DataTable
        columns={columns}
        groups={groupByStatus(rows).map((g) => ({ title: `${GROUP_TITLE[g.status]} · ${g.rows.length}`, rows: g.rows }))}
        rowKey={(r) => r.address}
        loading={loading}
        empty={empty}
      />
      <p className="border-t px-4 py-3 text-[11px] leading-relaxed text-gray-500" style={{ borderColor: 'rgba(15,18,24,0.06)' }}>
        TVL, capacity, buffer, lines and status are read from the vault contracts on Base Sepolia. Free buffer is
        the cash not reserved for lines, claims, unearned premium or fees: it is what pays an exit first.
        {showApy &&
          " The APY range is illustrative, set by the vault's curator: it is not measured performance and not a promise of yield. Capital is at risk."}
      </p>
    </>
  );
}

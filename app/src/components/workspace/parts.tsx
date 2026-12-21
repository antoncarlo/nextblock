'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { NbTable, TableSkeleton, type NbColumn } from '@/components/nb/Table';
import { Bar, Empty, LoadError, Status } from '@/components/nb/ui';
import { CLAIM_STATUS_LABEL, type ClaimView } from '@/hooks/useClaimLifecycle';
import { STRUCTURE_LABEL, type PortfolioView } from '@/hooks/usePortfolioRegistry';
import type { MarketRow } from '@/lib/market/figures';
import { formatDay, formatDollars, formatShare, shortAddress } from '@/lib/nb/format';
import { freeCashShare } from '@/lib/transparency/record';
import { belowFloor, portfolioFacts, portfolioTone, portfolioWord } from '@/lib/workspace/figures';
import { formatUSDCCompact } from '@/lib/formatting';

export function Field({ label, hint, wide = false, children }: { label: string; hint?: string; wide?: boolean; children: (id: string) => ReactNode }) {
  const id = 'ws-' + label.toLowerCase().replace(/[^a-z]+/g, '-');
  return (
    <div className={wide ? 'nb-field nb-field--wide' : 'nb-field'}>
      <label className="nb-label" htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {hint && <p className="nb-hint">{hint}</p>}
    </div>
  );
}

export const portfolioName = (p: Pick<PortfolioView, 'name' | 'portfolioId'>) => p.name || 'Portfolio ' + p.portfolioId.toString();

export function PortfolioStatus({ status }: { status: number }) {
  return <Status tone={portfolioTone(status)}>{portfolioWord(status)}</Status>;
}

/** One row per portfolio: what it is, its two figures, and the one thing to do with it. */
export function PortfolioQueue({ portfolios, action, base }: { portfolios: readonly PortfolioView[]; action: string; base: string }) {
  return (
    <ul className="nb-pos-list">
      {portfolios.map((p) => (
        <li key={p.portfolioId.toString()} className="nb-pos nb-pos--row">
          <div>
            <h3 className="nb-pos__name nb-pos__name--sans">{portfolioName(p)}</h3>
            <p className="nb-hint">
              {portfolioFacts({ structure: STRUCTURE_LABEL[p.structureType] ?? '', jurisdiction: p.jurisdiction, inception: p.inceptionTime, expiry: p.expiryTime })}
            </p>
          </div>
          <dl className="nb-pos__figs nb-pos__figs--pair">
            <div>
              <dt>Cover limit</dt>
              <dd>{formatDollars(p.coverageLimit)}</dd>
            </div>
            <div>
              <dt>Premium</dt>
              <dd>{formatDollars(p.cededPremium)}</dd>
            </div>
          </dl>
          <div className="nb-pos__actions">
            <Link href={base + '/' + p.portfolioId.toString()} className="nb-btn nb-btn--primary nb-btn--sm">
              {action}
              <span className="nb-sr"> {portfolioName(p)}</span>
            </Link>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Portfolio, Status, Cover, Premium, Cover until. */
export function PortfolioTable({ portfolios, href, caption }: { portfolios: readonly PortfolioView[]; href?: (p: PortfolioView) => string; caption: string }) {
  const columns: NbColumn<PortfolioView>[] = [
    {
      key: 'portfolio',
      label: 'Portfolio',
      cell: (p) =>
        href ? (
          <Link href={href(p)} className="nb-table__link">
            {portfolioName(p)}
          </Link>
        ) : (
          portfolioName(p)
        ),
    },
    { key: 'status', label: 'Status', cell: (p) => portfolioWord(p.status) },
    { key: 'cover', label: 'Cover', align: 'right', cell: (p) => formatDollars(p.coverageLimit) },
    { key: 'premium', label: 'Premium', align: 'right', cell: (p) => formatDollars(p.cededPremium) },
    { key: 'until', label: 'Cover until', align: 'right', cell: (p) => formatDay(p.expiryTime) },
  ];
  return <NbTable columns={columns} rows={portfolios} rowKey={(p) => p.portfolioId.toString()} caption={caption} />;
}

/** Claim, Vault, Amount, Status. The vault carries the name the Market gives it. */
export function ClaimsTable({
  claims,
  nameOf,
  loading,
  failed,
  empty,
  caption,
}: {
  claims: readonly ClaimView[];
  nameOf: (vault: string) => string | null;
  loading: boolean;
  failed?: boolean;
  empty: string;
  caption: string;
}) {
  if (failed) return <LoadError />;
  if (loading && claims.length === 0) return <TableSkeleton rows={3} />;
  if (claims.length === 0) return <Empty title={empty} />;
  const columns: NbColumn<ClaimView>[] = [
    { key: 'claim', label: 'Claim', cell: (c) => <span className="nb-num">#{c.claimId.toString()}</span> },
    {
      key: 'vault',
      label: 'Vault',
      cell: (c) => (
        <Link href={'/app/vault/' + c.vault} className="nb-table__link">
          {nameOf(c.vault) ?? shortAddress(c.vault)}
        </Link>
      ),
    },
    { key: 'amount', label: 'Amount', align: 'right', cell: (c) => formatDollars(c.requestedAmount) },
    { key: 'status', label: 'Status', align: 'right', cell: (c) => CLAIM_STATUS_LABEL[c.status] ?? 'Not read' },
  ];
  return <NbTable columns={columns} rows={claims} rowKey={(c) => c.claimId.toString()} caption={caption} />;
}

/** A vault as its Syndicate sees it: size, free cash against the floor it must keep. */
export function VaultLines({ rows }: { rows: readonly MarketRow[] }) {
  return (
    <ul className="nb-vaultlines">
      {rows.map((r) => {
        const free = freeCashShare(r);
        const floor = r.bufferBps === null ? undefined : Number(r.bufferBps) / 10_000;
        const low = belowFloor(free, r.bufferBps);
        return (
          <li key={r.address}>
            <div className="nb-vaultlines__head">
              <Link href={'/app/vault/' + r.address + '/manage'}>{r.name || shortAddress(r.address)}</Link>
              <span className="nb-num">{r.tvl === null ? 'Not read' : formatUSDCCompact(r.tvl)}</span>
            </div>
            {free !== null && <Bar value={free * 100} mark={floor === undefined ? undefined : floor * 100} thin />}
            <p className="nb-hint" data-low={low || undefined}>
              {free === null ? (r.tvl === 0n ? 'No capital yet' : 'Free cash not read') : formatShare(free) + ' free' + (low ? ' ' + String.fromCharCode(183) + ' below the floor' : '')}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/** A long list a page at a time: the first rows, then more on request. */
export function usePaged<T>(rows: readonly T[], size: number) {
  const [limit, setLimit] = useState(size);
  const shown = rows.slice(0, limit);
  const more =
    rows.length > limit ? (
      <button type="button" className="nb-link nb-card__more" onClick={() => setLimit((n) => n + size)}>
        {'Show ' + Math.min(size, rows.length - limit) + ' more of ' + rows.length}
      </button>
    ) : null;
  return { shown, more };
}

export const COVER_STEPS = ['Submit terms and documents', 'Syndicate reviews', 'Pay the premium', 'Cover starts'] as const;

/** The transaction's own answer, said once and in plain words. */
export function ActionNotice({ error, done, wrongNetwork }: { error: string | null; done: boolean; wrongNetwork: boolean }) {
  if (wrongNetwork) {
    return (
      <p className="nb-notice" role="status">
        Your wallet is on another network. Switch to Base Sepolia to continue.
      </p>
    );
  }
  if (error) {
    return (
      <p className="nb-notice nb-notice--danger" role="alert">
        {error}
      </p>
    );
  }
  if (done) {
    return (
      <p className="nb-notice" role="status">
        Confirmed on chain.
      </p>
    );
  }
  return null;
}

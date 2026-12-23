'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { LendingMarketPanel, type MarketSide } from '@/components/lending/LendingMarketPanel';
import { NbTable, TableSkeleton, type NbColumn } from '@/components/nb/Table';
import { Tabs, useNbTab } from '@/components/nb/Tabs';
import { Empty, Status } from '@/components/nb/ui';
import { useLendingMarkets, type LendingMarketRow } from '@/hooks/useLendingMarkets';
import { formatShare, shortAddress } from '@/lib/nb/format';
import { formatUSDCCompact } from '@/lib/formatting';

const TABS = [
  { id: 'lend', label: 'Lend' },
  { id: 'borrow', label: 'Borrow' },
] as const;

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * Every lending market, one per vault, and the two sides of the one that is open. The tab and
 * the market are in the address: ?tab=borrow&market=0x…, where the market may also be named by
 * the vault whose shares it takes.
 */
export function LendScreen() {
  const side = useNbTab(TABS) as MarketSide;
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { rows, loading, unread } = useLendingMarkets();
  const [busy, setBusy] = useState(false);
  const onBusyChange = useCallback((value: boolean) => setBusy(value), []);

  const asked = params.get('market');
  const open = rows.find((r) => same(r.market, asked) || same(r.vault, asked)) ?? rows[0];

  const show = (row: LendingMarketRow, target: 'market-details' | 'lend-amount') => {
    const next = new URLSearchParams(params.toString());
    next.set('market', row.market);
    router.replace(pathname + '?' + next.toString(), { scroll: false });
    // The panel of another market is on the page at the next frame.
    requestAnimationFrame(() => {
      const el = document.getElementById(target);
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'center' });
      el?.focus({ preventScroll: true });
    });
  };

  const verb = side === 'lend' ? 'Lend' : 'Borrow';
  const nameOf = (r: LendingMarketRow) => r.name ?? shortAddress(r.vault);
  const columns: NbColumn<LendingMarketRow>[] = [
    {
      key: 'vault',
      label: 'Collateral vault',
      cell: (r) => (
        <span className="nb-lendrow">
          <Link href={'/app/vault/' + r.vault} className="nb-table__link">
            {nameOf(r)}
          </Link>
          {r.paused && <Status tone="danger">Paused</Status>}
        </span>
      ),
    },
    { key: 'apy', label: 'Lend APY', align: 'right', cell: (r) => (r.apy === null ? 'Not read' : formatShare(r.apy, 2)) },
    { key: 'supplied', label: 'Supplied', align: 'right', cell: (r) => formatUSDCCompact(r.supplied) },
    { key: 'available', label: 'Available to borrow', align: 'right', cell: (r) => formatUSDCCompact(r.available) },
    { key: 'utilization', label: 'Utilization', align: 'right', cell: (r) => formatShare(r.utilization) },
    {
      key: 'actions',
      label: 'Actions',
      align: 'right',
      cell: (r) => (
        <span className="nb-lendrow nb-lendrow--end">
          <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" disabled={busy} aria-label={'Details of the market of ' + nameOf(r)} onClick={() => show(r, 'market-details')}>
            Details
          </button>
          <button type="button" className="nb-btn nb-btn--primary nb-btn--sm" disabled={busy} aria-label={verb + ' in the market of ' + nameOf(r)} onClick={() => show(r, 'lend-amount')}>
            {verb}
          </button>
        </span>
      ),
    },
  ];

  return (
    <>
      <Tabs tabs={TABS} label="Sides of the market" />
      <div className="nb-wrap nb-body nb-stack" data-track-section="lend_market">
        <section className="nb-card" aria-labelledby="lend-markets">
          <div className="nb-card__head">
            <h2 id="lend-markets" className="nb-h2">
              Markets
            </h2>
          </div>
          {loading ? (
            <TableSkeleton rows={2} />
          ) : rows.length > 0 ? (
            <NbTable columns={columns} rows={rows} rowKey={(r) => r.market} caption="The lending markets, one for each vault accepted as collateral" />
          ) : unread === 0 ? (
            <Empty title="No market is open on this network yet" />
          ) : null}
          {unread > 0 && (
            <p className="nb-notice" role="status">
              {unread === 1 ? 'One market did not answer and is not in the list.' : unread + ' markets did not answer and are not in the list.'}
            </p>
          )}
          <p className="nb-hint nb-lendnote">
            Each market takes the shares of one vault as collateral and lends USDC. A loss stays with those who lent in that market. The rate changes with
            every loan and is not a promise.
          </p>
        </section>

        {open && <LendingMarketPanel key={open.market} marketAddress={open.market} vaultName={open.name} side={side} onBusyChange={onBusyChange} />}
      </div>
    </>
  );
}

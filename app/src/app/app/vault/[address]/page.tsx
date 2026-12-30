'use client';

import { Suspense, use, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAccount, useChainId } from 'wagmi';
import { Intro, Figures } from '@/components/nb/Intro';
import { Tabs, useNbTab, type NbTab } from '@/components/nb/Tabs';
import { NbTable, TableSkeleton, type NbColumn } from '@/components/nb/Table';
import { Badge, Bar, Crumb, Empty, LoadError, SourceLabel, Status } from '@/components/nb/ui';
import { Reveal } from '@/components/nb/Reveal';
import { CoverTimeline } from '@/components/vault/CoverTimeline';
import { DepositPanel, vaultRisks } from '@/components/vault/DepositPanel';
import { TreatyPanel } from '@/components/treaty/TreatyPanel';
import { VaultDedicationNotice } from '@/components/vault/VaultDedicationNotice';
import { WatchButton } from '@/components/ui/Watch';
import { useExitHold } from '@/components/deposit/ExitHoldNotice';
import { useExitCadence } from '@/hooks/useExitCadence';
import { useVaultInfoSafe } from '@/hooks/useVaultData';
import { useTreaties } from '@/hooks/useTreaties';
import { useVaultLines, type VaultLine } from '@/hooks/useVaultLines';
import { useVaultFigures } from '@/hooks/useVaultFigures';
import { useVaultYield } from '@/hooks/useVaultYield';
import { useVaultActivity } from '@/hooks/useVaultActivity';
import { useVaultPerformanceFee } from '@/hooks/useVaultPerformanceFee';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { useOfferingTerms } from '@/hooks/useOfferingTerms';
import { useEnsName } from '@/hooks/useEns';
import { useLendingMarkets } from '@/hooks/useLendingMarkets';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { performanceFeeShort } from '@/lib/fees/performance';
import { engravingForLine } from '@/lib/nb/engravings';
import { formatDay, formatDollars, formatShare, shortAddress } from '@/lib/nb/format';
import { explorerTx } from '@/lib/nb/tx';
import { formatFeeBps, getSharePriceNumber } from '@/lib/formatting';
import type { VaultActivityGroup, VaultActivityRow } from '@/lib/vault/activity';

const TABS: readonly NbTab[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'portfolios', label: 'Portfolios' },
  { id: 'risk', label: 'Risk' },
  { id: 'activity', label: 'Activity' },
];

/** Where the seven older tabs went, for the links that still name them. */
const OLD_TABS: Record<string, string> = { performance: 'overview', position: 'overview', allocation: 'portfolios', policies: 'portfolios' };

const ZERO_ADDRESS = /^0x0{40}$/i;

export default function VaultDetailPage({ params }: { params: Promise<{ address: string }> }) {
  // The selected tab lives in the address, which needs a Suspense boundary.
  return (
    <Suspense fallback={<VaultSkeleton />}>
      <VaultDetail params={params} />
    </Suspense>
  );
}

function VaultDetail({ params }: { params: Promise<{ address: string }> }) {
  const vault = use(params).address as `0x${string}`;
  const { address: user, isConnected } = useAccount();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const tab = useNbTab(TABS);
  const now = Number(useNowSeconds());

  const info = useVaultInfoSafe(vault);
  const { terms } = useOfferingTerms();
  const book = useVaultLines(vault, { proposals: false });
  const figures = useVaultFigures(vault);
  const earns = useVaultYield(vault);
  const fee = useVaultPerformanceFee(vault);
  const access = useProtocolAccess();
  const hold = useExitHold(vault);
  const cadence = useExitCadence([vault]);
  const treaties = useTreaties(vault, user);
  // In its first raise a vault takes money only for the treaty, and there is nothing to withdraw.
  const firstRaise = treaties.rows.some((r) => r.status === 'raising' && r.previous === 0n);

  const raw = info.data as unknown as [string, `0x${string}`, bigint, bigint, bigint, bigint, bigint] | undefined;
  const manager = raw?.[1];
  const { ensName } = useEnsName(manager);

  // A link to one of the older tabs opens the tab that took its content.
  const asked = search.get('tab');
  useEffect(() => {
    if (!asked || !OLD_TABS[asked]) return;
    const next = new URLSearchParams(search.toString());
    next.set('tab', OLD_TABS[asked]);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }, [asked, pathname, router, search]);

  if (info.isLoading) return <VaultSkeleton />;

  if (!raw) {
    return (
      <>
        <Intro>
          <Crumb href="/app" parent="Market" current={`Vault ${shortAddress(vault)}`} />
          <h1 className="nb-title nb-title--vault">Vault {shortAddress(vault)}</h1>
        </Intro>
        <div className="nb-wrap nb-body">
          <LoadError onRetry={() => router.refresh()} />
        </div>
      </>
    );
  }

  const [name, , assets, shares, , bufferBps, feeBps] = raw;
  const unmanaged = !manager || ZERO_ADDRESS.test(manager);
  const syndicate = unmanaged ? null : terms.get(vault.toLowerCase())?.managerName || ensName || shortAddress(manager);
  const isSyndicate = Boolean(isConnected && user && manager && user.toLowerCase() === manager.toLowerCase());
  const canManage = isSyndicate || (isConnected && access.status === 'onchain' && (access.isAllocator || access.isOwner));

  const lines = book.held.filter((l) => l.line > 0n || l.premium > 0n);
  const mainLine = [...lines].sort((a, b) => (a.line === b.line ? 0 : a.line > b.line ? -1 : 1))[0]?.portfolio.lineOfBusiness;
  const navText = `$${getSharePriceNumber(assets, shares).toFixed(6)}`;
  const free = figures.accounting?.availableBuffer ?? null;
  const freeShare = free !== null && assets > 0n ? Number((free * 10_000n) / assets) / 10_000 : null;
  const floor = Number(bufferBps) / 10_000;
  const status = hold.paused ? ({ label: 'Paused', tone: 'danger' } as const) : unmanaged ? ({ label: 'No Syndicate yet', tone: 'neutral' } as const) : ({ label: 'Live', tone: 'positive' } as const);
  const expected = earns.yield?.expectedAnnualized ?? null;

  return (
    <>
      <Intro image={engravingForLine(mainLine)}>
        <Crumb href="/app" parent="Market" current={name} />
        <h1 className="nb-title nb-title--vault">{name}</h1>
        <div className="nb-intro__meta">
          <Badge>Single vault</Badge>
          <Status tone={status.tone}>{status.label}</Status>
          {syndicate && <span>Managed by {syndicate}</span>}
          <WatchButton address={vault} name={name} size={18} dark />
          {canManage && (
            <Link href={`/app/vault/${vault}/manage`} className="nb-link">
              Manage vault
            </Link>
          )}
        </div>
        <Figures
          items={[
            { label: 'Expected yield', value: expected === null ? 'Not read' : `${formatShare(expected, 2)} a year` },
            { label: 'TVL', value: formatDollars(assets) },
            { label: 'Exit liquidity', value: freeShare === null ? 'Not read' : `${formatShare(freeShare)} free` },
            { label: 'NAV per share', value: navText },
          ]}
        />
      </Intro>

      <Tabs tabs={TABS} label="Vault sections" />

      <div className="nb-wrap nb-body nb-cols">
        <div className="nb-stack">
          {tab === 'portfolios' ? (
            <PortfoliosTab book={book} />
          ) : tab === 'risk' ? (
            <section className="nb-card">
              <h2 className="nb-h2">Risks</h2>
              <ul className="nb-risks">
                {vaultRisks(cadence).map((risk) => (
                  <li key={risk.title}>
                    <strong>{risk.title}</strong>
                    <span>{risk.body}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : tab === 'activity' ? (
            <ActivityTab vault={vault} />
          ) : (
            <>
              {earns.yield ? (
                <Reveal>
                  <CoverTimeline
                    now={now}
                    toEarn={earns.yield.premiumToEarn}
                    earned={earns.yield.premiumEarned}
                    rows={lines
                      .filter((l) => l.premium > 0n)
                      .map((l) => ({
                        id: l.portfolio.portfolioId.toString(),
                        name: l.portfolio.name || `Portfolio ${l.portfolio.portfolioId.toString()}`,
                        premium: l.premium,
                        inception: Number(l.portfolio.inceptionTime),
                        expiry: Number(l.portfolio.expiryTime),
                      }))}
                  />
                </Reveal>
              ) : book.isUnavailable ? (
                <section className="nb-card">
                  <LoadError onRetry={book.refetch} />
                </section>
              ) : (
                <span className="nb-skel" style={{ height: 320 }} aria-hidden="true" />
              )}

              <Reveal as="section" className="nb-card">
                <h2 className="nb-h2" style={{ marginBottom: 20 }}>
                  What this vault earns
                </h2>
                <div className="nb-tiles">
                  <div className="nb-tile">
                    <p className="nb-tile__label">
                      Expected yield <SourceLabel kind="ESTIMATE" />
                    </p>
                    <p className="nb-tile__value">{expected === null ? 'Not read' : formatShare(expected, 2)}</p>
                  </div>
                  <div className="nb-tile">
                    <p className="nb-tile__label">
                      Capital at work <SourceLabel kind="COMPUTED" />
                    </p>
                    <p className="nb-tile__value">{earns.capitalAtWork ? formatShare(earns.capitalAtWork.share) : 'Not read'}</p>
                  </div>
                </div>
                <dl className="nb-rows" style={{ marginTop: 20 }}>
                  <div>
                    <dt>Management fee</dt>
                    <dd>{formatFeeBps(feeBps)} a year</dd>
                  </div>
                  {!fee.isLoading && (
                    <div>
                      <dt>Performance fee</dt>
                      <dd>{performanceFeeShort(fee)}</dd>
                    </div>
                  )}
                </dl>
              </Reveal>

              <Reveal as="section" className="nb-card">
                <div className="nb-card__head">
                  <h2 className="nb-h2">Capital and exits</h2>
                  <span className="nb-muted" style={{ fontSize: 14 }}>
                    Buffer floor {formatShare(floor, 0)}
                  </span>
                </div>
                {free === null || figures.accounting === null ? (
                  <span className="nb-skel" style={{ height: 56 }} aria-hidden="true" />
                ) : (
                  <>
                    <Bar value={(freeShare ?? 0) * 100} mark={floor * 100} />
                    <ul className="nb-legend">
                      <li>
                        <span className="nb-legend__key" style={{ background: 'var(--nb-navy)' }} aria-hidden="true" />
                        Free cash <strong>{formatDollars(free)}</strong>
                      </li>
                      <li>
                        <span className="nb-legend__key" style={{ background: 'var(--nb-lavender)' }} aria-hidden="true" />
                        Committed to cover <strong>{formatDollars(figures.accounting.portfolioAllocated)}</strong>
                      </li>
                      <li>
                        <span className="nb-legend__key" style={{ background: 'var(--nb-gold)' }} aria-hidden="true" />
                        Floor, kept for exits <strong>{formatShare(floor, 0)} of TVL</strong>
                      </li>
                    </ul>
                  </>
                )}
              </Reveal>

              <VaultDedicationNotice vaultAddress={vault} />

              <Reveal as="section" className="nb-card">
                <h2 className="nb-h2" style={{ marginBottom: 20 }}>
                  Lines on portfolios
                </h2>
                <LinesTable book={book} lines={lines} />
              </Reveal>
            </>
          )}
        </div>

        <aside className="nb-side">
          <TreatyPanel vault={vault} user={user} now={now} rows={treaties.rows} refetch={treaties.refetch} />
          {!firstRaise && <DepositPanel vault={vault} name={name} navText={navText} now={now} />}
          <BorrowNote vault={vault} />
        </aside>
      </div>
    </>
  );
}

type Book = ReturnType<typeof useVaultLines>;

const portfolioName = (l: VaultLine) => l.portfolio.name || `Portfolio ${l.portfolio.portfolioId.toString()}`;

function LinesTable({ book, lines }: { book: Book; lines: VaultLine[] }) {
  if (book.isUnavailable) return <LoadError onRetry={book.refetch} />;
  if (book.isLoading) return <TableSkeleton />;
  if (lines.length === 0) return <Empty title="No portfolio on cover yet" />;
  const columns: NbColumn<VaultLine>[] = [
    { key: 'portfolio', label: 'Portfolio', cell: (l) => <strong style={{ fontWeight: 500 }}>{portfolioName(l)}</strong> },
    { key: 'line', label: 'Line', align: 'right', cell: (l) => formatDollars(l.line) },
    { key: 'premium', label: 'Premium received', align: 'right', cell: (l) => formatDollars(l.premium) },
    { key: 'until', label: 'Cover until', align: 'right', cell: (l) => formatDay(l.portfolio.expiryTime) },
  ];
  return <NbTable columns={columns} rows={lines} rowKey={(l) => l.portfolio.portfolioId.toString()} caption="Lines on portfolios" />;
}

function PortfoliosTab({ book }: { book: Book }) {
  const held = book.held;
  const exposure = useMemo(() => {
    const byLine = new Map<string, bigint>();
    let total = 0n;
    for (const l of held) {
      if (l.line === 0n) continue;
      const key = l.portfolio.lineOfBusiness.trim() || 'Other';
      byLine.set(key, (byLine.get(key) ?? 0n) + l.line);
      total += l.line;
    }
    return [...byLine.entries()]
      .map(([line, amount]) => ({ line, share: total > 0n ? Number((amount * 10_000n) / total) / 10_000 : 0 }))
      .sort((a, b) => b.share - a.share);
  }, [held]);

  const columns: NbColumn<VaultLine>[] = [
    { key: 'portfolio', label: 'Portfolio', cell: (l) => <strong style={{ fontWeight: 500 }}>{portfolioName(l)}</strong> },
    { key: 'line', label: 'Line', cell: (l) => l.portfolio.lineOfBusiness || 'Not stated' },
    { key: 'country', label: 'Country', cell: (l) => l.portfolio.jurisdiction || 'Not stated' },
    { key: 'cover', label: 'Cover', align: 'right', cell: (l) => formatDollars(l.line) },
    { key: 'premium', label: 'Premium', align: 'right', cell: (l) => formatDollars(l.premium) },
    { key: 'until', label: 'Until', align: 'right', cell: (l) => formatDay(l.portfolio.expiryTime) },
  ];

  return (
    <>
      <section className="nb-card">
        <h2 className="nb-h2" style={{ marginBottom: 20 }}>
          Portfolios on cover
        </h2>
        {book.isUnavailable ? (
          <LoadError onRetry={book.refetch} />
        ) : book.isLoading ? (
          <TableSkeleton />
        ) : held.length === 0 ? (
          <Empty title="No portfolio on cover yet" />
        ) : (
          <NbTable columns={columns} rows={held} rowKey={(l) => l.portfolio.portfolioId.toString()} caption="Portfolios on cover" />
        )}
      </section>
      {exposure.length > 0 && (
        <section className="nb-card">
          <h2 className="nb-h2" style={{ marginBottom: 12 }}>
            Exposure by line
          </h2>
          <ul className="nb-exposure">
            {exposure.map((e) => (
              <li key={e.line}>
                <p>
                  <span>{e.line}</span>
                  <strong>{formatShare(e.share)}</strong>
                </p>
                <Bar value={e.share * 100} thin />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

const ACTIVITY_FILTERS: ReadonlyArray<{ id: 'all' | VaultActivityGroup; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'capital', label: 'Deposits' },
  { id: 'premium', label: 'Premiums' },
  { id: 'claims', label: 'Claims' },
];
const PAGE = 20;

/** "Claim #406 filed": a claim event names its claim. */
function eventText(r: VaultActivityRow): string {
  if (r.claimId !== null && r.label.startsWith('Claim ')) return `Claim #${r.claimId.toString()} ${r.label.slice(6)}`;
  return r.label;
}

function ActivityTab({ vault }: { vault: `0x${string}` }) {
  const { rows, loading, unavailable } = useVaultActivity(vault);
  const chainId = useChainId();
  const [filter, setFilter] = useState<'all' | VaultActivityGroup>('all');
  const [shown, setShown] = useState(PAGE);
  const kept = filter === 'all' ? rows : rows.filter((r) => r.group === filter);

  const columns: NbColumn<VaultActivityRow>[] = [
    { key: 'date', label: 'Date', cell: (r) => formatDay(r.timestamp) },
    {
      key: 'event',
      label: 'Event',
      cell: (r) => {
        const href = explorerTx(chainId, r.txHash);
        return href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className="nb-link" style={{ fontWeight: 400 }}>
            {eventText(r)}
          </a>
        ) : (
          eventText(r)
        );
      },
    },
    { key: 'amount', label: 'Amount', align: 'right', cell: (r) => (r.amount === null ? 'Not read' : formatDollars(r.amount)) },
  ];

  return (
    <section className="nb-card">
      <h2 className="nb-h2" style={{ marginBottom: 16 }}>
        Activity
      </h2>
      <div role="group" aria-label="Filter activity" className="nb-chips">
        {ACTIVITY_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className="nb-chip"
            aria-pressed={filter === f.id}
            onClick={() => {
              setFilter(f.id);
              setShown(PAGE);
            }}
          >
            {f.label}
          </button>
        ))}
      </div>
      {unavailable ? (
        <LoadError />
      ) : loading ? (
        <TableSkeleton rows={6} />
      ) : kept.length === 0 ? (
        <Empty title={rows.length === 0 ? 'No activity yet' : 'Nothing of this kind yet'} />
      ) : (
        <>
          <NbTable columns={columns} rows={kept.slice(0, shown)} rowKey={(r) => r.id} caption="Vault activity" />
          {kept.length > shown && (
            <button type="button" className="nb-link" style={{ marginTop: 16 }} onClick={() => setShown((n) => n + PAGE)}>
              Show more
            </button>
          )}
        </>
      )}
    </section>
  );
}

function VaultSkeleton() {
  return (
    <>
      <Intro>
        <span className="nb-skel" style={{ width: 220, height: 18, opacity: 0.25 }} aria-hidden="true" />
        <span className="nb-skel" style={{ width: 'min(560px, 80%)', height: 44, marginTop: 20, opacity: 0.25 }} aria-hidden="true" />
        <span className="nb-skel" style={{ width: 'min(640px, 90%)', height: 52, marginTop: 36, opacity: 0.25 }} aria-hidden="true" />
      </Intro>
      <div className="nb-wrap nb-body nb-cols" aria-hidden="true">
        <div className="nb-stack">
          <span className="nb-skel" style={{ height: 320 }} />
          <span className="nb-skel" style={{ height: 160 }} />
        </div>
        <span className="nb-skel" style={{ height: 380 }} />
      </div>
    </>
  );
}

/** Shown only on a vault whose shares a lending market takes as collateral. */
function BorrowNote({ vault }: { vault: `0x${string}` }) {
  const { rows } = useLendingMarkets();
  if (!rows.some((r) => r.vault.toLowerCase() === vault.toLowerCase())) return null;
  return (
    <section className="nb-card nb-borrownote" aria-labelledby="borrow-note">
      <h2 id="borrow-note" className="nb-h3">
        Borrow against these shares
      </h2>
      <p>
        The shares of this vault are accepted as collateral. Once you hold them you can borrow USDC against them and
        keep the position.
      </p>
      <Link href={'/app/lend?tab=borrow&market=' + vault} className="nb-btn nb-btn--secondary nb-btn--sm">
        Borrow
      </Link>
    </section>
  );
}

'use client';

import { Suspense, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQueries } from '@tanstack/react-query';
import { useVaultAddresses } from '@/hooks/useVaultData';
import { useMarketVaults } from '@/hooks/useMarketVaults';
import { useWhitelistedCount, WHITELISTED_CAP } from '@/hooks/useWhitelistedCount';
import { useOfferingTerms } from '@/hooks/useOfferingTerms';
import { useStrategies } from '@/hooks/useStrategies';
import { useWatchlist } from '@/hooks/useWatchlist';
import { Intro } from '@/components/nb/Intro';
import { NbTable, TableSkeleton, type NbColumn } from '@/components/nb/Table';
import { Accordion, Badge, Empty, LoadError } from '@/components/nb/ui';
import { MarketBar, useMarketChoice } from '@/components/market/MarketControls';
import { VaultCard, VaultCardSkeleton } from '@/components/market/VaultCard';
import { filterMarket, filterOptions, marketTotals, whitelistedLabel, type MarketFilter } from '@/lib/market/figures';
import { mainLines, searchCards, sortCards, strategyCard, vaultCard, type MarketCard } from '@/lib/market/cards';
import { verifiedFigures } from '@/lib/strategy/sheet';
import { formatShare, shortAddress } from '@/lib/nb/format';
import { formatUSDCCompact } from '@/lib/formatting';
import { getLendingMarketAddress } from '@/config/lending';
import { getMultiplyAddress } from '@/config/multiply';

const HOW_IT_WORKS = [
  {
    question: 'Where does the yield come from?',
    answer: 'From the premium reinsurers pay for cover. It is earned day by day while cover runs, and a paid claim reduces it.',
  },
  {
    question: 'How do exits work?',
    answer: "You exit at once from the vault's free cash, down to its floor. Larger requests join a weekly queue and are paid pro rata.",
  },
  {
    question: 'Single vault or basket?',
    answer: "A vault backs its own portfolios. A strategy holds several vaults under one Syndicate's mandate.",
  },
  {
    question: 'Who manages a vault?',
    answer: 'A Syndicate: an approved underwriting firm that chooses which portfolios the vault covers.',
  },
] as const;

/** The expected return of each strategy, from its sheet when the sheet matches the hash in its mandate. */
function useStrategyYields(rows: ReturnType<typeof useStrategies>['rows']): Map<string, number> {
  const sheets = useQueries({
    queries: rows.map((r) => ({
      queryKey: ['strategy-sheet-yield', r.address.toLowerCase(), r.mandate?.sheetHash],
      enabled: Boolean(r.mandate?.sheetHash),
      staleTime: Infinity,
      queryFn: async () => {
        const res = await fetch(`/strategy-sheets/${r.address.toLowerCase()}.json`);
        if (!res.ok) return null;
        return verifiedFigures(await res.text(), r.mandate!.sheetHash)?.expectedReturn ?? null;
      },
    })),
  });
  const stamp = sheets.map((s) => s.dataUpdatedAt).join();
  return useMemo(() => {
    const out = new Map<string, number>();
    rows.forEach((r, i) => {
      const value = sheets[i]?.data;
      if (typeof value === 'number') out.set(r.address.toLowerCase(), value);
    });
    return out;
    // The stamp changes when a sheet lands; the array itself is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, stamp]);
}

function Market() {
  const { view, layout, set } = useMarketChoice();
  const addresses = useVaultAddresses();
  const vaults = addresses.data as readonly `0x${string}`[] | undefined;
  const { rows, isLoading: rowsLoading } = useMarketVaults(vaults);
  const strategies = useStrategies();
  const { count: investors } = useWhitelistedCount();
  const { terms } = useOfferingTerms();
  const { list } = useWatchlist();
  const [filter, setFilter] = useState<MarketFilter>({});
  const [watchedOnly, setWatchedOnly] = useState(false);

  // Offered only where the deployment the app reads has them.
  const hasMultiply = Boolean(getMultiplyAddress());
  const hasBorrow = Boolean(getLendingMarketAddress());

  const loading = addresses.isLoading || rowsLoading;
  const failed = Boolean(addresses.error);
  const totals = marketTotals(rows);
  // A draft is not offered to investors.
  const published = useMemo(() => strategies.rows.filter((s) => s.status !== 'draft'), [strategies.rows]);
  const strategyYields = useStrategyYields(published);
  const options = useMemo(() => filterOptions(rows), [rows]);

  const syndicateName = (card: MarketCard): string | null => {
    if (!card.syndicate) return null;
    return terms.get(card.address.toLowerCase())?.managerName ?? shortAddress(card.syndicate);
  };

  const cards = useMemo(() => {
    const filtering = Boolean(filter.line || filter.jurisdiction || filter.status || filter.verification || filter.yield);
    const vaultCards = view === 'strategies' || view === 'leverage' ? [] : filterMarket(rows, { ...filter, q: undefined }).map(vaultCard);
    // The filters describe a vault; a strategy answers to the search and the sort only.
    const strategyCards =
      view === 'vaults' || view === 'leverage' || filtering
        ? []
        : published.map((s) => ({ ...strategyCard(s, rows), expectedYield: strategyYields.get(s.address.toLowerCase()) ?? null }));
    const all = [...vaultCards, ...strategyCards];
    const kept = watchedOnly ? all.filter((c) => list.includes(c.address.toLowerCase())) : all;
    const named = (c: MarketCard) => (c.syndicate ? terms.get(c.address.toLowerCase())?.managerName ?? null : null);
    return sortCards(searchCards(kept, filter.q ?? '', named), filter.sort ?? 'yield');
  }, [rows, published, strategyYields, filter, view, watchedOnly, list, terms]);

  const watched = useMemo(
    () => [...rows, ...published].filter((r) => list.includes(r.address.toLowerCase())).length,
    [rows, published, list],
  );

  // A total over fewer vaults than exist is not the market's figure: it is left out.
  const complete = !loading && !failed && totals.total > 0 && totals.read === totals.total;
  const facts: { value: string; word: string }[] = [];
  if (complete) {
    facts.push({ value: String(totals.live), word: totals.live === 1 ? 'vault live' : 'vaults live' });
    if (totals.tvl !== null) facts.push({ value: formatUSDCCompact(totals.tvl), word: 'in vaults' });
  }
  if (strategies.deployed && !strategies.isLoading && published.length > 0) {
    facts.push({ value: String(published.length), word: published.length === 1 ? 'strategy' : 'strategies' });
  }
  if (investors !== null) {
    facts.push({ value: whitelistedLabel(investors, WHITELISTED_CAP), word: investors === 1 ? 'approved investor' : 'approved investors' });
  }

  const columns: NbColumn<MarketCard>[] = [
    {
      key: 'vault',
      label: 'Vault',
      cell: (c) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Link href={c.href} className="nb-link" style={{ fontWeight: 600, textDecoration: 'none' }}>
            {c.name || 'Unnamed'}
          </Link>
          {c.kind === 'strategy' && <Badge>Strategy</Badge>}
        </span>
      ),
    },
    { key: 'yield', label: 'Expected yield', align: 'right', cell: (c) => (c.expectedYield === null ? 'Not read' : formatShare(c.expectedYield, 2)) },
    { key: 'tvl', label: 'TVL', align: 'right', cell: (c) => (c.tvl === null ? 'Not read' : formatUSDCCompact(c.tvl)) },
    { key: 'exit', label: 'Exit liquidity', align: 'right', cell: (c) => (c.exit ? `${formatShare(c.exit.free)} free` : 'Not read') },
    { key: 'lines', label: 'Main lines', cell: (c) => mainLines(c.lines) ?? 'None yet' },
  ];

  return (
    <>
      <Intro variant="market">
        <h1 className="nb-title nb-title--market">Reinsurance vaults</h1>
        {facts.length > 0 && (
          <ul className="nb-facts">
            {facts.map((fact) => (
              <li key={fact.word}>
                <strong>{fact.value}</strong>
                {fact.word}
              </li>
            ))}
          </ul>
        )}
      </Intro>

      <div className="nb-wrap nb-body">
        <MarketBar
          view={view}
          layout={layout}
          onChoice={set}
          filter={filter}
          onFilter={setFilter}
          lines={options.lines}
          jurisdictions={options.jurisdictions}
          watched={watched}
          watchedOnly={watchedOnly}
          onWatchedOnly={setWatchedOnly}
        />

        <section aria-label="Vaults and strategies" data-track-section="vaults_table" style={{ marginTop: 24 }} hidden={view === 'leverage'}>
          {failed ? (
            <LoadError onRetry={() => void addresses.refetch()} />
          ) : loading ? (
            layout === 'grid' ? (
              <div className="nb-vgrid">
                {Array.from({ length: 6 }, (_, i) => (
                  <VaultCardSkeleton key={i} />
                ))}
              </div>
            ) : (
              <TableSkeleton rows={6} />
            )
          ) : cards.length === 0 ? (
            <Empty title={watchedOnly ? 'Nothing on your watchlist' : 'No vault matches'}>
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                onClick={() => {
                  setFilter({});
                  setWatchedOnly(false);
                }}
              >
                Show all vaults
              </button>
            </Empty>
          ) : layout === 'grid' ? (
            <div className="nb-vgrid">
              {cards.map((card, i) => (
                <VaultCard key={card.address} card={card} index={i} syndicate={syndicateName(card)} eager={i < 3} />
              ))}
            </div>
          ) : (
            <NbTable columns={columns} rows={cards} rowKey={(c) => c.address} caption="Vaults and strategies" />
          )}
        </section>

        {view === 'leverage' && !hasMultiply && !hasBorrow && (
          <div style={{ marginTop: 24 }}>
            <Empty title="No leveraged product is open on this network" />
          </div>
        )}

        {(view === 'leverage' || (view === 'strategies' && !watchedOnly)) && (hasMultiply || hasBorrow) && (
          <section aria-labelledby="with-leverage" data-track-section="market_leverage" style={{ marginTop: view === 'leverage' ? 32 : 56 }}>
            <h2 id="with-leverage" className="nb-h2">
              With leverage
            </h2>
            <p className="nb-lead-sm">
              Two ways to borrow against the shares of a vault. Both raise what you can earn and what you can lose.
            </p>
            <div className="nb-grid2">
              {hasMultiply && (
                <article className="nb-card nb-lever">
                  <h3 className="nb-h3">Multiply</h3>
                  <p>
                    A leveraged position on one vault, kept at its target for you. It earns the vault&apos;s return on the
                    whole position, less the interest on the loan, and bears its losses on the whole position too.
                  </p>
                  <Link href="/app/multiply" className="nb-btn nb-btn--secondary">
                    Open Multiply
                  </Link>
                </article>
              )}
              {hasBorrow && (
                <article className="nb-card nb-lever">
                  <h3 className="nb-h3">Borrow</h3>
                  <p>
                    Post the shares of a vault as collateral and borrow USDC against them. The shares stay yours; the
                    loan carries interest and can be liquidated if the shares lose value.
                  </p>
                  <Link href="/app/borrow" className="nb-btn nb-btn--secondary">
                    Open Borrow
                  </Link>
                </article>
              )}
            </div>
          </section>
        )}

        <section className="nb-card" style={{ marginTop: 56, padding: 32 }} data-track-section="market_explainer">
          <h2 className="nb-h2" style={{ marginBottom: 20 }}>
            How it works
          </h2>
          <Accordion items={HOW_IT_WORKS} />
        </section>

        <p className="nb-muted" style={{ margin: '32px 0 0', fontSize: 15 }}>
          New to NextBlock?{' '}
          <Link href="/app/apply" className="nb-link" style={{ marginLeft: 8, fontWeight: 600 }}>
            Get access
          </Link>
        </p>
      </div>
    </>
  );
}

/** The Market: the same page for every visitor. The workspaces have their own. */
export default function AppPage() {
  return (
    <Suspense fallback={null}>
      <Market />
    </Suspense>
  );
}

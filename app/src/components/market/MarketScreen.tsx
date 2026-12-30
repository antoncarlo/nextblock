'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useVaultAddresses } from '@/hooks/useVaultData';
import { useMarketVaults } from '@/hooks/useMarketVaults';
import { useMarketSnapshot } from '@/hooks/useMarketSnapshot';
import { useOfferingTerms } from '@/hooks/useOfferingTerms';
import { useStrategies } from '@/hooks/useStrategies';
import { useWatchlist } from '@/hooks/useWatchlist';
import { Intro } from '@/components/nb/Intro';
import { UpdatedAt } from '@/components/nb/UpdatedAt';
import { NbTable, TableSkeleton, type NbColumn } from '@/components/nb/Table';
import { Accordion, Badge, Empty, LoadError } from '@/components/nb/ui';
import { MarketBar, useMarketChoice } from '@/components/market/MarketControls';
import { VaultCard, VaultCardSkeleton } from '@/components/market/VaultCard';
import { filterMarket, filterOptions, marketTotals, whitelistedLabel, type MarketFilter } from '@/lib/market/figures';
import { leverageCard, mainLines, multipleText, searchCards, sortCards, strategyCard, vaultCard, yieldText, type MarketCard } from '@/lib/market/cards';
import { INVESTORS_CAP, keepOrder } from '@/lib/market/snapshot';
import { formatShare, shortAddress } from '@/lib/nb/format';
import { formatUSDCCompact } from '@/lib/formatting';
import { useExitCadence } from '@/hooks/useExitCadence';

const howItWorks = (cadence: string | null) => [
  {
    question: 'Where does the yield come from?',
    answer: 'From the premium reinsurers pay for cover. It is earned day by day while cover runs, and a paid claim reduces it.',
  },
  {
    question: 'How do exits work?',
    answer: `You exit at once from the vault's free cash, down to its floor. Larger requests join the ${cadence ?? 'exit'} queue and are paid pro rata.`,
  },
  {
    question: 'Single vault or basket?',
    answer: "A vault backs its own portfolios. A strategy holds several vaults under one Syndicate's mandate.",
  },
  {
    question: 'Who manages a vault?',
    answer: 'A Syndicate, an approved firm that chooses which portfolios the vault covers and sets its limits.',
  },
] as const;

/**
 * The cards in the order they were given for this choice of the reader. A figure that moves
 * does not move its card; a new choice sorts them again.
 */
function useKeptOrder(sorted: MarketCard[], choice: string): MarketCard[] {
  const [kept, setKept] = useState<{ choice: string; order: string[] }>({ choice: '', order: [] });
  const given = sorted.map((c) => c.address);
  const order = kept.choice === choice ? keepOrder(kept.order, given) : given;
  if (kept.choice !== choice || order.join() !== kept.order.join()) setKept({ choice, order });
  const at = new Map(sorted.map((c) => [c.address as string, c]));
  return order.flatMap((a) => at.get(a) ?? []);
}

function Market() {
  const { view, layout, set } = useMarketChoice();
  const addresses = useVaultAddresses();
  const vaults = addresses.data as readonly `0x${string}`[] | undefined;
  const { rows, isLoading: rowsLoading } = useMarketVaults(vaults);
  const strategies = useStrategies();
  const { snapshot } = useMarketSnapshot();
  const investors = snapshot?.investors ?? null;
  const { terms } = useOfferingTerms();
  const { list } = useWatchlist();
  const [filter, setFilter] = useState<MarketFilter>({});
  const [watchedOnly, setWatchedOnly] = useState(false);

  const leveragedVault = snapshot?.leverage?.position ?? null;
  const cadence = useExitCadence(vaults);

  const loading = addresses.isLoading || rowsLoading;
  const failed = Boolean(addresses.error);
  const totals = marketTotals(rows);
  // A draft is not offered to investors.
  const published = useMemo(() => strategies.rows.filter((s) => s.status !== 'draft'), [strategies.rows]);
  const strategyYields = useMemo(() => new Map((snapshot?.strategies ?? []).map((s) => [s.address.toLowerCase(), s.sheetYield])), [snapshot]);
  const options = useMemo(() => filterOptions(rows), [rows]);

  const syndicateName = (card: MarketCard): string | null => {
    if (!card.syndicate) return null;
    return terms.get(card.address.toLowerCase())?.managerName ?? shortAddress(card.syndicate);
  };

  const sorted = useMemo(() => {
    const filtering = Boolean(filter.line || filter.jurisdiction || filter.status || filter.verification || filter.yield);
    const vaultCards = view === 'strategies' ? [] : filterMarket(rows, { ...filter, q: undefined }).map(vaultCard);
    // The filters describe a vault; a strategy answers to the search and the sort only.
    const strategyCards =
      view === 'vaults' || filtering
        ? []
        : published.map((s) => ({ ...strategyCard(s, rows), expectedYield: strategyYields.get(s.address.toLowerCase()) ?? null }));
    // A leveraged vault is offered with the strategies: one share over a position someone else keeps.
    const leveraged = view === 'vaults' || filtering || !leveragedVault ? [] : [leverageCard(leveragedVault, rows)];
    const all = [...vaultCards, ...strategyCards, ...leveraged];
    const kept = watchedOnly ? all.filter((c) => list.includes(c.address.toLowerCase())) : all;
    const named = (c: MarketCard) => (c.syndicate ? terms.get(c.address.toLowerCase())?.managerName ?? null : null);
    return sortCards(searchCards(kept, filter.q ?? '', named), filter.sort ?? 'yield');
  }, [rows, published, strategyYields, leveragedVault, filter, view, watchedOnly, list, terms]);
  const cards = useKeptOrder(sorted, JSON.stringify([view, filter, watchedOnly]));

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
    facts.push({ value: whitelistedLabel(investors, INVESTORS_CAP), word: investors === 1 ? 'approved investor' : 'approved investors' });
  }

  const columns: NbColumn<MarketCard>[] = [
    {
      key: 'vault',
      label: 'Vault',
      cell: (c) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Link href={c.href} className="nb-link" style={{ fontWeight: 500, textDecoration: 'none' }}>
            {c.name || shortAddress(c.address)}
          </Link>
          {c.kind === 'strategy' && <Badge>Strategy</Badge>}
          {c.kind === 'leverage' && <Badge>{c.leverage ? `Leveraged ${multipleText(c.leverage)}` : 'Leveraged'}</Badge>}
        </span>
      ),
    },
    { key: 'yield', label: 'Expected yield', align: 'right', cell: (c) => yieldText(c) },
    { key: 'tvl', label: 'TVL', align: 'right', cell: (c) => (c.tvl === null ? 'Not read' : formatUSDCCompact(c.tvl)) },
    { key: 'exit', label: 'Exit liquidity', align: 'right', cell: (c) => (c.exit ? `${formatShare(c.exit.free)} free` : c.kind === 'leverage' ? 'Not stated' : c.tvl === 0n ? 'None yet' : 'Not read') },
    { key: 'lines', label: 'Main lines', cell: (c) => mainLines(c.lines) ?? 'Not read' },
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

        <section aria-label="Vaults and strategies" data-track-section="vaults_table" style={{ marginTop: 24 }}>
          {snapshot && <UpdatedAt at={snapshot.checkedAt} />}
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

        <section className="nb-card" style={{ marginTop: 56, padding: 32 }} data-track-section="market_explainer">
          <h2 className="nb-h2" style={{ marginBottom: 20 }}>
            How it works
          </h2>
          <Accordion items={howItWorks(cadence)} />
        </section>

        <p className="nb-muted" style={{ margin: '32px 0 0', fontSize: 15 }}>
          New to NextBlock?{' '}
          <Link href="/app/apply" className="nb-link" style={{ marginLeft: 8, fontWeight: 500 }}>
            Get access
          </Link>
        </p>
      </div>
    </>
  );
}

/** The Market as it runs in the browser. The page file renders the first view on the server. */
export function MarketScreen() {
  return <Market />;
}

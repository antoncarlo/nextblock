import type { Metadata } from 'next';
import { Suspense } from 'react';
import { dehydrate, HydrationBoundary, QueryClient } from '@tanstack/react-query';
import { Intro } from '@/components/nb/Intro';
import { MarketScreen } from '@/components/market/MarketScreen';
import { JsonLd } from '@/components/site/JsonLd';
import { VaultCard, VaultCardSkeleton } from '@/components/market/VaultCard';
import { leverageCard, sortCards, strategyCard, vaultCard } from '@/lib/market/cards';
import { MARKET_COPY } from '@/lib/market/refresh';
import { rowOf, type MarketSnapshot } from '@/lib/market/snapshot';
import { shortAddress } from '@/lib/nb/format';
import { getMarketSnapshot } from '@/lib/server/market-snapshot';
import { pageMetadata } from '@/lib/site/page-metadata';
import schema from '../../../content/site/app/market.schema.json';

export const metadata: Metadata = pageMetadata(
  '/app',
  'NextBlock App, Reinsurance Vaults on Base',
  'Browse NextBlock reinsurance vaults, with their portfolios, share value, limits and terms, and connect a verified wallet to deposit.',
  'port',
);

// The copy in the first HTML is at most five minutes old; the page then asks for the latest one.
export const revalidate = 300;

/**
 * First view of the Market, sent by the server: the same cards, already filled in, so a reader
 * without JavaScript, and a crawler, find them too. The browser puts the Market in its place.
 */
function FirstView({ copy }: { copy: MarketSnapshot | null }) {
  const rows = (copy?.vaults ?? []).map((v) => rowOf(v, 0));
  const cards = sortCards(
    [
      ...rows.map(vaultCard),
      ...(copy?.strategies ?? [])
        .filter((s) => s.row.status !== 'draft')
        .map((s) => ({ ...strategyCard(s.row, rows), expectedYield: s.sheetYield })),
      ...(copy?.leverage ? [leverageCard(copy.leverage.position, rows)] : []),
    ],
    'yield',
  );
  return (
    <>
      <Intro variant="market">
        <h1 className="nb-title nb-title--market">Reinsurance vaults</h1>
      </Intro>
      <div className="nb-wrap nb-body">
        <section aria-label="Vaults" style={{ marginTop: 24 }}>
          <div className="nb-vgrid">
            {cards.length > 0
              ? cards.map((card, i) => (
                  <VaultCard key={card.address} card={card} index={i} syndicate={card.syndicate && shortAddress(card.syndicate)} eager={i < 3} />
                ))
              : Array.from({ length: 6 }, (_, i) => <VaultCardSkeleton key={i} />)}
          </div>
        </section>
      </div>
    </>
  );
}

/** The Market: the same page for every visitor. The workspaces have their own. */
export default async function AppPage() {
  const cache = new QueryClient();
  const copy = await getMarketSnapshot().catch(() => null);
  if (copy) cache.setQueryData(MARKET_COPY, copy, { updatedAt: copy.checkedAt * 1000 });
  return (
    <>
      <JsonLd data={schema} />
      <HydrationBoundary state={dehydrate(cache)}>
        <Suspense fallback={<FirstView copy={copy} />}>
          <MarketScreen />
        </Suspense>
      </HydrationBoundary>
    </>
  );
}

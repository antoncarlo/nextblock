import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Intro } from '@/components/nb/Intro';
import { MarketScreen } from '@/components/market/MarketScreen';
import { JsonLd } from '@/components/site/JsonLd';
import { readVaultNames } from '@/lib/market/server-names';
import { pageMetadata } from '@/lib/site/page-metadata';
import schema from '../../../content/site/app/market.schema.json';

export const metadata: Metadata = pageMetadata(
  '/app',
  'NextBlock App: Reinsurance Vaults on Base Sepolia',
  'Browse NextBlock reinsurance vaults on the Base Sepolia test network: portfolios, share value, limits and terms. Connect a verified wallet to try a deposit.',
  'port',
);

// The names in the first HTML are refreshed every five minutes; the figures are always read live in the browser.
export const revalidate = 300;

/**
 * First view of the Market, sent by the server: the title and the vault names, so a reader
 * without JavaScript, and a crawler, find the page's subject. The browser replaces it with the
 * live Market as soon as it runs.
 */
function FirstView({ names }: { names: string[] }) {
  return (
    <>
      <Intro variant="market">
        <h1 className="nb-title nb-title--market">Reinsurance vaults</h1>
      </Intro>
      <div className="nb-wrap nb-body">
        <section aria-label="Vaults" style={{ marginTop: 24 }}>
          {names.length > 0 && (
            <ul className="nb-vgrid" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {names.map((name, i) => (
                <li key={i} className="nb-vcard nb-vcard--skeleton">
                  <div className="nb-vcard__body">
                    <span className="nb-skel" style={{ width: 110, height: 24 }} aria-hidden="true" />
                    <h3 className="nb-vcard__name" style={{ marginTop: 16 }}>
                      {name}
                    </h3>
                    <span className="nb-skel" style={{ width: '57%', height: 16, marginTop: 14 }} aria-hidden="true" />
                    <span className="nb-skel" style={{ width: 120, height: 40, marginTop: 16 }} aria-hidden="true" />
                    <span className="nb-skel" style={{ width: '100%', height: 14, marginTop: 16 }} aria-hidden="true" />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}

/** The Market: the same page for every visitor. The workspaces have their own. */
export default async function AppPage() {
  const names = await readVaultNames();
  return (
    <>
      <JsonLd data={schema} />
      <Suspense fallback={<FirstView names={names} />}>
        <MarketScreen />
      </Suspense>
    </>
  );
}

'use client';

import Link from 'next/link';
import { Reveal } from '@/components/nb/Reveal';
import { Intro, Figures } from '@/components/nb/Intro';
import { TableSkeleton } from '@/components/nb/Table';
import { Empty, LoadError } from '@/components/nb/ui';
import { WorkspaceGate } from '@/components/workspace/Gate';
import { ClaimsTable, PortfolioQueue, VaultLines } from '@/components/workspace/parts';
import { useSyndicateBook } from '@/hooks/useWorkspace';
import type { MarketRow } from '@/lib/market/figures';
import { freeCashShare, largestVaults } from '@/lib/transparency/record';
import { belowFloor } from '@/lib/workspace/figures';
import { formatUSDCCompact } from '@/lib/formatting';

const SHOWN = 3;
const VAULTS_SHOWN = 5;

export default function SyndicateOverviewPage() {
  return (
    <WorkspaceGate area="syndicate">
      <Overview />
    </WorkspaceGate>
  );
}

function Overview() {
  const book = useSyndicateBook();
  // A vault under its floor comes first, whatever its size: it is the one that needs a hand.
  const low = (r: MarketRow) => belowFloor(freeCashShare(r), r.bufferBps);
  const ranked = largestVaults(book.mine);
  const vaultLines = [...ranked.filter(low), ...ranked.filter((r) => !low(r))];

  return (
    <>
      <Intro image="syndicate">
        <h1 className="nb-title">Syndicate workspace</h1>
        <Figures
          items={[
            { label: 'Vaults managed', value: book.loading ? 'Reading' : String(book.mine.length) },
            { label: 'Capital managed', value: book.loading ? 'Reading' : book.capital === null ? (book.mine.length === 0 ? '$0' : 'Not read') : formatUSDCCompact(book.capital) },
            { label: 'Portfolios to review', value: book.portfoliosLoading ? 'Reading' : String(book.toReview.length) },
            { label: 'Claims awaiting decision', value: book.claimsLoading ? 'Reading' : String(book.awaitingDecision) },
          ]}
        />
      </Intro>

      <div className="nb-wrap nb-body nb-cols" data-track-section="syndicate_overview">
        <div className="nb-stack">
          <Reveal as="section" index={0} className="nb-card" aria-labelledby="to-review">
            <div className="nb-card__head">
              <h2 id="to-review" className="nb-h2">
                Portfolios to review
              </h2>
            </div>
            {book.portfoliosLoading && book.toReview.length === 0 ? (
              <TableSkeleton rows={SHOWN} />
            ) : book.toReview.length === 0 ? (
              <Empty title="Nothing to review">
                <Link href="/app/syndicates/portfolios" className="nb-link">
                  See all portfolios
                </Link>
              </Empty>
            ) : (
              <>
                <PortfolioQueue portfolios={book.toReview.slice(0, SHOWN)} action="Review" base="/app/syndicates/portfolios" />
                {book.toReview.length > SHOWN && (
                  <Link href="/app/syndicates/portfolios" className="nb-link nb-card__more">
                    {'Show all ' + book.toReview.length + ' portfolios to review'}
                  </Link>
                )}
              </>
            )}
          </Reveal>

          <Reveal as="section" index={1} className="nb-card" aria-labelledby="vault-claims">
            <div className="nb-card__head">
              <h2 id="vault-claims" className="nb-h2">
                Claims on your vaults
              </h2>
            </div>
            <ClaimsTable
              claims={book.claims.slice(0, SHOWN)}
              nameOf={book.nameOf}
              loading={book.claimsLoading || book.loading}
              failed={book.claimsFailed}
              empty="No claim on your vaults"
              caption="Claims on your vaults, newest first"
            />
            {book.claims.length > SHOWN && (
              <Link href="/app/syndicates/claims" className="nb-link nb-card__more">
                {'Show all ' + book.claims.length + ' claims'}
              </Link>
            )}
          </Reveal>
        </div>

        <aside className="nb-stack">
          <Reveal as="section" index={2} className="nb-card" aria-labelledby="your-vaults">
            <div className="nb-card__head nb-card__head--wrap">
              <h2 id="your-vaults" className="nb-h2 nb-h2--side">
                Your vaults
              </h2>
              <Link href="/app/create-vault" className="nb-btn nb-btn--secondary nb-btn--sm">
                Create vault
              </Link>
            </div>
            {book.failed ? (
              <LoadError />
            ) : book.loading ? (
              <TableSkeleton rows={3} />
            ) : book.mine.length === 0 ? (
              <Empty title="You manage no vault yet">
                <Link href="/app/syndicates/vaults" className="nb-link">
                  See vaults without a Syndicate
                </Link>
              </Empty>
            ) : (
              <>
                <VaultLines rows={vaultLines.slice(0, VAULTS_SHOWN)} />
                {book.mine.length > VAULTS_SHOWN && (
                  <Link href="/app/syndicates/vaults" className="nb-link nb-card__more">
                    {'Show all ' + book.mine.length + ' vaults'}
                  </Link>
                )}
              </>
            )}
          </Reveal>
        </aside>
      </div>
    </>
  );
}

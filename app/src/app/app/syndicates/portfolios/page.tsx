'use client';

import { Reveal } from '@/components/nb/Reveal';
import { Intro, Figures } from '@/components/nb/Intro';
import { TableSkeleton } from '@/components/nb/Table';
import { Empty } from '@/components/nb/ui';
import { PremiumRoutePanel } from '@/components/portfolio/PremiumRoutePanel';
import { WorkspaceGate } from '@/components/workspace/Gate';
import { PortfolioQueue, PortfolioTable, usePaged } from '@/components/workspace/parts';
import { useSyndicateBook } from '@/hooks/useWorkspace';
import { PORTFOLIO } from '@/lib/workspace/figures';

const BASE = '/app/syndicates/portfolios';

export default function SyndicatePortfoliosPage() {
  return (
    <WorkspaceGate area="syndicate">
      <Portfolios />
    </WorkspaceGate>
  );
}

function Portfolios() {
  const book = useSyndicateBook();
  const approved = book.portfolios.filter((p) => p.status === PORTFOLIO.APPROVED);
  const decided = book.portfolios.filter((p) => p.status > PORTFOLIO.APPROVED);
  const onCover = decided.filter((p) => p.status === PORTFOLIO.ACTIVE).length;
  const reading = book.portfoliosLoading && book.portfolios.length === 0;
  const page = usePaged(decided, 10);

  return (
    <>
      <Intro image="syndicate">
        <h1 className="nb-title">Portfolios</h1>
        <Figures
          items={[
            { label: 'To review', value: reading ? 'Reading' : String(book.toReview.length) },
            { label: 'Approved, not active', value: reading ? 'Reading' : String(approved.length) },
            { label: 'On cover', value: reading ? 'Reading' : String(onCover) },
          ]}
        />
      </Intro>

      <div className="nb-wrap nb-body nb-stack" data-track-section="syndicate_portfolios">
        <Reveal as="section" index={0} className="nb-card" aria-labelledby="to-review">
          <div className="nb-card__head">
            <h2 id="to-review" className="nb-h2">
              To review
            </h2>
          </div>
          {reading ? <TableSkeleton rows={3} /> : book.toReview.length === 0 ? <Empty title="Nothing to review" /> : <PortfolioQueue portfolios={book.toReview} action="Review" base={BASE} />}
        </Reveal>

        {approved.length > 0 && (
          <Reveal as="section" index={1} className="nb-card" aria-labelledby="approved">
            <div className="nb-card__head">
              <h2 id="approved" className="nb-h2">
                Approved, not active yet
              </h2>
            </div>
            <PortfolioQueue portfolios={approved} action="Open" base={BASE} />
          </Reveal>
        )}

        {/* Which vault carries each approved portfolio: the existing step, with its own checks. */}
        <PremiumRoutePanel mode="curator" />

        {decided.length > 0 && (
          <Reveal as="section" index={2} className="nb-card" aria-labelledby="decided">
            <div className="nb-card__head">
              <h2 id="decided" className="nb-h2">
                Decided
              </h2>
            </div>
            <PortfolioTable portfolios={page.shown} href={(p) => BASE + '/' + p.portfolioId.toString()} caption="Portfolios already decided, newest first" />
            {page.more}
          </Reveal>
        )}
      </div>
    </>
  );
}

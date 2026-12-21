'use client';

import Link from 'next/link';
import { Reveal } from '@/components/nb/Reveal';
import { Intro, Figures } from '@/components/nb/Intro';
import { TableSkeleton } from '@/components/nb/Table';
import { Empty } from '@/components/nb/ui';
import { CedantDedicatedVaults } from '@/components/portfolio/CedantDedicatedVaults';
import { WorkspaceGate } from '@/components/workspace/Gate';
import { PortfolioTable, usePaged } from '@/components/workspace/parts';
import { useReinsurerBook } from '@/hooks/useWorkspace';
import { awaitsReview } from '@/lib/workspace/figures';

export default function ReinsurerPortfoliosPage() {
  return (
    <WorkspaceGate area="reinsurer">
      <Portfolios />
    </WorkspaceGate>
  );
}

function Portfolios() {
  const book = useReinsurerBook();
  const reading = book.loading && book.portfolios.length === 0;
  const page = usePaged(book.portfolios, 10);

  return (
    <>
      <Intro image="reinsurer">
        <h1 className="nb-title">Portfolios</h1>
        <Figures
          items={[
            { label: 'Submitted by you', value: reading ? 'Reading' : String(book.portfolios.length) },
            { label: 'With the Syndicate', value: reading ? 'Reading' : String(book.portfolios.filter((p) => awaitsReview(p.status)).length) },
            { label: 'On cover', value: reading ? 'Reading' : String(book.onCover.length) },
          ]}
        />
      </Intro>

      <div className="nb-wrap nb-body nb-stack" data-track-section="reinsurer_portfolios">
        <Reveal as="section" index={0} className="nb-card" aria-labelledby="your-portfolios">
          <div className="nb-card__head nb-card__head--wrap">
            <h2 id="your-portfolios" className="nb-h2">
              Your portfolios
            </h2>
            <Link href="/app/my-company/portfolios/new" className="nb-btn nb-btn--primary nb-btn--sm">
              New portfolio
            </Link>
          </div>
          {reading ? (
            <TableSkeleton rows={4} />
          ) : book.portfolios.length === 0 ? (
            <Empty title="No portfolio yet" />
          ) : (
            <>
              <PortfolioTable portfolios={page.shown} caption="Your portfolios, newest first" />
              {page.more}
            </>
          )}
        </Reveal>
        <CedantDedicatedVaults />
      </div>
    </>
  );
}

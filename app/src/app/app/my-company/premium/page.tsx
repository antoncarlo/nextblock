'use client';

import { Intro, Figures } from '@/components/nb/Intro';
import { CedantDedicatedVaults } from '@/components/portfolio/CedantDedicatedVaults';
import { PremiumRoutePanel } from '@/components/portfolio/PremiumRoutePanel';
import { WorkspaceGate } from '@/components/workspace/Gate';
import { useReinsurerBook } from '@/hooks/useWorkspace';
import { formatDollars } from '@/lib/nb/format';

export default function ReinsurerPremiumPage() {
  return (
    <WorkspaceGate area="reinsurer">
      <Premium />
    </WorkspaceGate>
  );
}

function Premium() {
  const book = useReinsurerBook();
  const reading = book.loading && book.portfolios.length === 0;
  const owed = book.portfolios.map((p) => book.standing.get(p.portfolioId.toString())?.owed).filter((o): o is bigint => o !== undefined);

  return (
    <>
      <Intro image="reinsurer">
        <h1 className="nb-title">Premium</h1>
        <Figures
          items={[
            { label: 'Premium paid', value: reading ? 'Reading' : book.premiumPaid === null ? (book.portfolios.length === 0 ? '$0' : 'Not read') : formatDollars(book.premiumPaid) },
            { label: 'Still to pay', value: reading ? 'Reading' : owed.length === 0 ? (book.portfolios.length === 0 ? '$0' : 'Not read') : formatDollars(owed.reduce((s, o) => s + o, 0n)) },
          ]}
        />
      </Intro>
      <div className="nb-wrap nb-body nb-stack" data-track-section="reinsurer_premium">
        {/* Paying the premium of a portfolio on cover: the existing step, with its own checks. */}
        <PremiumRoutePanel mode="cedant" />
        <CedantDedicatedVaults />
      </div>
    </>
  );
}

'use client';

import { Reveal } from '@/components/nb/Reveal';
import { Intro, Figures } from '@/components/nb/Intro';
import { ClaimLifecyclePanel } from '@/components/claims/ClaimLifecyclePanel';
import { WorkspaceGate } from '@/components/workspace/Gate';
import { ClaimsTable, usePaged } from '@/components/workspace/parts';
import { useSyndicateBook } from '@/hooks/useWorkspace';

export default function SyndicateClaimsPage() {
  return (
    <WorkspaceGate area="syndicate">
      <Claims />
    </WorkspaceGate>
  );
}

function Claims() {
  const book = useSyndicateBook();
  const page = usePaged(book.claims, 10);
  return (
    <>
      <Intro image="syndicate">
        <h1 className="nb-title">Claims</h1>
        <Figures
          items={[
            { label: 'On your vaults', value: book.claimsLoading || book.loading ? 'Reading' : String(book.claims.length) },
            { label: 'Awaiting decision', value: book.claimsLoading || book.loading ? 'Reading' : String(book.awaitingDecision) },
          ]}
        />
      </Intro>
      <div className="nb-wrap nb-body nb-stack" data-track-section="syndicate_claims">
        <Reveal as="section" index={0} className="nb-card" aria-labelledby="vault-claims">
          <div className="nb-card__head">
            <h2 id="vault-claims" className="nb-h2">
              Claims on your vaults
            </h2>
          </div>
          <ClaimsTable
            claims={page.shown}
            nameOf={book.nameOf}
            loading={book.claimsLoading || book.loading}
            failed={book.claimsFailed}
            empty="No claim on your vaults"
            caption="Claims on your vaults, newest first"
          />
          {page.more}
        </Reveal>
        {/* Every claim with its steps and the actions each role may take: the existing panel. */}
        <ClaimLifecyclePanel />
      </div>
    </>
  );
}

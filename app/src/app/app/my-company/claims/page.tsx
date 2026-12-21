'use client';

import { Intro, Figures } from '@/components/nb/Intro';
import { ClaimLifecyclePanel } from '@/components/claims/ClaimLifecyclePanel';
import { WorkspaceGate } from '@/components/workspace/Gate';
import { useReinsurerBook } from '@/hooks/useWorkspace';

export default function ReinsurerClaimsPage() {
  return (
    <WorkspaceGate area="reinsurer">
      <Claims />
    </WorkspaceGate>
  );
}

function Claims() {
  const book = useReinsurerBook();
  return (
    <>
      <Intro image="reinsurer">
        <h1 className="nb-title">Claims</h1>
        <Figures
          items={[
            { label: 'Filed by you', value: book.claimsLoading ? 'Reading' : String(book.claims.length) },
            { label: 'Open', value: book.claimsLoading ? 'Reading' : String(book.openClaims.length) },
          ]}
        />
      </Intro>
      <div className="nb-wrap nb-body nb-stack" data-track-section="reinsurer_claims">
        {/* Filing a claim and following it step by step: the existing panel. */}
        <ClaimLifecyclePanel />
      </div>
    </>
  );
}

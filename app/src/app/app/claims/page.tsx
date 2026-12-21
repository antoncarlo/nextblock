import { ClaimsControlRoom } from '@/components/claims/ClaimsControlRoom';
import { ClaimLifecyclePanel } from '@/components/claims/ClaimLifecyclePanel';
import { Intro } from '@/components/nb/Intro';

export default function ClaimsPage() {
  return (
    <>
      <Intro>
        <h1 className="nb-title">Claims</h1>
        <p className="nb-lead">
          Every claim on record: the queue, how long each has waited and the steps of its decision, read from the
          chain. Filing, assessing, disputing, approving and paying are open only to the wallets entitled to each step.
        </p>
      </Intro>
      <div className="nb-wrap nb-body nb-stack" data-track-section="claims_room">
        <ClaimsControlRoom />
        <ClaimLifecyclePanel />
      </div>
    </>
  );
}

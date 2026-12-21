'use client';

import { useState } from 'react';
import { useStartVerification, type VerificationRunner } from '@/hooks/useStartVerification';
import { verificationAction, VERIFICATION_ACTION_LABELS } from '@/lib/kyb/applicant-journey';
import type { KybApplicantType } from '@/lib/kyb/schema';
import type { IdentityStatus } from '@/lib/identity/types';
import { IdentityNoticeCheckbox } from './IdentityNoticeCheckbox';

/**
 * The applicant's company verification, in the card that says where the application stands.
 *
 * Starting it needs a signature from the application's wallet; the server then returns the
 * provider's hosted page. Before leaving, the applicant is told who collects what, gets the
 * notices and ticks that they have read them. After the application form, which asks the
 * same, the box arrives already ticked and `runner` is the run the form started.
 */
export function IdentityVerificationAction({
  walletAddress,
  applicantType,
  verification,
  testMode,
  runner,
  initiallyAcknowledged = false,
}: {
  walletAddress: string;
  applicantType: KybApplicantType;
  verification: IdentityStatus | null;
  testMode: boolean;
  runner?: VerificationRunner;
  initiallyAcknowledged?: boolean;
}) {
  const own = useStartVerification();
  const { busy, outcome, start } = runner ?? own;
  const [acknowledged, setAcknowledged] = useState(initiallyAcknowledged);
  const action = verificationAction(verification);

  return (
    <div className="nb-verify">
      {action ? (
        <>
          <IdentityNoticeCheckbox checked={acknowledged} onChange={setAcknowledged} />
          <button
            type="button"
            onClick={() => void start(applicantType, walletAddress)}
            disabled={busy || !acknowledged}
            data-busy={busy}
            className="nb-btn nb-btn--primary"
          >
            {busy ? 'Opening' : VERIFICATION_ACTION_LABELS[action]}
          </button>
        </>
      ) : (
        <p className="nb-muted">{verification === 'approved' ? 'Your company is verified.' : 'Your verification is being reviewed. Nothing is needed from you now.'}</p>
      )}
      {busy && (
        <p role="status" style={{ fontWeight: 500 }}>
          Check your wallet and sign the message: the verification opens right after. The signature costs no gas.
        </p>
      )}
      {testMode && (
        <p style={{ fontWeight: 500 }}>
          Test mode: results are simulated and verify nothing. Use the provider&apos;s sample documents, not real ones.
        </p>
      )}
      {outcome && (
        <p role="alert" className={outcome.kind === 'error' ? 'nb-error' : undefined}>
          {outcome.message}
        </p>
      )}
    </div>
  );
}

'use client';

import { useState } from 'react';
import { useStartVerification, type VerificationRunner } from '@/hooks/useStartVerification';
import { verificationAction, VERIFICATION_ACTION_LABELS } from '@/lib/kyb/applicant-journey';
import type { KybApplicantType } from '@/lib/kyb/schema';
import { IDENTITY_STATUS_LABELS, type IdentityStatus } from '@/lib/identity/types';
import { IdentityNoticeCheckbox } from './IdentityNoticeCheckbox';

/**
 * The applicant's company verification, next to their application status.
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
    <span className="flex basis-full flex-col items-start gap-2 text-[13px] leading-relaxed">
      {verification !== null && (
        <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs text-gray-700">
          Company check: <strong>{IDENTITY_STATUS_LABELS[verification]}</strong>
        </span>
      )}
      {action && (
        <>
          <IdentityNoticeCheckbox checked={acknowledged} onChange={setAcknowledged} />
          <button
            type="button"
            onClick={() => void start(applicantType, walletAddress)}
            disabled={busy || !acknowledged}
            className="rounded-lg bg-[#1B3A6B] px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Opening…' : VERIFICATION_ACTION_LABELS[action]}
          </button>
        </>
      )}
      {busy && (
        <span role="status" className="font-medium text-[#1B3A6B]">
          Check your wallet and sign the message: the verification opens right after. The signature costs no gas.
        </span>
      )}
      {testMode && (
        <span className="font-semibold text-amber-700">
          Test mode: results are simulated and verify nothing. Use the provider&apos;s sample documents, not real ones.
        </span>
      )}
      {outcome && (
        <span role="alert" className={outcome.kind === 'error' ? 'text-red-700' : 'text-[#1B3A6B]'}>
          {outcome.message}
        </span>
      )}
    </span>
  );
}

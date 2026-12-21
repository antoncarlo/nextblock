'use client';

import { useSignIn } from '@/components/nb/SignIn';
import type { SubmitBlocker } from '@/lib/kyb/applicant-journey';
import type { ApplicantIdentityProvider } from '@/lib/identity/types';
import { IdentityNoticeCheckbox } from './IdentityNoticeCheckbox';

/**
 * Inside an application form: sending it goes straight on to the company verification, so
 * the notices, and the wallet that will sign, are asked for before.
 */
export function VerificationBeforeSubmit({
  identity,
  blocker,
  connectedWallet,
  acknowledged,
  onAcknowledge,
}: {
  identity: ApplicantIdentityProvider | undefined;
  blocker: SubmitBlocker | null;
  connectedWallet: string | undefined;
  acknowledged: boolean;
  onAcknowledge: (acknowledged: boolean) => void;
}) {
  const { openSignIn } = useSignIn();
  if (!identity?.available) return null;

  return (
    <div className="nb-tile nb-verify">
      <p className="nb-verify__title">Next: company verification</p>
      <p className="nb-muted">
        When you send this form your wallet asks for a signature, which costs no gas, and the verification opens
        straight away. You can also finish it later: your application waits.
      </p>
      <IdentityNoticeCheckbox checked={acknowledged} onChange={onAcknowledge} />
      {blocker === 'connect' && (
        <>
          <p style={{ fontWeight: 500 }}>Sign in with the wallet of this application before sending.</p>
          <button type="button" onClick={openSignIn} className="nb-btn nb-btn--secondary nb-btn--sm">
            Sign in
          </button>
        </>
      )}
      {blocker === 'wallet' && (
        <p role="alert" className="nb-error" style={{ overflowWrap: 'anywhere' }}>
          The verification is signed by the wallet written in the form. You are signed in with {connectedWallet}: use the
          wallet in the form, or correct its address.
        </p>
      )}
      {identity.testMode && (
        <p style={{ fontWeight: 500 }}>
          Test mode: results are simulated and verify nothing. Use the provider&apos;s sample documents, not real ones.
        </p>
      )}
    </div>
  );
}

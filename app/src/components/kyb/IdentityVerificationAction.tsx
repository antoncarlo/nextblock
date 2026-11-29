'use client';

import { useState } from 'react';
import { useSignMessage } from 'wagmi';
import { identityAuthMessage, type KybApplicantType } from '@/lib/kyb/schema';
import { IDENTITY_STATUS_LABELS, type IdentityStatus } from '@/lib/identity/types';
import { PRIVACY_NOTICE_VERSION } from '@/lib/legal/controller';
import { DIDIT_LEGAL_LINKS } from '@/lib/legal/privacy-notice';

/**
 * The applicant's company verification, next to their application status.
 *
 * Starting it needs a signature from the application's wallet; the server then returns the
 * provider's hosted page. Before leaving, the applicant is told who collects what, gets the
 * notices and ticks that they have read them: the signed message names the notice version.
 * The explicit consent to the face check is asked of each person by the provider, whose
 * flow the people listed by the company also go through.
 */

const CONTINUABLE: readonly IdentityStatus[] = ['not_started', 'in_progress', 'awaiting_user', 'resubmitted'];
const SETTLED: readonly IdentityStatus[] = ['approved', 'in_review'];

const linkClass = 'font-semibold text-[#1B3A6B] underline';

export function IdentityVerificationAction({
  walletAddress,
  applicantType,
  verification,
  testMode,
}: {
  walletAddress: string;
  applicantType: KybApplicantType;
  verification: IdentityStatus | null;
  testMode: boolean;
}) {
  const { signMessageAsync } = useSignMessage();
  const [busy, setBusy] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const nonceResponse = await fetch('/api/kyb/auth/nonce', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: walletAddress }),
      });
      const { nonce } = await nonceResponse.json().catch(() => ({}));
      if (!nonceResponse.ok || typeof nonce !== 'string') {
        setMessage('Could not start the verification. Retry in a moment.');
        return;
      }
      const timestamp = Math.floor(Date.now() / 1000);
      const noticeVersion = PRIVACY_NOTICE_VERSION;
      const signature = await signMessageAsync({
        message: identityAuthMessage(applicantType, walletAddress, timestamp, nonce, noticeVersion),
      });
      const response = await fetch('/api/kyb/identity/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ applicantType, walletAddress, timestamp, nonce, noticeVersion, signature }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setMessage(typeof data.error === 'string' ? data.error : `HTTP ${response.status}`);
        return;
      }
      if (data.action === 'redirect' && typeof data.url === 'string' && data.url.startsWith('https://')) {
        window.location.assign(data.url);
        return;
      }
      setMessage(data.action === 'done' ? 'Your company is already verified.' : 'Your verification is being reviewed.');
    } catch {
      setMessage('Signature rejected or network error.');
    } finally {
      setBusy(false);
    }
  };

  const settled = verification !== null && SETTLED.includes(verification);
  const label =
    verification === null ? 'Verify your company' : CONTINUABLE.includes(verification) ? 'Continue verification' : 'Try verification again';

  return (
    <span className="flex basis-full flex-col items-start gap-2 text-xs">
      {verification !== null && (
        <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-gray-700">
          Company check: <strong>{IDENTITY_STATUS_LABELS[verification]}</strong>
        </span>
      )}
      {!settled && (
        <>
          <span className="text-gray-600">
            Our verification provider Didit collects company documents and checks the company. The people you list can be
            asked for an identity document and a face check, and each is asked for consent before their face is captured.
          </span>
          <label className="flex cursor-pointer items-start gap-2 text-gray-700">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 accent-[#1B3A6B]"
            />
            <span>
              I have read NextBlock&apos;s{' '}
              <a href="/privacy" target="_blank" rel="noreferrer" className={linkClass}>
                privacy notice
              </a>
              , and Didit&apos;s{' '}
              <a href={DIDIT_LEGAL_LINKS.verificationPrivacyNotice} target="_blank" rel="noreferrer" className={linkClass}>
                verification privacy notice
              </a>{' '}
              and{' '}
              <a href={DIDIT_LEGAL_LINKS.verificationTerms} target="_blank" rel="noreferrer" className={linkClass}>
                verification terms
              </a>
              .
            </span>
          </label>
          <button
            type="button"
            onClick={start}
            disabled={busy || !acknowledged}
            className="rounded-md bg-[#1B3A6B] px-3 py-1 font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Opening…' : label}
          </button>
        </>
      )}
      {testMode && (
        <span className="font-semibold text-amber-700">
          Test mode: results are simulated and verify nothing. Use the provider&apos;s sample documents, not real ones.
        </span>
      )}
      {message && <span className="text-red-700">{message}</span>}
    </span>
  );
}

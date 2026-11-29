'use client';

import { useState } from 'react';
import { useSignMessage } from 'wagmi';
import { identityAuthMessage, type KybApplicantType } from '@/lib/kyb/schema';
import { IDENTITY_STATUS_LABELS, type IdentityStatus } from '@/lib/identity/types';

/**
 * The applicant's company verification, next to their application status.
 *
 * Starting it needs a signature from the application's wallet; the server then returns the
 * provider's hosted page. The notice is shown before leaving: the provider collects company
 * documents and, for the people listed, identity documents and a face check.
 */

const CONTINUABLE: readonly IdentityStatus[] = ['not_started', 'in_progress', 'awaiting_user', 'resubmitted'];
const SETTLED: readonly IdentityStatus[] = ['approved', 'in_review'];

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
      const signature = await signMessageAsync({
        message: identityAuthMessage(applicantType, walletAddress, timestamp, nonce),
      });
      const response = await fetch('/api/kyb/identity/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ applicantType, walletAddress, timestamp, nonce, signature }),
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
    <span className="flex flex-wrap items-center gap-2 text-xs">
      {verification !== null && (
        <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-gray-700">
          Company check: <strong>{IDENTITY_STATUS_LABELS[verification]}</strong>
        </span>
      )}
      {!settled && (
        <button
          type="button"
          onClick={start}
          disabled={busy}
          className="rounded-md bg-[#1B3A6B] px-3 py-1 font-semibold text-white hover:opacity-90 disabled:opacity-50"
        >
          {busy ? 'Opening…' : label}
        </button>
      )}
      {!settled && (
        <span className="text-gray-500">
          Opens Didit, our verification provider, which collects company documents and, for the people you list, an
          identity document and a face check.
        </span>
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

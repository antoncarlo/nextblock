'use client';

import { useConnectModal } from '@rainbow-me/rainbowkit';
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
  const { openConnectModal } = useConnectModal();
  if (!identity?.available) return null;

  return (
    <div className="mb-6 flex flex-col items-start gap-3 rounded-xl border border-[#1B3A6B]/20 bg-[#1B3A6B]/[0.04] p-5 text-[13px] leading-relaxed">
      <p className="text-sm font-semibold text-[#1B3A6B]">Next step: company verification</p>
      <p className="text-gray-700">
        When you send this form your wallet asks for a signature, which costs no gas, and the verification opens
        straight away. You can also finish it later: until then you can browse the site, and your application waits.
      </p>
      <IdentityNoticeCheckbox checked={acknowledged} onChange={onAcknowledge} />
      {blocker === 'connect' && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-medium text-amber-800">Connect the wallet of this application before sending.</span>
          <button
            type="button"
            onClick={openConnectModal}
            className="rounded-lg bg-[#1B3A6B] px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
          >
            Connect Wallet
          </button>
        </div>
      )}
      {blocker === 'wallet' && (
        <p role="alert" className="break-all font-medium text-red-700">
          The verification is signed by the wallet written in the form. You are connected with {connectedWallet}: connect
          the wallet in the form, or correct its address.
        </p>
      )}
      {identity.testMode && (
        <p className="font-semibold text-amber-700">
          Test mode: results are simulated and verify nothing. Use the provider&apos;s sample documents, not real ones.
        </p>
      )}
    </div>
  );
}

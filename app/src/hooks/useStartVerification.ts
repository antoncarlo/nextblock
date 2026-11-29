'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSignMessage } from 'wagmi';
import { startVerification, type VerificationStart } from '@/lib/kyb/applicant-journey';
import type { KybApplicantType } from '@/lib/kyb/schema';
import { PRIVACY_NOTICE_VERSION } from '@/lib/legal/controller';

/** Runs the steps that open the company verification and leaves for the provider's page. */
export function useStartVerification() {
  const { signMessageAsync } = useSignMessage();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Exclude<VerificationStart, { kind: 'redirect' }> | null>(null);
  const running = useRef(false);

  // Coming back with the browser's Back button can restore the page as it was left.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      running.current = false;
      setBusy(false);
    };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, []);

  /** Resolves with how it went; null when a run was already under way. */
  const start = useCallback(
    async (applicantType: KybApplicantType, walletAddress: string): Promise<VerificationStart | null> => {
      if (running.current) return null;
      running.current = true;
      setBusy(true);
      setOutcome(null);
      const result = await startVerification({
        applicantType,
        walletAddress,
        noticeVersion: PRIVACY_NOTICE_VERSION,
        sign: (message) => signMessageAsync({ message }),
      });
      if (result.kind === 'redirect') {
        window.location.assign(result.url);
        return result;
      }
      setOutcome(result);
      setBusy(false);
      running.current = false;
      return result;
    },
    [signMessageAsync],
  );

  return { busy, outcome, start };
}

export type VerificationRunner = ReturnType<typeof useStartVerification>;

'use client';

import { useQuery } from '@tanstack/react-query';
import { useAccount } from 'wagmi';
import { pendingVerifications, type ApplicantApplication } from '@/lib/kyb/applicant-journey';
import type { ApplicantIdentityProvider } from '@/lib/identity/types';

/**
 * The connected wallet's applications, from the public status lookup (no signature, no
 * personal data). The apply page, the app-wide reminder and the notification bell share
 * this one query, so they always say the same thing.
 */

interface StatusReply {
  applications?: ApplicantApplication[];
  identity?: ApplicantIdentityProvider;
}

const NONE: ApplicantApplication[] = [];

export function useApplicantApplications() {
  const { address, isConnected } = useAccount();
  const wallet = isConnected ? address : undefined;

  const query = useQuery({
    queryKey: ['kyb-status', wallet ?? null],
    queryFn: async (): Promise<StatusReply> => {
      const response = await fetch(`/api/kyb/applications/status${wallet ? `?wallet=${wallet}` : ''}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as StatusReply;
    },
    staleTime: 15_000,
    // The verification happens on the provider's pages: look again on the way back.
    refetchOnWindowFocus: true,
  });

  const applications = wallet ? (query.data?.applications ?? NONE) : NONE;
  const identity = query.data?.identity;
  const state: 'loading' | 'unavailable' | 'ready' = query.isPending ? 'loading' : query.isError ? 'unavailable' : 'ready';

  return {
    state,
    applications,
    identity,
    pending: pendingVerifications(applications, identity),
    refetch: query.refetch,
  };
}

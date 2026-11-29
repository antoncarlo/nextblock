'use client';

import { useApplicantApplications } from '@/hooks/useApplicantApplications';
import type { KybStatus } from '@/lib/kyb/schema';

/**
 * Whether the connected wallet has a cedant application, for the Header's "Cedant" link.
 * It reads the public status lookup, which holds no personal data. The record itself is
 * private and needs the wallet's signature (useCedantRecord).
 */

export type CedantPresence =
  | { state: 'loading' }
  | { state: 'absent' }
  | { state: 'present'; status: KybStatus };

export function useCedantStatus(): CedantPresence {
  const { state, applications } = useApplicantApplications();
  const cedant = applications.find((application) => application.applicantType === 'cedant');
  if (cedant) return { state: 'present', status: cedant.status };
  return { state: state === 'loading' ? 'loading' : 'absent' };
}

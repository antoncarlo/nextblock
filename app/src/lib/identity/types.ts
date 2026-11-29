/** Shapes shared by the API routes and the screens. Types only: safe for client code. */
import type { IdentityEnvironment, IdentityStatus } from './didit';

export type { IdentityEnvironment, IdentityStatus };

export interface QueueVerification {
  status: IdentityStatus;
  environment: IdentityEnvironment;
  updatedAt: string;
  company: {
    name: string | null;
    registrationNumber: string | null;
    countryCode: string | null;
    registryStatus: string | null;
    fromRegistry: boolean | null;
  };
}

export interface QueueIdentity {
  state: 'off' | 'misconfigured' | 'ready';
  environment: IdentityEnvironment | null;
  /** True when an approval requires an approved verification. */
  enforced: boolean;
  /** False when the verification records could not be read. */
  available: boolean;
  byApplication: Record<string, QueueVerification>;
}

export interface ApplicantIdentityProvider {
  available: boolean;
  /** Sandbox: outcomes are simulated and are not evidence. */
  testMode: boolean;
}

export const IDENTITY_STATUS_LABELS: Record<IdentityStatus, string> = {
  not_started: 'not started',
  in_progress: 'in progress',
  awaiting_user: 'waiting for the people listed',
  in_review: 'under review at the provider',
  approved: 'verified',
  declined: 'declined',
  resubmitted: 'to be redone',
  abandoned: 'not completed',
  expired: 'expired',
  kyc_expired: 'document expired',
};

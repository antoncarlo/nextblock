/**
 * Get access, as four steps: where an applicant stands, from what the application
 * service and the chain say. Pure, smoke-tested in app/scripts/access-steps-smoke.ts.
 */
import { isKybPending, type KybApplicantType, type KybStatus } from '../kyb/schema.ts';
import type { IdentityStatus } from '../identity/types.ts';

export type AccessRole = 'investor' | 'reinsurer' | 'syndicate';

export const ACCESS_ROLES: ReadonlyArray<{ id: AccessRole; type: KybApplicantType; title: string; line: string }> = [
  { id: 'investor', type: 'lp', title: 'Investor', line: 'Deposit USDC, earn premium' },
  { id: 'reinsurer', type: 'cedant', title: 'Reinsurer', line: 'Cede a portfolio' },
  { id: 'syndicate', type: 'curator', title: 'Syndicate', line: 'Manage a vault' },
];

export function accessRole(value: string | null | undefined): AccessRole | null {
  const v = (value ?? '').toLowerCase();
  return v === 'investor' || v === 'reinsurer' || v === 'syndicate' ? v : null;
}

export function roleOfType(type: KybApplicantType): AccessRole {
  return type === 'lp' ? 'investor' : type === 'cedant' ? 'reinsurer' : 'syndicate';
}

/** The fourth step is the first thing the role does once approved. */
export function accessStepLabels(role: AccessRole): readonly [string, string, string, string] {
  const last = role === 'investor' ? 'First deposit' : role === 'reinsurer' ? 'First portfolio' : 'First vault';
  return ['Application', 'Company verification', 'Wallet approved', last];
}

export type AccessStage = 'apply' | 'verify' | 'review' | 'approved' | 'complete' | 'declined';
export type StepState = 'done' | 'current' | 'todo';
export type AccessApplication = { status: KybStatus; verification: IdentityStatus | null };

export interface AccessProgress {
  stage: AccessStage;
  /** 1 to 4; 4 also when everything is done */
  step: 1 | 2 | 3 | 4;
  states: StepState[];
}

const at = (step: 1 | 2 | 3 | 4, allDone = false): StepState[] =>
  [1, 2, 3, 4].map((n) => (allDone || n < step ? 'done' : n === step ? 'current' : 'todo'));

/**
 * The chain has the last word: a wallet it approves is past step three whatever the
 * application says. Before that, the application and its company verification decide.
 */
export function accessProgress(input: {
  application: AccessApplication | null;
  /** the wallet is approved for this role on chain */
  approved: boolean;
  /** the role's first act is done (a deposit, for an investor) */
  started: boolean;
}): AccessProgress {
  if (input.approved) {
    return input.started ? { stage: 'complete', step: 4, states: at(4, true) } : { stage: 'approved', step: 4, states: at(4) };
  }
  const application = input.application;
  if (!application) return { stage: 'apply', step: 1, states: at(1) };
  if (application.status === 'rejected') return { stage: 'declined', step: 1, states: at(1) };
  if (isKybPending(application.status) && application.verification !== 'approved') return { stage: 'verify', step: 2, states: at(2) };
  // Company verified, or the application approved: the wallet is the step that is left.
  return { stage: 'review', step: 3, states: at(3) };
}

/** The word on the badge of the company verification. */
export function verificationWord(status: IdentityStatus | null): { label: string; tone: 'neutral' | 'danger' } {
  if (status === null || status === 'not_started') return { label: 'To do', tone: 'neutral' };
  if (status === 'in_review') return { label: 'In review', tone: 'neutral' };
  if (status === 'in_progress' || status === 'resubmitted') return { label: 'In progress', tone: 'neutral' };
  if (status === 'awaiting_user') return { label: 'Waiting for the people listed', tone: 'neutral' };
  if (status === 'approved') return { label: 'Verified', tone: 'neutral' };
  return { label: 'Not completed', tone: 'danger' };
}

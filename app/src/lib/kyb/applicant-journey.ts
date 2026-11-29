/**
 * The applicant's path after the application form: what is left to do, how to say it, and
 * the steps that open the company verification.
 *
 * Pure apart from the two requests and the wallet signature, which are parameters, so it
 * runs under `node --experimental-strip-types` (app/scripts/applicant-journey-smoke.ts).
 * The screens that announce the next step all read it from here, so they cannot disagree.
 */

import { identityAuthMessage, isKybPending, KYB_APPLICANT_TYPE_LABELS, type KybApplicantType, type KybStatus } from './schema.ts';
import type { ApplicantIdentityProvider, IdentityStatus } from '../identity/types.ts';

export type VerificationAction = 'start' | 'continue' | 'retry';

export const VERIFICATION_ACTION_LABELS: Record<VerificationAction, string> = {
  start: 'Verify your company',
  continue: 'Continue verification',
  retry: 'Try verification again',
};

const CONTINUABLE: readonly IdentityStatus[] = ['not_started', 'in_progress', 'awaiting_user', 'resubmitted'];
const SETTLED: readonly IdentityStatus[] = ['approved', 'in_review'];

/** What the applicant can do about the company verification; null when there is nothing to do. */
export function verificationAction(status: IdentityStatus | null): VerificationAction | null {
  if (status === null) return 'start';
  if (SETTLED.includes(status)) return null;
  return CONTINUABLE.includes(status) ? 'continue' : 'retry';
}

/** One line of the public status lookup (GET /api/kyb/applications/status). */
export interface ApplicantApplication {
  applicantType: KybApplicantType;
  status: KybStatus;
  verification: IdentityStatus | null;
}

export interface PendingVerification {
  applicantType: KybApplicantType;
  verification: IdentityStatus | null;
  action: VerificationAction;
}

/** The open applications whose verification waits for the applicant, in the order given. */
export function pendingVerifications(
  applications: readonly ApplicantApplication[],
  identity: ApplicantIdentityProvider | undefined,
): PendingVerification[] {
  if (!identity?.available) return [];
  return applications.flatMap((application) => {
    if (!isKybPending(application.status)) return [];
    const action = verificationAction(application.verification);
    return action ? [{ applicantType: application.applicantType, verification: application.verification, action }] : [];
  });
}

export function verificationReminder(pending: PendingVerification): string {
  const application = `your ${KYB_APPLICANT_TYPE_LABELS[pending.applicantType]} application`;
  if (pending.action === 'start') return `One step is missing: verify your company to complete ${application}.`;
  if (pending.action === 'retry') return `The company verification for ${application} was not completed. Try again.`;
  if (pending.verification === 'awaiting_user') {
    return `The verification for ${application} is waiting for the people your company listed to verify their identity.`;
  }
  return `Finish the company verification for ${application}.`;
}

/**
 * Whether the menu offers "Apply". It is the way back to an application, so it stays
 * while a step is left to do; otherwise it is for visitors and for wallets that have no
 * role yet. `role` is the on-chain one ('none' for a wallet still to be admitted).
 */
export function showApplyEntry(input: {
  isAppAdmin: boolean;
  isApprovedLp: boolean;
  isConnected: boolean;
  role: 'admin' | 'insurance' | 'syndicate' | 'investor' | 'none';
  hasPending: boolean;
}): boolean {
  if (input.isAppAdmin) return false;
  if (input.hasPending) return true;
  if (input.isApprovedLp) return false;
  return !input.isConnected || input.role === 'none' || input.role === 'investor';
}

/** The verification is signed by the application's own wallet, whatever the letter case. */
export function sameWallet(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

/** Why the application form cannot be sent yet, as far as the verification is concerned. */
export type SubmitBlocker = 'checking' | 'connect' | 'wallet' | 'notices';

/**
 * Sending the form goes straight on to the verification, so what it needs is asked before.
 * When verification is not offered, or the server could not say, the form is not held back:
 * the verification can still be started afterwards.
 */
export function submitBlocker(input: {
  identity: ApplicantIdentityProvider | undefined;
  loading: boolean;
  connectedWallet: string | undefined;
  formWallet: string;
  acknowledged: boolean;
}): SubmitBlocker | null {
  if (input.loading) return 'checking';
  if (!input.identity?.available) return null;
  if (!input.connectedWallet) return 'connect';
  if (!sameWallet(input.connectedWallet, input.formWallet)) return 'wallet';
  return input.acknowledged ? null : 'notices';
}

export type VerificationStart =
  | { kind: 'redirect'; url: string }
  | { kind: 'notice'; message: string }
  | { kind: 'error'; message: string };

const failed = (message: string): VerificationStart => ({ kind: 'error', message });

/**
 * Ask for a single-use number, have the application's wallet sign it together with the
 * version of the privacy notice that was shown, and get the provider's page. Never throws.
 */
export async function startVerification(input: {
  applicantType: KybApplicantType;
  walletAddress: string;
  noticeVersion: string;
  sign: (message: string) => Promise<string>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<VerificationStart> {
  const { applicantType, walletAddress, noticeVersion, sign } = input;
  const fetchImpl = input.fetchImpl ?? fetch;
  const post = async (url: string, body: unknown) => {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => ({}))) as { nonce?: unknown; error?: unknown; action?: unknown; url?: unknown };
    return { response, data };
  };
  const network = 'Network error: the verification did not open. Retry.';

  let nonce: string;
  try {
    const { response, data } = await post('/api/kyb/auth/nonce', { address: walletAddress });
    if (!response.ok || typeof data.nonce !== 'string') return failed('Could not start the verification. Retry in a moment.');
    nonce = data.nonce;
  } catch {
    return failed(network);
  }

  const timestamp = Math.floor((input.now?.() ?? Date.now()) / 1000);
  let signature: string;
  try {
    signature = await sign(identityAuthMessage(applicantType, walletAddress, timestamp, nonce, noticeVersion));
  } catch {
    return failed('The signature was not completed. Press the button to try again.');
  }

  try {
    const { response, data } = await post('/api/kyb/identity/session', {
      applicantType,
      walletAddress,
      timestamp,
      nonce,
      noticeVersion,
      signature,
    });
    if (!response.ok) return failed(typeof data.error === 'string' ? data.error : `HTTP ${response.status}`);
    if (data.action === 'redirect' && typeof data.url === 'string' && data.url.startsWith('https://')) {
      return { kind: 'redirect', url: data.url };
    }
    if (data.action === 'done') return { kind: 'notice', message: 'Your company is already verified.' };
    if (data.action === 'wait') return { kind: 'notice', message: 'Your verification is being reviewed.' };
    return failed('The verification did not open. Retry in a moment.');
  } catch {
    return failed(network);
  }
}

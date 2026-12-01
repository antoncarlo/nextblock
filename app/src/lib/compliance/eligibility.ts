/**
 * Why a wallet may or may not hold shares, named from what the registry answers.
 *
 * `canReceive` is the verdict, and it is an AND of several conditions:
 *
 *     canReceive = !blocked && whitelisted && kycExpiry >= now && jurisdiction not closed
 *
 * A bare "not eligible" sends the operator to the wrong remedy, so the failing condition
 * is named. No clock is read: the verdict is the chain's, against the chain's own time.
 * Given the verdict is "no" and the wallet is whitelisted and not blocked, what failed is
 * the jurisdiction when the registry says it is closed, and the KYC date otherwise (0
 * tells "never set" from "lapsed" without asking the time).
 *
 * Author: Anton Carlo Santoro
 */

export type EligibilityReason =
  | 'eligible'
  | 'blocked'
  | 'not-whitelisted'
  | 'kyc-missing'
  | 'jurisdiction-closed'
  | 'kyc-expired';

export interface EligibilityFacts {
  canReceive: boolean;
  blocked: boolean;
  whitelisted: boolean;
  kycExpiry: bigint;
  /**
   * True when the wallet's jurisdiction is closed to new holders. False also when the
   * registry in use has no such rule and so does not answer.
   */
  jurisdictionClosed: boolean;
}

export function eligibilityReason(facts: EligibilityFacts): EligibilityReason {
  if (facts.canReceive) return 'eligible';
  if (facts.blocked) return 'blocked';
  if (!facts.whitelisted) return 'not-whitelisted';
  if (facts.kycExpiry === 0n) return 'kyc-missing';
  if (facts.jurisdictionClosed) return 'jurisdiction-closed';
  return 'kyc-expired';
}

const LABEL: Record<EligibilityReason, string> = {
  eligible: 'on-chain ✓',
  blocked: 'blocked',
  'not-whitelisted': 'not whitelisted',
  'kyc-missing': 'KYC expiry not set',
  'jurisdiction-closed': 'jurisdiction closed',
  'kyc-expired': 'KYC expired',
};

export function eligibilityLabel(reason: EligibilityReason): string {
  return LABEL[reason];
}

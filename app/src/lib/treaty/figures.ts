/**
 * Treaties and the terms of the capital, as the contracts state them. Pure, no network.
 *
 * Author: Anton Carlo Santoro
 */

/** Order of ITreatyDesk.Status. */
export const TREATY_STATUS = ['none', 'raising', 'active', 'closed', 'failed'] as const;
export type TreatyStatus = (typeof TREATY_STATUS)[number];

export function treatyStatus(index: unknown): TreatyStatus {
  return TREATY_STATUS[Number(index)] ?? 'none';
}

export const TREATY_STATUS_LABEL: Record<TreatyStatus, string> = {
  none: 'No treaty',
  raising: 'Collecting capital',
  active: 'Cover running',
  closed: 'Closed',
  failed: 'Amount not reached',
};

/** The term that starts with the cover. */
export const COVER_TERM = 4;

/** A weight in basis points as a plain number: 12500 is 1.25. */
export function weightText(bps: bigint | number): string {
  return (Number(bps) / 10_000).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** The name of a term from its length in seconds. */
export function termName(seconds: bigint | number): string {
  const days = Math.round(Number(seconds) / 86_400);
  if (days === 0) return 'Any time';
  const months = Math.round(days / 30.4);
  return months >= 1 && Math.abs(months * 30.4 - days) <= 5 ? `${months} months` : `${days} days`;
}

/** How much of the capital needed is there, in basis points, never above the whole. */
export function raisedBps(required: bigint, missing: bigint): number {
  if (required <= 0n || missing <= 0n) return required <= 0n ? 0 : 10_000;
  if (missing >= required) return 0;
  return Number(((required - missing) * 10_000n) / required);
}

/** The least one may commit: one part in 32 of the capital needed, or all that is missing. */
export function smallestCommitment(required: bigint, missing: bigint, maxBackers = 32n): bigint {
  const part = (required + maxBackers - 1n) / maxBackers;
  return part < missing ? part : missing;
}

/** The company may ask to renew until this moment, in seconds. */
export function lastRenewalRequest(expiry: bigint, notice: bigint): bigint {
  return expiry > notice ? expiry - notice : 0n;
}

export type PositionState = 'open' | 'locked' | 'waiting';

/** Where a position stands: free to leave, on a term, or waiting for its cover to start. */
export function positionState(unlock: bigint, waiting: boolean): PositionState {
  if (waiting) return 'waiting';
  return unlock === 0n ? 'open' : 'locked';
}

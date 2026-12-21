/**
 * What the two workspaces state about portfolios and claims: the plain word for a state,
 * what waits for a decision, the facts line of a portfolio, the premium already paid.
 * Pure, run by app/scripts/workspaces-smoke.ts. States are the registry's own numbers.
 *
 * Author: Anton Carlo Santoro
 */

/** Portfolio states, as the registry numbers them. */
export const PORTFOLIO = { SUBMITTED: 0, UNDER_REVIEW: 1, APPROVED: 2, ACTIVE: 3, PAUSED: 4, EXPIRED: 5, REJECTED: 6 } as const;
/** Claim states, as the claims contract numbers them. */
export const CLAIM = { SUBMITTED: 0, ASSESSED: 1, DISPUTED: 2, APPROVED: 3, PAID: 4, REJECTED: 5 } as const;

const PORTFOLIO_WORDS: Record<number, string> = {
  [PORTFOLIO.SUBMITTED]: 'Submitted',
  [PORTFOLIO.UNDER_REVIEW]: 'In review',
  [PORTFOLIO.APPROVED]: 'Approved',
  [PORTFOLIO.ACTIVE]: 'On cover',
  [PORTFOLIO.PAUSED]: 'Paused',
  [PORTFOLIO.EXPIRED]: 'Ended',
  [PORTFOLIO.REJECTED]: 'Rejected',
};

export function portfolioWord(status: number): string {
  return PORTFOLIO_WORDS[status] ?? 'Not read';
}

export function portfolioTone(status: number): 'positive' | 'neutral' | 'danger' {
  if (status === PORTFOLIO.ACTIVE) return 'positive';
  if (status === PORTFOLIO.REJECTED || status === PORTFOLIO.PAUSED) return 'danger';
  return 'neutral';
}

/** A portfolio the Syndicate still has to decide on. */
export function awaitsReview(status: number): boolean {
  return status === PORTFOLIO.SUBMITTED || status === PORTFOLIO.UNDER_REVIEW;
}

/** A claim nobody has closed yet: neither paid nor rejected. */
export function claimOpen(status: number): boolean {
  return status !== CLAIM.PAID && status !== CLAIM.REJECTED;
}

/** Whole days of cover between the two dates; null when they are not in order. */
export function coverDays(inception: bigint, expiry: bigint): number | null {
  if (expiry <= inception) return null;
  return Number((expiry - inception) / 86_400n);
}

/** "Excess of loss · Germany · 101 days": only the parts that are known. */
export function portfolioFacts(p: { structure: string; jurisdiction: string; inception: bigint; expiry: bigint }): string {
  const days = coverDays(p.inception, p.expiry);
  return [p.structure, p.jurisdiction.trim(), days === null ? '' : days === 1 ? '1 day' : days + ' days'].filter(Boolean).join(' · ');
}

/**
 * Premium already received over the portfolios whose standing was read: ceded less what is
 * still owed. Null when no standing was read, so the page says so and shows no zero.
 */
export function premiumPaid(items: ReadonlyArray<{ ceded: bigint; owed: bigint | undefined }>): bigint | null {
  let read = 0;
  let paid = 0n;
  for (const item of items) {
    if (item.owed === undefined) continue;
    read += 1;
    paid += item.ceded > item.owed ? item.ceded - item.owed : 0n;
  }
  return read === 0 ? null : paid;
}

/** Free cash under the floor the vault must keep. */
export function belowFloor(freeShare: number | null, floorBps: bigint | null): boolean {
  if (freeShare === null || floorBps === null) return false;
  return freeShare < Number(floorBps) / 10_000;
}

/** Expected loss typed as a percentage, in basis points; null when it is not between 0 and 100. */
export function lossBps(text: string): number | null {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text.trim())) return null;
  const bps = Math.round(Number(text) * 100);
  return bps > 10_000 ? null : bps;
}

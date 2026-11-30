/**
 * The filing rule of ClaimManager, mirrored so the claim form can say why a claim is out of
 * time before a wallet is asked to sign. The contract decides; this only explains.
 *
 * A claim states when the loss happened. The loss must fall within the cover and not in the
 * future. The claim is filed while the cover is in force, or in any case within the filing
 * period (fifteen days, read from the contract) from the date of the loss.
 *
 * Author: Anton Carlo Santoro
 */

export interface FilingInput {
  /** When the loss happened, unix seconds. */
  lossTime: bigint;
  /** The moment of filing, unix seconds. */
  now: bigint;
  /** Start of the cover, unix seconds. */
  inception: bigint;
  /** End of the cover, unix seconds. */
  expiry: bigint;
  /** ClaimManager.FILING_PERIOD, seconds. */
  filingPeriod: bigint;
}

export type FilingVerdict =
  | { inTime: true; deadline: bigint }
  | { inTime: false; reason: 'before-cover' | 'after-cover' | 'in-the-future'; deadline?: undefined }
  | { inTime: false; reason: 'too-late'; deadline: bigint };

/** The last moment a claim for a loss at `lossTime` can be filed. */
export function filingDeadline(lossTime: bigint, expiry: bigint, filingPeriod: bigint): bigint {
  const fromLoss = lossTime + filingPeriod;
  return fromLoss > expiry ? fromLoss : expiry;
}

export function judgeFiling({ lossTime, now, inception, expiry, filingPeriod }: FilingInput): FilingVerdict {
  if (lossTime < inception) return { inTime: false, reason: 'before-cover' };
  if (lossTime > expiry) return { inTime: false, reason: 'after-cover' };
  if (lossTime > now) return { inTime: false, reason: 'in-the-future' };
  const deadline = filingDeadline(lossTime, expiry, filingPeriod);
  return now > deadline ? { inTime: false, reason: 'too-late', deadline } : { inTime: true, deadline };
}

/** The verdict in plain words. `date` formats unix seconds for the reader. */
export function describeFiling(verdict: FilingVerdict, date: (unixSeconds: bigint) => string, filingDays: number): string {
  if (verdict.inTime) return `In time: this claim can be filed until ${date(verdict.deadline)}.`;
  switch (verdict.reason) {
    case 'before-cover':
      return 'The loss is dated before the cover began, so this cover does not answer for it.';
    case 'after-cover':
      return 'The loss is dated after the cover ended, so this cover does not answer for it.';
    case 'in-the-future':
      return 'The date of the loss is in the future.';
    case 'too-late':
      return `Out of time: the cover has expired and more than ${filingDays} days have passed since the loss. The last day was ${date(verdict.deadline)}.`;
  }
}

/** Seconds since the epoch for the value of an `<input type="datetime-local">`, or null. */
export function lossTimeFromInput(value: string): bigint | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? BigInt(Math.floor(ms / 1000)) : null;
}

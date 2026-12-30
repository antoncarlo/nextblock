/**
 * How much a vault yields, from the figures the chain and the indexer give.
 *
 * The premium a vault receives for a line is booked as unearned when it is paid and earned in a
 * straight line from the payment (or from the start of the cover, when paid before it) to the
 * end of the cover. The unearned part is outside the price of a share until it is earned, so a
 * vault that has just been paid shows a flat price while it has premium coming in every day.
 * These helpers state that premium and the yield it gives, and the return the price has
 * already shown. Pure (no network, no React); run by app/scripts/vault-yield-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */

export const DAY = 86_400;
export const YEAR_DAYS = 365;

/** One payment of LP-quota premium into the vault for a portfolio. */
export interface PremiumCollection {
  /** unix seconds */
  t: number;
  /** USDC, 6 decimals */
  amount: bigint;
}

/**
 * What a portfolio still has to earn, as InsuranceVault computes it: at each payment the part
 * left to earn is added to, and from then (or from the start of the cover) it is earned in a
 * straight line to the end of the cover, rounded up. Premium earned early because a claim
 * consumed the line is not seen here; the caller reconciles with the vault's own total.
 */
export function unearnedAt(
  collections: readonly PremiumCollection[],
  inception: number,
  expiry: number,
  now: number,
): bigint {
  const left = (amt: bigint, from: number, at: number): bigint => {
    if (amt === 0n) return 0n;
    if (at >= expiry) return 0n;
    const start = from < inception ? inception : from;
    if (at <= start) return amt;
    const num = amt * BigInt(expiry - at);
    const den = BigInt(expiry - start);
    return (num + den - 1n) / den;
  };
  let amt = 0n;
  let from = 0;
  for (const c of [...collections].sort((a, b) => a.t - b.t)) {
    if (c.t > now) break;
    amt = left(amt, from, c.t) + c.amount;
    from = c.t;
  }
  return left(amt, from, now);
}

export interface YieldLineInput {
  portfolioId: bigint;
  /** the capital the vault has committed to the portfolio */
  line: bigint;
  /** LP-quota premium received for the portfolio, from `portfolioPremium(id)` */
  premiumReceived: bigint;
  inception: number;
  expiry: number;
  /**
   * The payments, from the indexer. Null when they cannot be read: the premium is then taken
   * as paid at the start of the cover.
   */
  collections: readonly PremiumCollection[] | null;
}

export interface YieldLine {
  portfolioId: bigint;
  line: bigint;
  premiumReceived: bigint;
  /** premium still to earn on this line, reconciled with the vault's total */
  toEarn: bigint;
  /** days of cover left, fractional */
  daysLeft: number;
  /** what this line adds to the annual yield of the vault's capital; 0 without capital */
  annualizedContribution: number;
}

export interface VaultYield {
  lines: YieldLine[];
  /** LP-quota premium the vault has received, over every portfolio */
  premiumReceived: bigint;
  /** received less what is still to earn */
  premiumEarned: bigint;
  /** the vault's own unearned premium (UPR) */
  premiumToEarn: bigint;
  /** days until the last live cover ends; 0 with no live line */
  horizonDays: number;
  /**
   * Premium still to earn over the capital of the vault, each line annualized over its own
   * days of cover left. Before the management fee and before any claim. Null without capital.
   */
  expectedAnnualized: number | null;
  /** whether the timing of every live line came from its recorded payments */
  timingFromPayments: boolean;
}

/** The payments of a line; with none recorded, one payment at the start of the cover. */
const paymentsOf = (l: YieldLineInput): readonly PremiumCollection[] =>
  l.collections ?? (l.premiumReceived > 0n ? [{ t: l.inception, amount: l.premiumReceived }] : []);

/**
 * The vault's unearned premium at `now`, from the figure read at `readAt`: it goes down as the
 * covers run, and nothing else moves it until the vault has another event.
 */
export function unearnedLater(input: { lines: readonly YieldLineInput[]; unearned: bigint; readAt: number; now: number }): bigint {
  const { lines, unearned, readAt, now } = input;
  if (now <= readAt) return unearned;
  const at = (t: number) => lines.reduce((sum, l) => sum + unearnedAt(paymentsOf(l), l.inception, l.expiry, t), 0n);
  const then = at(readAt);
  return then === 0n ? unearned : (unearned * at(now)) / then;
}

/**
 * The yield the premium already received will give, if no claim is paid. `unearnedOnChain` is
 * the vault's own UPR (`getVaultAccounting`): it is authoritative, and the split by line is
 * scaled to add up to it. `capital` is the value of the shares (`totalAssets`).
 */
export function vaultYield(input: {
  lines: readonly YieldLineInput[];
  unearnedOnChain: bigint;
  capital: bigint;
  now: number;
}): VaultYield {
  const { now, capital, unearnedOnChain } = input;
  const est = input.lines.map((l) => {
    const raw = l.expiry > now ? unearnedAt(paymentsOf(l), l.inception, l.expiry, now) : 0n;
    return { l, raw: raw > l.premiumReceived ? l.premiumReceived : raw };
  });
  const estTotal = est.reduce((s, e) => s + e.raw, 0n);

  // Scale each line so that the lines add up to the vault's own figure. The last live line takes
  // the rounding, so the sum is exact.
  const live = est.filter((e) => e.raw > 0n);
  let assigned = 0n;
  const scaled = new Map<bigint, bigint>();
  live.forEach((e, i) => {
    const share = i === live.length - 1 ? unearnedOnChain - assigned : estTotal > 0n ? (unearnedOnChain * e.raw) / estTotal : 0n;
    scaled.set(e.l.portfolioId, share > 0n ? share : 0n);
    assigned += share;
  });

  const lines: YieldLine[] = est.map(({ l }) => {
    const toEarn = scaled.get(l.portfolioId) ?? 0n;
    const daysLeft = l.expiry > now ? (l.expiry - now) / DAY : 0;
    // A cover in its last day is annualized over one day, so a line about to end does not
    // swing the figure on a few hours of premium.
    const annualizedContribution =
      capital > 0n && toEarn > 0n && daysLeft > 0 ? ratio(toEarn, capital) * (YEAR_DAYS / Math.max(daysLeft, 1)) : 0;
    return { portfolioId: l.portfolioId, line: l.line, premiumReceived: l.premiumReceived, toEarn, daysLeft, annualizedContribution };
  });

  const premiumReceived = input.lines.reduce((s, l) => s + l.premiumReceived, 0n);
  const premiumToEarn = unearnedOnChain;
  const premiumEarned = premiumReceived > premiumToEarn ? premiumReceived - premiumToEarn : 0n;
  const liveLines = lines.filter((l) => l.toEarn > 0n);
  const horizonDays = liveLines.reduce((m, l) => (l.daysLeft > m ? l.daysLeft : m), 0);
  const expectedAnnualized =
    capital > 0n ? liveLines.reduce((s, l) => s + l.annualizedContribution, 0) : null;
  const timingFromPayments = input.lines.every((l) => l.collections !== null || l.premiumReceived === 0n || l.expiry <= now);

  return { lines, premiumReceived, premiumEarned, premiumToEarn, horizonDays, expectedAnnualized, timingFromPayments };
}

/** A ratio of two USDC amounts, as a number. */
export function ratio(a: bigint, b: bigint): number {
  if (b === 0n) return 0;
  return Number((a * 1_000_000_000n) / b) / 1e9;
}

/**
 * The return of the share price since the first deposit, and the same return over a year,
 * compounded. Null without a start price or without a full day to measure.
 */
export function realizedReturn(input: {
  startPrice: number;
  startTime: number;
  priceNow: number;
  now: number;
}): { total: number; days: number; annualized: number | null } | null {
  const { startPrice, startTime, priceNow, now } = input;
  if (!(startPrice > 0) || !(priceNow > 0) || !(startTime > 0) || now <= startTime) return null;
  const total = priceNow / startPrice - 1;
  const days = (now - startTime) / DAY;
  const annualized = days >= 1 ? Math.pow(1 + total, YEAR_DAYS / days) - 1 : null;
  return { total, days, annualized };
}

/** A USDC value of one share (6 decimals) as dollars with six decimals, exact. */
export function sharePriceText(price: bigint): string {
  const whole = price / 1_000_000n;
  const frac = (price % 1_000_000n).toString().padStart(6, '0');
  return `$${whole.toLocaleString('en-US')}.${frac}`;
}

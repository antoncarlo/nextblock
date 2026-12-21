/**
 * The figures of the three sheets opened from a position: Withdraw, Borrow, Multiply.
 * Pure, run by app/scripts/portfolio-sheets-smoke.ts. Every input is read from the chain
 * by the caller; nothing here knows an address or a rate.
 *
 * Author: Anton Carlo Santoro
 */

const BPS = 10_000n;

export interface ExitPlan {
  /** shares the vault pays at once, from its free cash */
  now: bigint;
  /** shares that join the exit queue */
  queued: bigint;
  /** shares above the free cash with no queue to take them */
  stranded: bigint;
  /** more than the wallet holds */
  over: boolean;
}

/**
 * How an exit is split. The vault pays at once what its free cash allows; the rest joins
 * the queue of that vault, when it has one.
 */
export function exitPlan(asked: bigint, held: bigint, instant: bigint, hasQueue: boolean): ExitPlan {
  if (asked <= 0n) return { now: 0n, queued: 0n, stranded: 0n, over: false };
  if (asked > held) return { now: 0n, queued: 0n, stranded: 0n, over: true };
  const free = instant < 0n ? 0n : instant;
  const now = asked < free ? asked : free;
  const rest = asked - now;
  return { now, queued: hasQueue ? rest : 0n, stranded: hasQueue ? 0n : rest, over: false };
}

/** USDC value of a part of a position, at the value the vault gives the whole of it. Rounded down. */
export function partValue(part: bigint, shares: bigint, value: bigint): bigint {
  if (shares <= 0n || part <= 0n) return 0n;
  return (part * value) / shares;
}

export interface LoanFigures {
  /** debt after the loan over the collateral value, in bps; null with no collateral value */
  ltvBps: number | null;
  /** the most that can still be borrowed, by the limit of the market and by its cash */
  maxBorrow: bigint;
  /** collateral value under which the position can be liquidated; null when unknown */
  liquidationBelow: bigint | null;
  /** the loan asked is above maxBorrow */
  over: boolean;
}

/** A loan against collateral, with the two limits the market itself applies. */
export function loanFigures(i: {
  collateralValue: bigint;
  debt: bigint;
  amount: bigint;
  lltvBps: bigint;
  liqLtvBps: bigint;
  /** USDC the market can lend now */
  cash: bigint;
}): LoanFigures {
  const total = i.debt + i.amount;
  const limit = (i.collateralValue * i.lltvBps) / BPS;
  const room = limit > i.debt ? limit - i.debt : 0n;
  const maxBorrow = room < i.cash ? room : i.cash;
  const ltvBps = i.collateralValue > 0n ? Number((total * BPS) / i.collateralValue) : null;
  // Rounded up: the value at which the position is still safe is never understated.
  const liquidationBelow = i.liqLtvBps > 0n && total > 0n ? (total * BPS + i.liqLtvBps - 1n) / i.liqLtvBps : null;
  return { ltvBps, maxBorrow, liquidationBelow, over: i.amount > maxBorrow };
}

export interface MultiplyFigures {
  /** the position a deposit opens at the target loan to value */
  position: bigint;
  borrowed: bigint;
  /** 2 for a 50% target */
  leverage: number;
}

/** What a deposit becomes at the target loan to value; null when the target is not a leverage. */
export function multiplyFigures(amount: bigint, targetLtvBps: bigint): MultiplyFigures | null {
  if (targetLtvBps <= 0n || targetLtvBps >= BPS) return null;
  const position = (amount * BPS) / (BPS - targetLtvBps);
  return { position, borrowed: position - amount, leverage: Number(BPS) / Number(BPS - targetLtvBps) };
}

/** "2x", "2.5x" */
export function leverageLabel(leverage: number): string {
  const rounded = Math.round(leverage * 10) / 10;
  return (Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)) + 'x';
}

/** "weekly" for seven days, otherwise "5-day" */
export function queueCadence(epochSeconds: number): string {
  const days = Math.max(1, Math.round(epochSeconds / 86_400));
  return days === 7 ? 'weekly' : days + '-day';
}

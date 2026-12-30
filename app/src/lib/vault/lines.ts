/**
 * The lines a vault holds on ceded portfolios, and the proposals that write them.
 *
 * A vault is on risk for a portfolio up to the line it has allocated to it. Lines are
 * written through the VaultAllocator: a holder of ALLOCATOR_ROLE proposes an amount and
 * executes it, and the contract checks the concentration limits both times. Nothing here
 * decides whether a line is allowed; these helpers only say, before a wallet is asked to
 * sign, what the contracts would refuse for reasons the page can already see.
 *
 * Author: Anton Carlo Santoro
 */

/** VaultAllocator.ProposalStatus, in the order the contract declares it. */
export const ProposalStatus = {
  PROPOSED: 0,
  EXECUTED: 1,
  CANCELLED: 2,
  EXPIRED: 3,
} as const;

export interface AllocationProposalView {
  proposalId: bigint;
  vault: `0x${string}`;
  portfolioId: bigint;
  /** USDC, 6 decimals. */
  amount: bigint;
  isDeallocation: boolean;
  proposer: `0x${string}`;
  proposedAt: bigint;
  expiresAt: bigint;
  status: number;
}

export type ProposalState = 'pending' | 'lapsed' | 'executed' | 'cancelled' | 'expired';

/**
 * Where a proposal stands. A proposal past its expiry that nobody has marked yet is still
 * PROPOSED on-chain and can no longer be executed: it is shown as lapsed, not as pending.
 */
export function proposalState(p: Pick<AllocationProposalView, 'status' | 'expiresAt'>, nowSeconds: bigint): ProposalState {
  switch (p.status) {
    case ProposalStatus.EXECUTED:
      return 'executed';
    case ProposalStatus.CANCELLED:
      return 'cancelled';
    case ProposalStatus.EXPIRED:
      return 'expired';
    default:
      return nowSeconds > p.expiresAt ? 'lapsed' : 'pending';
  }
}

export const PROPOSAL_STATE_LABEL: Record<ProposalState, string> = {
  pending: 'Awaiting execution',
  lapsed: 'Lapsed, not executed',
  executed: 'Executed',
  cancelled: 'Cancelled',
  expired: 'Expired',
};

export interface LineInput {
  /** What the vault can still commit, from `underwritingCapacity()`. */
  capacity: bigint;
  /** The line this vault already holds on the portfolio. */
  currentLine: bigint;
  /** The portfolio's coverage limit. */
  coverageLimit: bigint;
  /** The amount proposed. */
  amount: bigint;
}

export type LineRefusal = 'no-amount' | 'over-capacity' | 'over-cover';

/**
 * What the vault itself would refuse, and can be seen from the page. The concentration
 * limits of the allocator are checked on-chain when the proposal is made and again when
 * it is executed; they are not mirrored here.
 */
export function lineRefusal({ capacity, currentLine, coverageLimit, amount }: LineInput): LineRefusal | null {
  if (amount <= 0n) return 'no-amount';
  if (amount > capacity) return 'over-capacity';
  if (currentLine + amount > coverageLimit) return 'over-cover';
  return null;
}

/** The most that can be added to a line: the vault's free capacity, within the cover left. */
export function maxAdditionalLine({ capacity, currentLine, coverageLimit }: Omit<LineInput, 'amount'>): bigint {
  const coverLeft = coverageLimit > currentLine ? coverageLimit - currentLine : 0n;
  return capacity < coverLeft ? capacity : coverLeft;
}

/**
 * Whether a line may be released from this page. Taking capital back from a cover that is
 * still running removes the collateral behind risk already written, and is not a decision
 * for a button. Once the cover has run off the line backs nothing, and releasing it only
 * returns the capital to the buffer.
 */
export function lineIsReleasable(input: { line: bigint; expiryTime: bigint }, nowSeconds: bigint): boolean {
  return input.line > 0n && nowSeconds >= input.expiryTime;
}

/**
 * A refusal of the allocator or of the vault, in plain words. The contracts name the rule
 * that was broken; this turns the name into a sentence. Anything else is passed through,
 * cut to a length that fits a notice.
 */
export function describeLineRefusal(message: string): string {
  const has = (name: string) => message.includes(name);
  if (/user rejected|denied transaction|rejected the request/i.test(message)) {
    return 'You cancelled the transaction in your wallet.';
  }
  if (has('PortfolioConcentrationExceeded')) {
    return 'This would take the portfolio past the share of the vault a single portfolio may hold.';
  }
  if (has('CedantConcentrationExceeded')) {
    return 'This would take the Reinsurer past the share of the vault a single Reinsurer may hold.';
  }
  if (has('PortfolioExposureCapExceeded')) return 'This would take the portfolio past its absolute exposure ceiling.';
  if (has('CedantExposureCapExceeded')) return 'This would take the Reinsurer past its absolute exposure ceiling.';
  if (has('OracleBlocked')) {
    return 'New lines are blocked for this vault: its NAV feed is paused, flagged or out of date.';
  }
  if (has('PortfolioNotAllocatable')) return 'The portfolio is not approved or active, so no line can be written on it.';
  if (has('AllocationExceedsCapacity')) return 'The amount is more than the vault can commit after its liquidity buffer.';
  if (has('AllocationExceedsCoverage')) return 'The line would be larger than the cover of the portfolio.';
  if (has('DeallocationExceedsAllocation')) return 'The amount is more than the line the vault holds.';
  if (has('ProposalExpired')) return 'The proposal has lapsed. Propose it again.';
  if (has('ProposalNotPending')) return 'The proposal has already been executed, cancelled or expired.';
  if (has('UnauthorizedCanceller')) return 'Only the proposer or the Sentinel can cancel this proposal.';
  if (has('UnauthorizedRole')) return 'This wallet does not hold the Allocator role.';
  if (has('InsuranceVault__Paused')) return 'The vault is paused by the Sentinel: no line is written until it is reopened.';
  if (has('NotVaultAllocator')) return 'This vault is not bound to the allocator contract yet.';
  return message.split('\n')[0].slice(0, 180);
}

/**
 * A USDC amount typed by a person, as base units. Exact: no floating point, at most six
 * decimals, nothing but digits and one separator. Returns null for anything else.
 */
export function parseUsdcAmount(text: string): bigint | null {
  const trimmed = text.trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) return null;
  const [whole, fraction = ''] = trimmed.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
}

/** Base units as the text a person would type: exact, with no trailing zeros. */
export function usdcAmountText(amount: bigint): string {
  const whole = amount / 1_000_000n;
  const fraction = (amount % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return fraction === '' ? whole.toString() : `${whole}.${fraction}`;
}

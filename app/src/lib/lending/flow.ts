/**
 * The steps of a LendingMarket action and what to tell the user when one fails.
 * Pure (no network, no React), so it runs under `node --experimental-strip-types`
 * (app/scripts/lending-flow-smoke.ts).
 *
 * An action that moves tokens into the market (supply, repay, collateral deposit)
 * needs an allowance first. The panel sends the approval, waits for its receipt,
 * checks the receipt status, simulates the action and only then asks the wallet
 * to sign it. Every step ends: in a confirmed receipt, or in one of the failures
 * below, shown to the user.
 *
 * Author: Anton Carlo Santoro
 */

export type LendingAction =
  | 'supply'
  | 'withdraw'
  | 'depositCollateral'
  | 'withdrawCollateral'
  | 'borrow'
  | 'repay';

export interface LendingActionSpec {
  label: string;
  /** What the amount is counted in. */
  unit: 'USDC' | 'shares';
  /** Decimals of the amount: USDC 6, vault shares 18. */
  decimals: number;
  /** Token the market pulls from the wallet, so an allowance is needed first. */
  pulls: 'loan' | 'collateral' | null;
  /** The market checks the compliance registry for this action. */
  needsEligibility: boolean;
}

export const LENDING_ACTIONS: Record<LendingAction, LendingActionSpec> = {
  depositCollateral: { label: 'Deposit collateral', unit: 'shares', decimals: 18, pulls: 'collateral', needsEligibility: true },
  withdrawCollateral: { label: 'Withdraw collateral', unit: 'shares', decimals: 18, pulls: null, needsEligibility: false },
  borrow: { label: 'Borrow', unit: 'USDC', decimals: 6, pulls: null, needsEligibility: true },
  repay: { label: 'Repay', unit: 'USDC', decimals: 6, pulls: 'loan', needsEligibility: false },
  supply: { label: 'Supply', unit: 'USDC', decimals: 6, pulls: 'loan', needsEligibility: true },
  withdraw: { label: 'Withdraw supply', unit: 'USDC', decimals: 6, pulls: null, needsEligibility: false },
};

/** How long a step may wait for its receipt before the panel stops and says so. */
export const RECEIPT_TIMEOUT_MS = 180_000;

/**
 * Parses a decimal amount typed by the user. Returns 0n for anything that is not a
 * plain non-negative number with at most `decimals` decimal places.
 */
export function parseAmount(input: string, decimals: number): bigint {
  const s = input.trim();
  if (!/^\d*(\.\d*)?$/.test(s) || s === '' || s === '.') return 0n;
  const [whole, frac = ''] = s.split('.');
  if (frac.length > decimals) return 0n;
  return BigInt((whole || '0') + frac.padEnd(decimals, '0'));
}

/** True when the market cannot pull `amount` with the allowance the wallet has given. */
export function needsApproval(action: LendingAction, allowance: bigint | undefined, amount: bigint): boolean {
  if (LENDING_ACTIONS[action].pulls === null) return false;
  return allowance === undefined || allowance < amount;
}

export type FailureKind =
  | { kind: 'rejected' }
  | { kind: 'timeout' }
  | { kind: 'reverted'; step: 'approval' | 'action' }
  | { kind: 'contract'; errorName: string }
  | { kind: 'unknown'; message: string };

interface ErrorLike {
  name?: unknown;
  message?: unknown;
  shortMessage?: unknown;
  code?: unknown;
  data?: unknown;
  cause?: unknown;
}

/**
 * Reads what went wrong from an error thrown by the wallet or the RPC client. Walks the
 * `cause` chain: a simulated call carries the decoded custom error name, a refusal in
 * the wallet carries code 4001 or a UserRejectedRequestError, a receipt that never
 * came carries a WaitForTransactionReceiptTimeoutError.
 */
export function classifyFailure(err: unknown): FailureKind {
  let e: unknown = err;
  let first: ErrorLike | undefined;
  for (let depth = 0; depth < 10 && e && typeof e === 'object'; depth++) {
    const x = e as ErrorLike;
    first ??= x;
    if (x.name === 'UserRejectedRequestError' || x.code === 4001) return { kind: 'rejected' };
    if (x.name === 'WaitForTransactionReceiptTimeoutError') return { kind: 'timeout' };
    const data = x.data as { errorName?: unknown } | undefined;
    if (data && typeof data === 'object' && typeof data.errorName === 'string') {
      return { kind: 'contract', errorName: data.errorName };
    }
    e = x.cause;
  }
  const msg = first?.shortMessage ?? first?.message;
  return { kind: 'unknown', message: typeof msg === 'string' ? msg.slice(0, 160) : 'The request failed.' };
}

const CONTRACT_REASONS: Record<string, string> = {
  LendingMarket__NotWhitelisted:
    'This wallet is not eligible in the compliance registry (whitelist and valid KYC), so the market refuses it. Complete verification, then try again.',
  LendingMarket__Paused: 'The market is paused. No position can be opened or increased until it resumes.',
  LendingMarket__ZeroAmount: 'Enter an amount greater than zero.',
  LendingMarket__SupplyCapExceeded: 'This amount would take the market over its supply cap.',
  LendingMarket__BorrowCapExceeded: 'This amount would take the market over its borrow cap.',
  LendingMarket__InsufficientLiquidity: 'The market does not hold enough USDC to lend this amount.',
  LendingMarket__HealthFactorTooLow: 'This would take the loan above the maximum loan-to-value of the collateral posted.',
  LendingMarket__InsufficientCollateral: 'The amount is larger than the collateral posted.',
  LendingMarket__InsufficientShares: 'The amount is larger than the liquidity you supplied.',
  LendingMarket__NoDebt: 'There is no debt to repay.',
  LendingMarket__InvalidParams: 'The market refused the parameters of the request.',
  NavOracle__NoAttestation: 'No NAV has been published for the collateral vault, so the market cannot price the collateral.',
  NavOracle__StaleNav: 'The published NAV of the collateral vault is out of date, so the market cannot price the collateral.',
  NavOracle__FeedPaused: 'The NAV feed of the collateral vault is paused, so the market cannot price the collateral.',
  NavShareOracle__NoSupply: 'The published NAV carries no share supply, so the market cannot price the collateral.',
  ERC20InsufficientBalance: 'The wallet does not hold enough of the token for this amount.',
  ERC20InsufficientAllowance: 'The market is not allowed to move this amount yet. Approve it first.',
};

/** The sentence shown to the user for a failure. Plain English, no codes unless nothing better is known. */
export function failureMessage(f: FailureKind): string {
  switch (f.kind) {
    case 'rejected':
      return 'The request was declined in the wallet. Nothing was sent.';
    case 'timeout':
      return 'No receipt arrived within three minutes. Check the transaction in your wallet or on the block explorer before trying again. A multisig wallet sends it only once the other signers have approved.';
    case 'reverted':
      return f.step === 'approval'
        ? 'The approval was refused on-chain: nothing changed and the next step was not sent.'
        : 'The contract refused the transaction: nothing changed.';
    case 'contract':
      return CONTRACT_REASONS[f.errorName] ?? `The contract would refuse this request (${f.errorName}). Nothing was sent.`;
    case 'unknown':
      return f.message;
  }
}

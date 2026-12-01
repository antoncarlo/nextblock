/**
 * Where each fee goes, in words the contract would agree with.
 *
 * Fees leave by themselves: the protocol fee of a premium and the management
 * fee of a vault go to the protocol treasury, the underwriting fee to the
 * Syndicate of the vault, and a vault with no Syndicate charges none. A fee
 * that could not be sent stays where it arose until governance collects it.
 *
 * A deployment made before that rule has no treasury and no per-portfolio
 * preview: there every fee waits for governance. Each function here takes what
 * the chain answered, and `undefined` where it did not, and says nothing it
 * was not told. No network, no state.
 *
 * Author: Anton Carlo Santoro
 */

export type Address = `0x${string}`;

const ZERO = '0x0000000000000000000000000000000000000000';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** The treasury as the chain reports it. `unknown`: the contract has none, or has not answered. */
export type TreasuryState = { kind: 'unknown' } | { kind: 'none' } | { kind: 'named'; address: Address };

export function treasuryState(read: unknown): TreasuryState {
  if (typeof read !== 'string' || !ADDRESS.test(read)) return { kind: 'unknown' };
  if (read.toLowerCase() === ZERO) return { kind: 'none' };
  return { kind: 'named', address: read as Address };
}

export interface PremiumSplit {
  lpQuota: bigint;
  protocolFee: bigint;
  underwritingFee: bigint;
  /**
   * Who is paid the underwriting fee. `null`: nobody, because none is charged.
   * `undefined`: the contract does not say.
   */
  syndicate: Address | null | undefined;
}

function amounts(read: unknown): [bigint, bigint, bigint] | undefined {
  if (!Array.isArray(read) || read.length < 3) return undefined;
  const [a, b, c] = read as unknown[];
  if (typeof a !== 'bigint' || typeof b !== 'bigint' || typeof c !== 'bigint') return undefined;
  return [a, b, c];
}

/**
 * The split a premium would have. The preview of the portfolio is the true one:
 * it knows whether the vault has a Syndicate. Where the contract has no such
 * preview the plain one is used, and who is paid is left unsaid.
 */
export function premiumSplit(portfolioPreview: unknown, plainPreview: unknown): PremiumSplit | undefined {
  const own = amounts(portfolioPreview);
  if (own && Array.isArray(portfolioPreview)) {
    const who = treasuryState(portfolioPreview[3]);
    if (who.kind !== 'unknown') {
      return {
        lpQuota: own[0],
        protocolFee: own[1],
        underwritingFee: own[2],
        syndicate: who.kind === 'named' ? who.address : null,
      };
    }
  }
  const plain = amounts(plainPreview);
  if (!plain) return undefined;
  return { lpQuota: plain[0], protocolFee: plain[1], underwritingFee: plain[2], syndicate: undefined };
}

export function protocolFeeLabel(treasury: TreasuryState): string {
  if (treasury.kind === 'named') return 'Protocol fee, sent to the protocol treasury';
  if (treasury.kind === 'none') return 'Protocol fee, held by the distributor until a treasury is named';
  return 'Protocol fee';
}

export function underwritingFeeLabel(split: PremiumSplit): string {
  if (split.syndicate === null) return 'Underwriting fee: none, the vault has no Syndicate';
  if (split.syndicate) return 'Underwriting fee, sent to the Syndicate of the vault';
  return 'Underwriting fee';
}

/** How the management fee of a vault leaves it. */
export function managementFeeNote(treasury: TreasuryState): string {
  if (treasury.kind === 'named') {
    return 'The fee goes to the protocol treasury at every operation of the vault: a deposit, a withdrawal, a premium, an allocation. What is shown here is the part that has not left yet.';
  }
  if (treasury.kind === 'none') {
    return 'No treasury is named, so the fee stays in the vault until governance collects it.';
  }
  return 'The fee stays in the vault until governance collects it, to an address it chooses.';
}

/** What the figure next to the fee balance is. */
export function heldFeesLabel(treasury: TreasuryState): string {
  if (treasury.kind === 'named') return 'held in the vault, not sent yet';
  if (treasury.kind === 'none') return 'held in the vault';
  return 'booked and collectable';
}

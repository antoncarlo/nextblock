/**
 * Who may bind a portfolio to a vault, as the premium distributor decides it.
 *
 * Binding says which vault receives the providers' share of a portfolio's premium. The
 * contract accepts it only for a vault the factory created, and only from the Syndicate
 * of that vault or from governance; a portfolio that already has a vault is moved by
 * governance alone, and by nobody once premium has been paid. These helpers say the same
 * thing before a wallet is asked to sign, so the page offers what will go through.
 *
 * Author: Anton Carlo Santoro
 */

// Extension-qualified so the smoke scripts can run the module directly under
// node --experimental-strip-types.
import { describeDedicationError } from '../vault/dedication.ts';

const ZERO = '0x0000000000000000000000000000000000000000';

export interface VaultManagerEntry {
  address: string;
  /** The Syndicate named in the vault. The zero address when it has none. */
  manager: string;
}

const same = (a: string | undefined, b: string | undefined): boolean =>
  Boolean(a) && Boolean(b) && a!.toLowerCase() === b!.toLowerCase();

/** The vaults this wallet may bind a portfolio to: its own, or every vault for governance. */
export function bindableVaults(
  vaults: readonly VaultManagerEntry[],
  wallet: string | undefined,
  isOwner: boolean,
): string[] {
  if (!wallet) return [];
  return vaults.filter((v) => isOwner || same(v.manager, wallet)).map((v) => v.address);
}

export type BindingRefusal = 'no-vault' | 'already-bound-here' | 'already-bound' | 'not-syndicate';

/**
 * Why the binding would be refused, or null when it would go through.
 *
 * `bound` is the vault the portfolio is bound to now, the zero address when none.
 */
export function bindingRefusal(input: {
  chosenVault: string | undefined;
  chosenManager: string | undefined;
  bound: string | undefined;
  wallet: string | undefined;
  isOwner: boolean;
}): BindingRefusal | null {
  const { chosenVault, chosenManager, bound, wallet, isOwner } = input;
  if (!chosenVault) return 'no-vault';
  const isBound = Boolean(bound) && bound!.toLowerCase() !== ZERO;
  if (isBound && same(bound, chosenVault)) return 'already-bound-here';
  if (isOwner) return null;
  if (isBound) return 'already-bound';
  if (!same(chosenManager, wallet)) return 'not-syndicate';
  return null;
}

export const BINDING_REFUSAL_TEXT: Record<BindingRefusal, string> = {
  'no-vault': 'You are not the Syndicate of any vault, so there is no vault you can bind a portfolio to.',
  'already-bound-here': 'This portfolio is already bound to this vault.',
  'already-bound':
    'This portfolio already has a vault. Moving it is a decision for governance, and is possible only while no premium has been paid.',
  'not-syndicate': 'Only the Syndicate of a vault binds a portfolio to it.',
};

/** A refusal of the distributor, in plain words. Anything else is passed through, first line only. */
export function describeBindingError(message: string): string {
  const has = (name: string) => message.includes(name);
  if (/user rejected|denied transaction|rejected the request/i.test(message)) {
    return 'You cancelled the transaction in your wallet.';
  }
  const dedication = describeDedicationError(message);
  if (dedication) return dedication;
  if (has('NotVaultSyndicate')) return BINDING_REFUSAL_TEXT['not-syndicate'];
  if (has('AlreadyBound')) return BINDING_REFUSAL_TEXT['already-bound'];
  if (has('VaultNotRegistered')) return 'That address is not a vault created by the protocol factory.';
  if (has('VaultChangeAfterFunding')) {
    return 'Premium has already been paid for this portfolio: its vault can no longer be changed.';
  }
  if (has('UnauthorizedRole')) return 'This wallet does not hold the role this action needs.';
  return message.split('\n')[0].slice(0, 180);
}

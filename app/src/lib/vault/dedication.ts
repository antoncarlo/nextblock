/**
 * A vault is either dedicated to one company or shared between several.
 *
 * A dedicated vault takes one company only: its portfolios are the only ones
 * bound to it, and that company is the only one that pays premium into it. The
 * contracts enforce it; these helpers say the same thing before a wallet is
 * asked to sign, so the pages offer what will go through and explain the rest.
 *
 * A vault deployed before the rule does not answer the question. It is shared,
 * which is all a vault could be then.
 *
 * Author: Anton Carlo Santoro
 */

const ZERO = '0x0000000000000000000000000000000000000000';

export type VaultDedication =
  | { kind: 'unknown' }
  | { kind: 'shared' }
  | { kind: 'dedicated'; company: string };

const same = (a: string | undefined, b: string | undefined): boolean =>
  Boolean(a) && Boolean(b) && a!.toLowerCase() === b!.toLowerCase();

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * What the vault answered to `dedicatedCedant()`.
 *
 * `failed` is the answer of a vault that does not have the function: shared.
 * No answer yet is unknown, and the pages wait rather than guess.
 */
export function readDedication(read: { result?: unknown; failed?: boolean }): VaultDedication {
  if (typeof read.result === 'string' && ADDRESS.test(read.result)) {
    return read.result.toLowerCase() === ZERO ? { kind: 'shared' } : { kind: 'dedicated', company: read.result };
  }
  if (read.failed) return { kind: 'shared' };
  return { kind: 'unknown' };
}

/** The portfolios a vault can be bound to: its company's when dedicated, any otherwise. */
export function portfoliosOfferedTo<T extends { cedant: string }>(
  portfolios: readonly T[],
  dedication: VaultDedication,
): T[] {
  if (dedication.kind !== 'dedicated') return [...portfolios];
  return portfolios.filter((p) => same(p.cedant, dedication.company));
}

export type DedicationRefusal = 'foreign-portfolio' | 'not-the-company';

/** Why binding this portfolio to this vault would be refused, or null. */
export function bindingDedicationRefusal(
  dedication: VaultDedication,
  portfolioCedant: string | undefined,
): DedicationRefusal | null {
  if (dedication.kind !== 'dedicated' || !portfolioCedant) return null;
  return same(portfolioCedant, dedication.company) ? null : 'foreign-portfolio';
}

/** Why a premium from this wallet into this vault would be refused, or null. */
export function payerDedicationRefusal(
  dedication: VaultDedication,
  wallet: string | undefined,
): DedicationRefusal | null {
  if (dedication.kind !== 'dedicated' || !wallet) return null;
  return same(wallet, dedication.company) ? null : 'not-the-company';
}

export const DEDICATION_REFUSAL_TEXT: Record<DedicationRefusal, string> = {
  'foreign-portfolio':
    'This vault is dedicated to one Reinsurer. Only portfolios of that Reinsurer can be bound to it, and this portfolio belongs to another.',
  'not-the-company':
    'The vault of this portfolio is dedicated to one Reinsurer, and only that Reinsurer pays premium into it. This wallet is not that Reinsurer.',
};

/** What investors must read on a dedicated vault. */
export const DEDICATED_EXPOSURE_NOTICE =
  'All the capital this vault commits backs portfolios of one Reinsurer. The limits that spread a shared vault across portfolios and Reinsurers (40% per portfolio, 60% per Reinsurer) do not apply here. The absolute ceilings set by governance still do.';

export const SHARED_VAULT_NOTE =
  'This vault can back portfolios of several Reinsurers, within the concentration limits of the protocol.';

/** The vaults dedicated to this wallet, in the order given. */
export function vaultsDedicatedTo(
  vaults: readonly { address: string; dedication: VaultDedication }[],
  wallet: string | undefined,
): string[] {
  if (!wallet) return [];
  return vaults
    .filter((v) => v.dedication.kind === 'dedicated' && same(v.dedication.company, wallet))
    .map((v) => v.address);
}

/** A refusal of the contracts about dedication, in plain words; null when it is about something else. */
export function describeDedicationError(message: string): string | null {
  const has = (name: string) => message.includes(name);
  if (has('NotDedicatedCedant')) return DEDICATION_REFUSAL_TEXT['foreign-portfolio'];
  if (has('NotDedicatedPayer')) return DEDICATION_REFUSAL_TEXT['not-the-company'];
  if (has('CedantIsCurator')) {
    return 'The Reinsurer a vault is dedicated to cannot also be an Underwriting Curator: whoever cedes the risk does not approve it.';
  }
  if (has('NotACedant')) return 'A vault can be dedicated only to an address that holds the authorised Reinsurer role.';
  return null;
}

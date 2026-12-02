import { encodeFunctionData, getAddress, isAddress, type Address, type Hex } from 'viem';
// Extension-qualified so the smoke script can run the module directly under
// node --experimental-strip-types, as the other pure libs in this repo do.
import { buildRawOperation, type TimelockOperation } from './timelock.ts';

/**
 * Encoding for creating a vault dedicated to one company.
 *
 * `VaultFactory.createDedicatedVault` is OWNER_ROLE-gated: the protocol creates
 * the vault and names the company it is dedicated to. This module produces the
 * exact operation governance has to run. It is pure encoding and holds no
 * authority; the factory checks everything again.
 *
 * Author: Anton Carlo Santoro
 */

const CREATE_DEDICATED_VAULT_ABI = [
  {
    type: 'function',
    name: 'createDedicatedVault',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'name', type: 'string' },
      { name: 'symbol', type: 'string' },
      { name: 'vaultName', type: 'string' },
      { name: 'cedant', type: 'address' },
      { name: 'bufferRatioBps_', type: 'uint256' },
      { name: 'managementFeeBps_', type: 'uint256' },
    ],
    outputs: [{ name: 'vault', type: 'address' }],
  },
] as const;

/** The vault's own bounds (InsuranceVault.MIN_BUFFER_RATIO_BPS, MAX_MANAGEMENT_FEE_BPS). */
export const MIN_BUFFER_BPS = 1_000;
export const MAX_BUFFER_BPS = 10_000;
export const MAX_MANAGEMENT_FEE_BPS = 1_000;

export interface DedicatedVaultForm {
  /** Share token name. */
  name: string;
  /** Share token symbol. */
  symbol: string;
  /** Display name of the vault. */
  vaultName: string;
  /** The company the vault is dedicated to. */
  company: string;
  /** Liquidity buffer, in percent of the vault. */
  bufferPercent: string;
  /** Annual management fee, in percent. */
  managementFeePercent: string;
}

/** Percent typed by a person to basis points; null when it is not a number or has more than two decimals. */
export function percentToBps(value: string): number | null {
  const v = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return null;
  return Math.round(Number(v) * 100);
}

/**
 * What is wrong with the form, in words, or null when it can be encoded.
 *
 * `roles` carries what ProtocolRoles answered about the company, when it has
 * been read: the factory refuses an address that is not an authorised cedant,
 * and one that is also a curator.
 */
export function dedicatedVaultFormError(
  form: DedicatedVaultForm,
  roles?: { isCedant?: boolean; isCurator?: boolean },
): string | null {
  if (!form.name.trim() || !form.symbol.trim() || !form.vaultName.trim()) {
    return 'The share name, its symbol and the name of the vault are all needed.';
  }
  const company = form.company.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(company)) return 'The company is a 0x address of 40 hex characters.';
  if (!isAddress(company, { strict: true })) {
    return 'The address of the company fails its checksum: check for a mistyped character.';
  }
  if (/^0x0{40}$/.test(company)) return 'A vault cannot be dedicated to the zero address.';
  const buffer = percentToBps(form.bufferPercent);
  if (buffer === null || buffer < MIN_BUFFER_BPS || buffer > MAX_BUFFER_BPS) {
    return 'The liquidity buffer is between 10% and 100%.';
  }
  const fee = percentToBps(form.managementFeePercent);
  if (fee === null || fee > MAX_MANAGEMENT_FEE_BPS) return 'The management fee is between 0% and 10% a year.';
  if (roles?.isCedant === false) {
    return 'This address does not hold the authorised cedant role. Grant it first: the factory refuses a company that is not a cedant.';
  }
  if (roles?.isCurator === true) {
    return 'This address is also an Underwriting Curator. The company a vault is dedicated to cannot approve portfolios: the factory refuses it.';
  }
  return null;
}

/** Label is deterministic: the same request always hashes to the same salt. */
export function dedicatedVaultLabel(company: Address, symbol: string): string {
  return `create-dedicated-vault:${company.toLowerCase()}:${symbol.trim()}`;
}

export interface DedicatedVaultRequest {
  factory: Address;
  company: Address;
  label: string;
  /** Encoded createDedicatedVault(name, symbol, vaultName, company, buffer, fee). */
  data: Hex;
}

/** Throws when the form does not pass `dedicatedVaultFormError`. */
export function buildDedicatedVaultRequest(factory: Address, form: DedicatedVaultForm): DedicatedVaultRequest {
  const problem = dedicatedVaultFormError(form);
  if (problem) throw new Error(problem);
  const company = getAddress(form.company.trim());
  const f = getAddress(factory);
  return {
    factory: f,
    company,
    label: dedicatedVaultLabel(company, form.symbol),
    data: encodeFunctionData({
      abi: CREATE_DEDICATED_VAULT_ABI,
      functionName: 'createDedicatedVault',
      args: [
        form.name.trim(),
        form.symbol.trim(),
        form.vaultName.trim(),
        company,
        BigInt(percentToBps(form.bufferPercent)!),
        BigInt(percentToBps(form.managementFeePercent)!),
      ],
    }),
  };
}

/** The same request as a timelock operation, ready for the governance console. */
export function buildDedicatedVaultOperation(factory: Address, form: DedicatedVaultForm): TimelockOperation {
  const req = buildDedicatedVaultRequest(factory, form);
  return buildRawOperation(req.label, req.factory, req.data);
}

/** Deep link into the governance console with the operation pre-filled. */
export function dedicatedVaultConsoleHref(factory: Address, form: DedicatedVaultForm): string {
  const req = buildDedicatedVaultRequest(factory, form);
  const params = new URLSearchParams({ kind: 'raw', label: req.label, target: req.factory, data: req.data });
  return `/app/admin/governance?${params.toString()}`;
}

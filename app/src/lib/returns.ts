/**
 * What a return is made of. The result of a vault or a strategy is split into the premium
 * earned so far, the claims it bore and everything else, then set beside the premium already
 * collected that is still to be earned. The parts always add up to the change in value of one
 * share. Pure (no network, no React); run by app/scripts/returns-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */

/** USDC amounts, 6 decimals. */
export interface VaultBooks {
  totalAssets: bigint;
  premiumsRecorded: bigint;
  /** collected, not earned yet */
  unearnedPremiums: bigint;
  claimsPaid: bigint;
  /** reserved for approved claims, not paid yet */
  pendingClaims: bigint;
}

export interface ReturnParts {
  /** what the shares in issue were worth at the opening price of one USDC */
  base: bigint;
  premiumEarned: bigint;
  /** paid or reserved, as a positive amount */
  claims: bigint;
  /** the rest: payments received from outside, less fees and rounding */
  other: bigint;
  /** premiumEarned - claims + other */
  result: bigint;
  premiumToEarn: bigint;
}

/** Vault and strategy shares both open at one USDC. */
export function openingValue(supply: bigint, decimals: number): bigint {
  return (supply * 1_000_000n) / 10n ** BigInt(decimals);
}

const earned = (v: VaultBooks) => (v.premiumsRecorded > v.unearnedPremiums ? v.premiumsRecorded - v.unearnedPremiums : 0n);

/** Null when no share is in issue. */
export function vaultReturn(v: VaultBooks, base: bigint): ReturnParts | null {
  if (base <= 0n) return null;
  const premiumEarned = earned(v);
  const claims = v.claimsPaid + v.pendingClaims;
  const result = v.totalAssets - base;
  return { base, premiumEarned, claims, other: result - premiumEarned + claims, result, premiumToEarn: v.unearnedPremiums };
}

/**
 * A strategy takes from each vault the part its shares give it today. A vault the strategy
 * entered after a premium or a claim would have that part in `other`, where the sum is closed.
 */
export function strategyReturn(nav: bigint, base: bigint, positions: readonly { value: bigint; vault: VaultBooks }[]): ReturnParts | null {
  if (base <= 0n) return null;
  let premiumEarned = 0n;
  let claims = 0n;
  let premiumToEarn = 0n;
  for (const { value, vault } of positions) {
    if (vault.totalAssets <= 0n) continue;
    const part = (x: bigint) => (x * value) / vault.totalAssets;
    premiumEarned += part(earned(vault));
    claims += part(vault.claimsPaid + vault.pendingClaims);
    premiumToEarn += part(vault.unearnedPremiums);
  }
  const result = nav - base;
  return { base, premiumEarned, claims, other: result - premiumEarned + claims, result, premiumToEarn };
}

/** An amount as a fraction of the opening value. */
export function ofBase(amount: bigint, base: bigint): number {
  return Number((amount * 100_000_000n) / base) / 1e8;
}

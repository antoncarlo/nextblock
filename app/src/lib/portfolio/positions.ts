/**
 * Decodes the batched vault reads of the investor's positions. Per vault, in this order:
 * vaultName, symbol, balanceOf(holder), maxRedeem(holder), convertToAssets(balance).
 * Pure, run by app/scripts/portfolio-figures-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */

export interface DecodedPosition {
  address: `0x${string}`;
  name: string;
  shares: bigint;
  instantRedeemable: bigint;
  /** USDC the held shares are worth, as the vault itself converts them. */
  valueUsdc: bigint;
  /** The balance read failed: the position is unknown, not empty. */
  unreadable: boolean;
}

export const READS_PER_VAULT = 5;

type Read = { status: 'success' | 'failure'; result?: unknown } | undefined;
const big = (r: Read) => (r?.status === 'success' && typeof r.result === 'bigint' ? r.result : 0n);
const str = (r: Read) => (r?.status === 'success' && typeof r.result === 'string' ? r.result : '');

export function decodePositions(vaults: readonly `0x${string}`[], reads: readonly Read[]): DecodedPosition[] {
  return vaults.map((address, i) => {
    const [nameR, symbolR, balR, maxR, valueR] = reads.slice(i * READS_PER_VAULT, i * READS_PER_VAULT + READS_PER_VAULT);
    const shares = big(balR);
    const max = big(maxR);
    return {
      address,
      name: str(nameR) || str(symbolR) || address,
      shares,
      // maxRedeem is capped by the free buffer, but never report more than held.
      instantRedeemable: max > shares ? shares : max,
      valueUsdc: shares === 0n ? 0n : big(valueR),
      unreadable: balR?.status !== 'success',
    };
  });
}

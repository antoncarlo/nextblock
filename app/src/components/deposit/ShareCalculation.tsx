'use client';

import { useReadContract } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { getSharePriceNumber } from '@/lib/formatting';

interface ShareCalculationProps {
  mode: 'deposit' | 'withdraw';
  amount: bigint;
  totalAssets: bigint;
  totalSupply: bigint;
  /** The vault to ask for the deposit quote. */
  vaultAddress?: `0x${string}`;
}

/**
 * What the transaction gives back, shown before signing.
 *
 * For a deposit the figure is the vault's own quote (`previewDeposit`), not a division done
 * here: while a claim is reserved the vault prices a deposit before the reserve, so the
 * shares received differ from deposit / share price. If the quote cannot be read, no figure
 * is shown rather than an estimate that could be wrong.
 */
export function ShareCalculation({
  mode,
  amount,
  totalAssets,
  totalSupply,
  vaultAddress,
}: ShareCalculationProps) {
  const sharePrice = getSharePriceNumber(totalAssets, totalSupply);
  const amountUSDC = Number(amount) / 1e6;

  const quote = useReadContract({
    address: vaultAddress,
    abi: INSURANCE_VAULT_ABI,
    functionName: 'previewDeposit',
    args: [amount],
    query: { enabled: mode === 'deposit' && vaultAddress !== undefined && amount > 0n },
  });

  if (amount <= 0n) return null;

  if (mode === 'deposit') {
    const shares = typeof quote.data === 'bigint' ? Number(quote.data) / 1e18 : undefined;
    // What one share costs in this deposit: differs from the redemption price while a claim is reserved.
    const entryPrice = shares !== undefined && shares > 0 ? amountUSDC / shares : undefined;

    return (
      <div className="p-3 glass-tile">
        <div className="flex items-center justify-between">
          <span className="text-xs text-gray-500">You will receive</span>
          <span className="font-mono-num text-sm font-semibold text-gray-900">
            {shares !== undefined
              ? `${shares.toLocaleString('en-US', { maximumFractionDigits: 2 })} shares`
              : quote.isLoading
                ? 'Reading the quote…'
                : 'Quote unavailable'}
          </span>
        </div>
        <div className="mt-1.5 flex items-center justify-between">
          <span className="text-xs text-gray-500">Price for this deposit</span>
          <span className="font-mono-num text-xs text-gray-600">
            {entryPrice !== undefined ? `1 share = $${entryPrice.toFixed(4)} USDC` : '—'}
          </span>
        </div>
      </div>
    );
  }

  // Withdraw mode: user gets USDC
  return (
    <div className="p-3 glass-tile">
      <div className="flex items-center justify-between">
        <span className="text-xs text-gray-500">You will receive</span>
        <span className="font-mono-num text-sm font-semibold text-gray-900">
          ~${amountUSDC.toLocaleString('en-US', { maximumFractionDigits: 2 })} USDC
        </span>
      </div>
      <div className="mt-1.5 flex items-center justify-between">
        <span className="text-xs text-gray-500">Exchange rate</span>
        <span className="font-mono-num text-xs text-gray-600">
          1 share = ${sharePrice.toFixed(4)} USDC
        </span>
      </div>
    </div>
  );
}

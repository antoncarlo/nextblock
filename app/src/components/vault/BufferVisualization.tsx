'use client';

import { formatUSDC, formatUSDCRaw, formatBufferRatio } from '@/lib/formatting';

interface BufferVisualizationProps {
  /** Net assets of the vault: what the shares are worth. */
  totalAssets: bigint;
  /** Capital committed to lines on ceded portfolios (`totalPortfolioAllocated`). */
  committedCapital: bigint;
  /** Approved claims not yet paid. */
  pendingClaims: bigint;
  bufferBps: bigint;
}

/**
 * Where the vault's capital is: committed to lines on portfolios, or free. Net assets are
 * the whole bar. Claim reserves are already taken out of net assets, so they are stated
 * beside the bar and are not a part of it.
 */
export function BufferVisualization({
  totalAssets,
  committedCapital,
  pendingClaims,
  bufferBps,
}: BufferVisualizationProps) {
  const committed = committedCapital < totalAssets ? committedCapital : totalAssets;
  const free = totalAssets - committed;
  // A ratio of two amounts, for the width of a bar only: never shown as a figure.
  const committedPct = totalAssets > 0n ? Number((committed * 10_000n) / totalAssets) / 100 : 0;

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-medium text-gray-700">Capital</h3>
        <span className="text-xs text-gray-400">Liquidity buffer: {formatBufferRatio(bufferBps)}</span>
      </div>

      <div
        className="flex h-4 w-full overflow-hidden rounded-full bg-gray-100"
        role="img"
        aria-label={`${formatUSDCRaw(committed)} USDC committed to portfolios, ${formatUSDCRaw(free)} USDC free`}
      >
        {committedPct > 0 && (
          <div className="transition-all duration-500" style={{ width: `${committedPct}%`, background: '#1B3A6B' }} />
        )}
        <div className="flex-1 transition-all duration-500" style={{ background: '#B8C4D6' }} />
      </div>

      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: '#1B3A6B' }} />
          <span className="text-xs text-gray-600">
            Committed to portfolios <span className="font-mono-num font-medium">{formatUSDC(committed)}</span>
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: '#B8C4D6' }} />
          <span className="text-xs text-gray-600">
            Free <span className="font-mono-num font-medium">{formatUSDC(free)}</span>
          </span>
        </div>
      </div>

      {pendingClaims > 0n && (
        <p className="mt-2 text-xs text-gray-500">
          Claim reserves of <span className="font-mono-num font-medium">{formatUSDCRaw(pendingClaims)}</span> USDC are set
          aside for approved claims and are already taken out of the net assets above.
        </p>
      )}
    </div>
  );
}

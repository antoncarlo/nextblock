'use client';

import { useReadContract } from 'wagmi';
import { CLAIM_MANAGER_ABI, COMPLIANCE_REGISTRY_ABI } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import { formatDate } from '@/hooks/usePortfolioRegistry';

export interface ExitHold {
  /** The Sentinel has paused the vault. */
  paused: boolean;
  /** A claim on the vault awaits a decision and its decision period is not over. */
  claimHold: boolean;
  /** Claims on the vault that await a decision. */
  openClaims: bigint;
  /** Unix seconds after which the claim hold ends by itself; 0 when unknown. */
  holdUntil: bigint;
  /** True when capital cannot leave the vault for either reason. */
  held: boolean;
}

/**
 * Why capital cannot leave a vault right now, read from the contracts: a pause by the
 * Sentinel, or a claim on the vault that awaits a decision. The claim hold is the
 * contract's own answer (`exitsHeld`), so it ends here at the same moment it ends
 * on-chain. When the answer cannot be read (a vault deployed before these rules has
 * neither) nothing is reported as held.
 */
export function useExitHold(vaultAddress: `0x${string}`): ExitHold {
  const { claimManager, complianceRegistry } = useAddresses();

  const paused = useReadContract({
    address: complianceRegistry,
    abi: COMPLIANCE_REGISTRY_ABI,
    functionName: 'vaultPaused',
    args: [vaultAddress],
    query: { enabled: Boolean(complianceRegistry) },
  });
  const claimQuery = { enabled: Boolean(claimManager) };
  const heldByClaim = useReadContract({
    address: claimManager,
    abi: CLAIM_MANAGER_ABI,
    functionName: 'exitsHeld',
    args: [vaultAddress],
    query: claimQuery,
  });
  const open = useReadContract({
    address: claimManager,
    abi: CLAIM_MANAGER_ABI,
    functionName: 'openClaims',
    args: [vaultAddress],
    query: claimQuery,
  });
  const until = useReadContract({
    address: claimManager,
    abi: CLAIM_MANAGER_ABI,
    functionName: 'holdUntil',
    args: [vaultAddress],
    query: claimQuery,
  });

  const isPaused = paused.data === true;
  const claimHold = heldByClaim.data === true;
  return {
    paused: isPaused,
    claimHold,
    openClaims: typeof open.data === 'bigint' ? open.data : 0n,
    holdUntil: typeof until.data === 'bigint' ? until.data : 0n,
    held: isPaused || claimHold,
  };
}

/** Says why withdrawals are held, so the hold is never silent. Renders nothing when they are open. */
export function ExitHoldNotice({ hold }: { hold: ExitHold }) {
  if (hold.paused) {
    return (
      <p className="p-3 text-xs leading-5 glass-note glass-note-warn" role="status">
        This vault is paused by the Sentinel. No funds move in or out until it is reopened.
      </p>
    );
  }
  if (hold.claimHold) {
    return (
      <p className="p-3 text-xs leading-5 glass-note glass-note-info" role="status">
        Withdrawals are on hold:{' '}
        {hold.openClaims > 1n
          ? `${hold.openClaims.toString()} claims on this vault are`
          : 'a claim on this vault is'}{' '}
        awaiting a decision by the claims committee. While a loss is being decided nobody can
        leave ahead of the others. Withdrawals reopen as soon as the claim is approved or
        rejected
        {hold.holdUntil > 0n ? `, and after ${formatDate(hold.holdUntil)} at the latest.` : '.'}
      </p>
    );
  }
  return null;
}

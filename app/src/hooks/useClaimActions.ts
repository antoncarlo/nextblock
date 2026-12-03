'use client';

import { useCallback, useState } from 'react';
import { useChainId, useWriteContract } from 'wagmi';
import { useTxOutcome } from './useTxOutcome';
import { CLAIM_MANAGER_ABI } from '@/config/contracts';
import { useAddresses } from './useAddresses';
import { ClaimType } from './useClaimLifecycle';

/**
 * `submitClaim` as the generation deployed before the filing rule has it: no date of the
 * loss. Used only while the claim manager in use does not answer `FILING_PERIOD`; the
 * generated ABI above carries the current signature, with the date.
 */
const SUBMIT_CLAIM_UNDATED_ABI = [
  {
    type: 'function',
    name: 'submitClaim',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'vault', type: 'address' },
      { name: 'portfolioId', type: 'uint256' },
      { name: 'amount', type: 'uint256' },
      { name: 'claimType', type: 'uint8' },
      { name: 'evidenceHash', type: 'bytes32' },
    ],
    outputs: [{ name: 'claimId', type: 'uint256' }],
  },
] as const;

/** The institutional stack lives on Base Sepolia only. */
const REQUIRED_CHAIN_ID = 84532;
const WRONG_CHAIN_MESSAGE = 'Please switch to Base Sepolia (chain 84532) to continue.';

/**
 * Claim lifecycle write actions, gated on-chain by ClaimManager's roles.
 * Every helper guards the active chain before sending; nothing here can
 * approve or pay outside the contract's separation of powers (the UI only
 * surfaces the calls the connected wallet's role is allowed to make).
 */
export function useClaimActions(onDone?: () => void) {
  const { claimManager } = useAddresses();
  const chainId = useChainId();
  const isWrongChain = chainId !== REQUIRED_CHAIN_ID;

  const { writeContract, data: txHash, isPending, error, reset } = useWriteContract();
  // A fetched receipt is not a successful transaction: a reverted one has a
  // receipt too. Success is what the receipt's status says.
  const outcome = useTxOutcome(txHash);
  const isConfirming = outcome.pending;

  const [guardError, setGuardError] = useState<string | null>(null);

  const send = useCallback(
    (functionName: string, args: readonly unknown[], abi: readonly unknown[] = CLAIM_MANAGER_ABI) => {
      setGuardError(null);
      if (chainId !== REQUIRED_CHAIN_ID) {
        setGuardError(WRONG_CHAIN_MESSAGE);
        return;
      }
      // Localized cast: this is a generic dispatcher over a single typed ABI,
      // so wagmi's per-function overloads cannot be inferred from the string.
      writeContract(
        {
          address: claimManager,
          abi,
          functionName,
          args,
        } as Parameters<typeof writeContract>[0],
        { onSuccess: () => onDone?.() },
      );
    },
    [chainId, claimManager, writeContract, onDone],
  );

  return {
    isWrongChain,
    isPending,
    isConfirming,
    /** Receipt-confirmed success. Never true for a reverted transaction. */
    isSuccess: outcome.confirmed,
    isReverted: outcome.reverted,
    txHash,
    error:
      guardError ??
      (error ? error.message.split('\n')[0] : outcome.reverted ? 'The transaction was mined but reverted: the contract refused it and nothing changed.' : null),
    reset: () => {
      setGuardError(null);
      reset();
    },

    // Cedant. `lossTime` (unix seconds) is the date of the loss the filing rule counts
    // from; it is left out only for a claim manager deployed before that rule.
    submitClaim: (
      vault: `0x${string}`,
      portfolioId: bigint,
      amount: bigint,
      claimType: ClaimType,
      evidenceHash: `0x${string}`,
      lossTime?: bigint,
    ) =>
      lossTime === undefined
        ? send('submitClaim', [vault, portfolioId, amount, claimType, evidenceHash], SUBMIT_CLAIM_UNDATED_ABI)
        : send('submitClaim', [vault, portfolioId, amount, claimType, evidenceHash, lossTime]),

    // Permissionless: mirror the AI advisory store into the lifecycle
    attachAssessment: (claimId: bigint) => send('attachAssessment', [claimId]),

    // Sentinel (risk powers only; cannot approve or move funds)
    disputeClaim: (claimId: bigint, reason: string) => send('disputeClaim', [claimId, reason]),
    freezeClaim: (claimId: bigint) => send('freezeClaim', [claimId]),
    unfreezeClaim: (claimId: bigint) => send('unfreezeClaim', [claimId]),

    // Claims Committee (the only approval authority)
    resolveDispute: (claimId: bigint, uphold: boolean) => send('resolveDispute', [claimId, uphold]),
    approveClaim: (claimId: bigint, approvedAmount: bigint) => send('approveClaim', [claimId, approvedAmount]),
    rejectClaim: (claimId: bigint, reason: string) => send('rejectClaim', [claimId, reason]),

    // Permissionless: trigger the vault payout of an approved claim
    executeClaim: (claimId: bigint) => send('executeClaim', [claimId]),
  };
}

'use client';

import { useCallback, useState } from 'react';
import { useAccount, usePublicClient, useSendTransaction } from 'wagmi';
import { decodeErrorResult, type Abi, type Hex } from 'viem';
import { useMarketRefresh } from '@/hooks/useMarketRefresh';
import { RECEIPT_TIMEOUT_MS } from '@/lib/lending/flow';

export interface SequenceCall {
  label: string;
  to: `0x${string}`;
  data: Hex;
}

export interface SequenceStep {
  label: string;
  state: 'waiting' | 'active' | 'done' | 'failed';
  /** true once the wallet has sent it and the receipt is awaited */
  sent: boolean;
  hash?: `0x${string}`;
}

export interface SequenceFailure {
  /** the custom error the contract answered with, when the call was refused and it could be read */
  errorName: string | null;
  message: string;
  /** the transaction was mined and reverted */
  reverted: boolean;
}

export interface TxSequence {
  status: 'idle' | 'running' | 'done' | 'failed';
  steps: SequenceStep[];
  failure: SequenceFailure | null;
  run: (calls: readonly SequenceCall[]) => Promise<boolean>;
  reset: () => void;
}

/** The custom error inside whatever the node answered to a refused call. */
function errorNameOf(err: unknown, abis: readonly Abi[]): string | null {
  let e: unknown = err;
  for (let depth = 0; depth < 10 && e && typeof e === 'object'; depth++) {
    const raw = (e as { data?: unknown }).data;
    const hex = typeof raw === 'string' ? raw : (raw as { data?: unknown } | undefined)?.data;
    if (typeof hex === 'string' && /^0x[0-9a-fA-F]{8}/.test(hex)) {
      for (const abi of abis) {
        try {
          return decodeErrorResult({ abi, data: hex as Hex }).errorName;
        } catch {
          // not an error of this contract
        }
      }
      return null;
    }
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * Transactions sent one after the other, each only when the one before is confirmed. A
 * call is simulated before the wallet is asked to sign, so a refusal is known before
 * anything is sent; a receipt is awaited with a limit and its status is read, because a
 * reverted transaction has a receipt too.
 */
export function useTxSequence(chainId: number, errorAbis: readonly Abi[] = []): TxSequence {
  const { address } = useAccount();
  const client = usePublicClient({ chainId });
  const { sendTransactionAsync } = useSendTransaction();
  const refreshMarket = useMarketRefresh();
  const [status, setStatus] = useState<TxSequence['status']>('idle');
  const [steps, setSteps] = useState<SequenceStep[]>([]);
  const [failure, setFailure] = useState<SequenceFailure | null>(null);

  const run = useCallback(
    async (calls: readonly SequenceCall[]) => {
      if (!address || !client || calls.length === 0) return false;
      let current: SequenceStep[] = calls.map((c) => ({ label: c.label, state: 'waiting', sent: false }));
      const mark = (i: number, patch: Partial<SequenceStep>) => {
        current = current.map((s, k) => (k === i ? { ...s, ...patch } : s));
        setSteps(current);
      };
      setFailure(null);
      setStatus('running');
      setSteps(current);
      for (let i = 0; i < calls.length; i++) {
        const call = calls[i]!;
        mark(i, { state: 'active' });
        try {
          await client.call({ account: address, to: call.to, data: call.data });
          const hash = await sendTransactionAsync({ chainId, to: call.to, data: call.data });
          mark(i, { sent: true, hash });
          const receipt = await client.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
          if (receipt.status !== 'success') {
            mark(i, { state: 'failed' });
            setFailure({ errorName: null, message: 'The transaction was refused on chain.', reverted: true });
            setStatus('failed');
            return false;
          }
          refreshMarket(receipt);
          mark(i, { state: 'done' });
        } catch (err) {
          mark(i, { state: 'failed' });
          const timedOut = (err as { name?: string })?.name === 'WaitForTransactionReceiptTimeoutError';
          setFailure({
            errorName: errorNameOf(err, errorAbis),
            message: timedOut ? 'No receipt arrived in time.' : err instanceof Error ? err.message.split('\n')[0]! : String(err),
            reverted: false,
          });
          setStatus('failed');
          return false;
        }
      }
      setStatus('done');
      return true;
    },
    [address, chainId, client, errorAbis, refreshMarket, sendTransactionAsync],
  );

  const reset = useCallback(() => {
    setStatus('idle');
    setSteps([]);
    setFailure(null);
  }, []);

  return { status, steps, failure, run, reset };
}

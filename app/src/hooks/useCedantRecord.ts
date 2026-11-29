'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSignMessage } from 'wagmi';
import { cedantProofHeaders, cedantReadMessage } from '@/lib/cedant/access';
import { OPERATOR_AUTH_WINDOW_SECONDS } from '@/lib/kyb/schema';

/**
 * A cedant's own record, read with a signature from its wallet.
 *
 * The wallet is asked only when the person presses the button. The signature is kept in
 * memory (never stored) and reused while the server still accepts it, so the page can
 * refresh and the dashboard does not ask again right after onboarding.
 */

/** Stop using a signature a little before the server stops accepting it. */
const USABLE_SECONDS = OPERATOR_AUTH_WINDOW_SECONDS - 30;
const proofs = new Map<string, { timestamp: number; signature: string }>();

function usableProof(wallet: string) {
  const proof = proofs.get(wallet.toLowerCase());
  return proof && Math.floor(Date.now() / 1000) - proof.timestamp < USABLE_SECONDS ? proof : null;
}

export type CedantRecord<T> =
  | { state: 'locked'; message: string | null }
  | { state: 'loading' }
  | { state: 'none' }
  | { state: 'ready'; data: T; stale: boolean };

export function useCedantRecord<T>(path: string | null, wallet: `0x${string}` | undefined) {
  const { signMessageAsync } = useSignMessage();
  const [record, setRecord] = useState<CedantRecord<T>>({ state: 'locked', message: null });
  const [signing, setSigning] = useState(false);

  /** Reads with the signature already given; without one, what is shown stays, marked old. */
  const refresh = useCallback(async () => {
    if (!path || !wallet) return;
    const proof = usableProof(wallet);
    if (!proof) {
      setRecord((current) => (current.state === 'ready' ? { ...current, stale: true } : { state: 'locked', message: null }));
      return;
    }
    try {
      const response = await fetch(path, { headers: cedantProofHeaders(proof.timestamp, proof.signature), cache: 'no-store' });
      if (response.status === 404) {
        setRecord({ state: 'none' });
        return;
      }
      if (!response.ok) {
        if (response.status === 401) proofs.delete(wallet.toLowerCase());
        setRecord({ state: 'locked', message: `Could not read your record (HTTP ${response.status}). Sign again to retry.` });
        return;
      }
      const data = (await response.json()) as T;
      setRecord({ state: 'ready', data, stale: false });
    } catch {
      setRecord({ state: 'locked', message: 'Network error. Sign again to retry.' });
    }
  }, [path, wallet]);

  /** Called by the button. */
  const unlock = useCallback(async () => {
    if (!path || !wallet) return;
    setSigning(true);
    try {
      if (!usableProof(wallet)) {
        const timestamp = Math.floor(Date.now() / 1000);
        const signature = await signMessageAsync({ message: cedantReadMessage(wallet, timestamp) });
        proofs.set(wallet.toLowerCase(), { timestamp, signature });
      }
      setRecord((current) => (current.state === 'ready' ? current : { state: 'loading' }));
      await refresh();
    } catch {
      setRecord({ state: 'locked', message: 'The signature was not completed.' });
    } finally {
      setSigning(false);
    }
  }, [path, wallet, signMessageAsync, refresh]);

  // Another wallet or record: start closed, and open by itself only with a signature already given.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRecord({ state: 'locked', message: null });
    if (wallet && usableProof(wallet)) void refresh();
  }, [path, wallet, refresh]);

  return { record, signing, unlock, refresh };
}

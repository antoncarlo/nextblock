'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSignMessage } from 'wagmi';
import { cedantProofHeaders } from '@/lib/cedant/access';
import { reinsurerNameAction } from '@/lib/cedant/names';
import { OPERATOR_AUTH_WINDOW_SECONDS, operatorAuthMessage } from '@/lib/kyb/schema';

/**
 * The company name of a Reinsurer, read by a Syndicate with a signature from its wallet.
 *
 * The wallet is asked only when the person presses the button. The signature is kept in
 * memory, never stored, and reused while the server still accepts it, so the next
 * portfolio opens with the name already shown.
 */
const USABLE_SECONDS = OPERATOR_AUTH_WINDOW_SECONDS - 30;
const proofs = new Map<string, { timestamp: number; signature: string }>();

function usableProof(viewer: string) {
  const proof = proofs.get(viewer.toLowerCase());
  return proof && Math.floor(Date.now() / 1000) - proof.timestamp < USABLE_SECONDS ? proof : null;
}

export type ReinsurerName =
  | { state: 'closed'; message: string | null }
  | { state: 'loading' }
  | { state: 'none' }
  | { state: 'ready'; name: string };

export function useReinsurerName(viewer: `0x${string}` | undefined, reinsurer: `0x${string}` | undefined) {
  const { signMessageAsync } = useSignMessage();
  const [result, setResult] = useState<ReinsurerName>({ state: 'closed', message: null });
  const [signing, setSigning] = useState(false);

  const read = useCallback(async () => {
    if (!viewer || !reinsurer) return;
    const proof = usableProof(viewer);
    if (!proof) return;
    setResult({ state: 'loading' });
    try {
      const response = await fetch(`/api/cedant/name?viewer=${viewer}&wallet=${reinsurer}`, {
        headers: cedantProofHeaders(proof.timestamp, proof.signature),
        cache: 'no-store',
      });
      if (!response.ok) {
        if (response.status === 401) proofs.delete(viewer.toLowerCase());
        setResult({
          state: 'closed',
          message:
            response.status === 403
              ? 'Only a Syndicate can read the Reinsurer name.'
              : 'The name could not be read. Try again.',
        });
        return;
      }
      const body = (await response.json()) as { name: string | null };
      setResult(body.name ? { state: 'ready', name: body.name } : { state: 'none' });
    } catch {
      setResult({ state: 'closed', message: 'The name could not be read. Check the connection and try again.' });
    }
  }, [viewer, reinsurer]);

  /** Called by the button. */
  const show = useCallback(async () => {
    if (!viewer || !reinsurer) return;
    setSigning(true);
    try {
      if (!usableProof(viewer)) {
        const timestamp = Math.floor(Date.now() / 1000);
        const signature = await signMessageAsync({ message: operatorAuthMessage(reinsurerNameAction(viewer), timestamp) });
        proofs.set(viewer.toLowerCase(), { timestamp, signature });
      }
      await read();
    } catch {
      setResult({ state: 'closed', message: 'The signature was not completed.' });
    } finally {
      setSigning(false);
    }
  }, [viewer, reinsurer, signMessageAsync, read]);

  // Another wallet or Reinsurer: start closed, and open by itself only with a signature already given.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setResult({ state: 'closed', message: null });
    if (viewer && usableProof(viewer)) void read();
  }, [viewer, reinsurer, read]);

  return { result, signing, show };
}

'use client';

import { useState } from 'react';
import { useAccount, useSignMessage } from 'wagmi';
import { cedantAuthMessage } from '@/lib/portfolio/authMessage';

const NO_DOCUMENT = '0x' + '0'.repeat(64);

/**
 * Opens the confidential document of a portfolio. The reader signs a message bound to the
 * document's fingerprint; the server checks who signs and answers with a link that lasts
 * one minute. Nothing is fetched without that signature.
 */
export function usePortfolioDocument(documentHash: string | undefined) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [state, setState] = useState<'idle' | 'fetching' | 'error'>('idle');
  const onFile = Boolean(documentHash && documentHash !== NO_DOCUMENT);

  const open = async () => {
    if (!address || !documentHash) return;
    setState('fetching');
    try {
      const hash = documentHash.toLowerCase();
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = await signMessageAsync({
        message: cedantAuthMessage(`portfolio:download:${hash}`, timestamp),
      });
      const res = await fetch('/api/portfolio/document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ documentHash: hash, address, timestamp, signature }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.url !== 'string') {
        setState('error');
        return;
      }
      window.open(data.url, '_blank', 'noopener');
      setState('idle');
    } catch {
      setState('error');
    }
  };

  return { onFile, state, open, canSign: Boolean(address) };
}

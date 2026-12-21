'use client';
import { useEffect, useRef } from 'react';
import { useDisconnect, useAccount } from 'wagmi';

const MARKER = 'nb_session_active';

/**
 * A wallet stays connected for the life of the tab, and no longer. The marker lives in
 * sessionStorage, which the browser keeps across a reload and drops when the tab closes:
 * so a reload keeps the session, and a wallet remembered from an earlier tab is let go
 * the first time it comes back on its own.
 */
export function AutoDisconnect() {
  const { disconnect } = useDisconnect();
  const { status } = useAccount();
  // Whether this tab already had a session when the page loaded.
  const hadSession = useRef<boolean | null>(null);
  const settled = useRef(false);

  useEffect(() => {
    if (hadSession.current === null) {
      try {
        hadSession.current = sessionStorage.getItem(MARKER) === '1';
      } catch {
        hadSession.current = true;
      }
    }
    // Only the first answer counts: a wallet the visitor connects later is theirs to keep.
    if (settled.current || status === 'reconnecting' || status === 'connecting') return;
    settled.current = true;
    if (status === 'connected' && hadSession.current === false) disconnect();
  }, [status, disconnect]);

  useEffect(() => {
    if (status !== 'connected' || !settled.current) return;
    try {
      sessionStorage.setItem(MARKER, '1');
    } catch {
      /* storage unavailable: nothing to remember */
    }
  }, [status]);

  return null;
}

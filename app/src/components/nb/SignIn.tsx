'use client';

import Link from 'next/link';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { X } from 'lucide-react';
import { NbDialog } from './Dialog';

const SignInContext = createContext<{ openSignIn: () => void }>({ openSignIn: () => {} });

/** Opens the Sign in window from anywhere in the application. */
export function useSignIn() {
  return useContext(SignInContext);
}

/**
 * The one way in: a window with the wallet, the e-mail gateway and the path for whoever is
 * new. The wallet list itself is the existing wallet window, opened once this one closes.
 */
export function SignInProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { openConnectModal } = useConnectModal();
  const openSignIn = useCallback(() => setOpen(true), []);
  const value = useMemo(() => ({ openSignIn }), [openSignIn]);

  return (
    <SignInContext.Provider value={value}>
      {children}
      <NbDialog open={open} onClose={() => setOpen(false)} variant="window" labelledBy="nb-sign-in-title">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/nb/pages/sign-in.webp"
          alt=""
          aria-hidden="true"
          width={388}
          height={230}
          style={{ width: '100%', height: 230, objectFit: 'cover', borderRadius: 8, display: 'block' }}
        />
        <div className="nb-dialog__head" style={{ marginTop: 24 }}>
          <h2 id="nb-sign-in-title" className="nb-dialog__title">
            Sign in
          </h2>
          <button type="button" className="nb-icon-btn" aria-label="Close" onClick={() => setOpen(false)}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div style={{ display: 'grid', gap: 12, marginTop: 24 }}>
          <button
            type="button"
            className="nb-btn nb-btn--primary nb-btn--block"
            onClick={() => {
              setOpen(false);
              openConnectModal?.();
            }}
          >
            Connect wallet
          </button>
          <Link href="/auth" className="nb-btn nb-btn--secondary nb-btn--block" onClick={() => setOpen(false)}>
            Continue with email
          </Link>
        </div>
        <p style={{ margin: '24px 0 0', fontSize: 14, color: 'var(--nb-ink-muted)' }}>
          New to NextBlock?{' '}
          <Link href="/app/apply" className="nb-link" onClick={() => setOpen(false)}>
            Get access
          </Link>
        </p>
      </NbDialog>
    </SignInContext.Provider>
  );
}

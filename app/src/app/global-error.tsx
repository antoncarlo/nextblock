'use client';

import { useEffect } from 'react';
import { boundaryLogLine, reloadOnceForStaleBuild } from '@/lib/error-boundary';

/**
 * Global error boundary — Next.js app router backstop that catches errors
 * thrown by the root layout itself (which the route-level `error.tsx` cannot
 * catch, since it lives inside the layout it's protecting).
 *
 * Renders a minimal page with its own <html>/<body> because the layout was
 * the thing that broke. Logs one structured line via console.error, with the
 * name and the message of the error, so Vercel log search can group these and
 * a failure can be traced — there's no Sentry SDK wired yet, but the call site
 * is in the right place when one lands. A page left open across a deploy
 * reloads once on its own.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(boundaryLogLine('global-error-boundary', error));
    reloadOnceForStaleBuild(error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          fontFamily:
            "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          // The shared stylesheet may be what failed: the glass look is written out here.
          background:
            'radial-gradient(40rem 28rem at 8% 0%, rgba(43,83,144,0.24), transparent 68%), radial-gradient(36rem 26rem at 96% 100%, rgba(96,156,226,0.26), transparent 66%), #eef1f7',
          color: '#0f1218',
        }}
      >
        <div
          style={{
            maxWidth: 440,
            margin: 16,
            padding: '32px 24px',
            textAlign: 'center',
            borderRadius: 22,
            border: '1px solid rgba(255,255,255,0.8)',
            background: 'rgba(255,255,255,0.8)',
            boxShadow:
              'inset 0 1px 0 #fff, 0 0 0 1px rgba(27,58,107,0.09), 0 18px 40px -24px rgba(27,58,107,0.38)',
          }}
        >
          <h1 style={{ fontSize: 20, fontWeight: 600, marginBottom: 8 }}>
            NextBlock encountered a critical error
          </h1>
          <p style={{ fontSize: 14, color: '#3b4252', marginBottom: 24 }}>
            The page failed to load. Your funds and on-chain state are unaffected. Reload the
            page, and write to info@nextblock.finance if the problem persists.
          </p>
          <button
            type="button"
            onClick={reset}
            style={{
              background: '#1b3a6b',
              color: '#fff',
              border: '1px solid rgba(255,255,255,0.2)',
              borderRadius: 999,
              minHeight: 44,
              padding: '10px 26px',
              fontSize: 14,
              fontWeight: 600,
              cursor: 'pointer',
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.3), 0 12px 24px -12px rgba(27,58,107,0.7)',
            }}
          >
            Reload
          </button>
        </div>
      </body>
    </html>
  );
}

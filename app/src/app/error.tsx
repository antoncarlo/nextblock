'use client';

import { useEffect } from 'react';
import { boundaryLogLine, reloadOnceForStaleBuild } from '@/lib/error-boundary';

/**
 * Route-level error boundary (Next.js app router convention). Renders a
 * recoverable fallback instead of a blank page and logs one structured line
 * with the name and the message of the error, so a failure can be traced.
 * A page left open across a deploy reloads once on its own.
 */
export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(boundaryLogLine('route-error-boundary', error));
    reloadOnceForStaleBuild(error);
  }, [error]);

  return (
    <div className="app-backdrop flex min-h-[60vh] flex-col items-center justify-center px-6">
      <div className="glass flex max-w-md flex-col items-center px-6 py-8 text-center">
        <h2 className="mb-2 text-lg font-semibold text-gray-900">
          Something went wrong
        </h2>
        <p className="mb-6 text-sm text-gray-600">
          An unexpected error occurred while rendering this page. Your funds and
          on-chain state are unaffected. You can retry, or reconnect your wallet
          if the problem persists.
        </p>
        <button
          type="button"
          onClick={reset}
          className="glass-btn glass-btn-primary"
        >
          Try again
        </button>
      </div>
    </div>
  );
}

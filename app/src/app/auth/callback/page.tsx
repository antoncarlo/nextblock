'use client';
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/integrations/supabase/client';

/**
 * Magic-link landing. supabase-js processes the token in the URL hash
 * automatically (detectSessionInUrl); this page waits for the session to
 * materialise, then forwards to the redirect target. A dead link (expired,
 * already used, opened in another browser) gets an explicit retry path
 * instead of a silent dead end.
 */

function CallbackInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirect = searchParams.get('redirect') ?? '/app';
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let settled = false;

    const { data: subscription } = supabase.auth.onAuthStateChange((event, session) => {
      if (cancelled || settled) return;
      if (session) {
        settled = true;
        router.replace(redirect);
      }
    });

    // The session may already be in storage (link opened twice, or password
    // sign-in landing here) — check once, then rely on the listener.
    supabase.auth.getSession().then(({ data }) => {
      if (cancelled || settled) return;
      if (data.session) {
        settled = true;
        router.replace(redirect);
      }
    });

    const timeout = setTimeout(() => {
      if (!cancelled && !settled) setFailed(true);
    }, 8000);

    return () => {
      cancelled = true;
      clearTimeout(timeout);
      subscription.subscription.unsubscribe();
    };
  }, [redirect, router]);

  return (
    <section className="nb-card nb-authcard" aria-live="polite">
      {failed ? (
        <>
          <h1 className="nb-dialog__title">This link did not work</h1>
          <p className="nb-authcard__lead">
            A sign-in link expires quickly and works once, in the browser where it was asked for. A new one takes a
            few seconds.
          </p>
          <Link className="nb-btn nb-btn--primary nb-btn--block" href="/auth">
            Request a new link
          </Link>
        </>
      ) : (
        <>
          <h1 className="nb-dialog__title">Signing you in…</h1>
          <p className="nb-authcard__lead">Checking the link. You are taken to the app in a moment.</p>
        </>
      )}
    </section>
  );
}

export default function AuthCallbackPage() {
  return (
    <Suspense fallback={null}>
      <CallbackInner />
    </Suspense>
  );
}

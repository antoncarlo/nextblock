'use client';
import { FormEvent, Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useEmailSession } from '@/hooks/useEmailSession';
import { supabase } from '@/integrations/supabase/client';

/**
 * Email sign-in / registration gateway.
 *
 * Magic link by default (a NEW address becomes an account on the first
 * link — self-service registration); password sign-in for accounts that set
 * one. The email identity carries ZERO protocol privileges by itself:
 * admin/KYB roles are granted server-side only, and on-chain actions always
 * require an authorized wallet signature. Redirect target comes from
 * ?redirect= (default /app).
 */

function AuthPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirect = searchParams.get('redirect') ?? '/app';
  const { isEmailAuthenticated, profile, signInWithEmail } = useEmailSession();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  async function handleSetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (newPassword.length < 8) {
      setPasswordError('The password needs at least 8 characters.');
      return;
    }
    setSavingPassword(true);
    setPasswordError(null);
    const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
    setSavingPassword(false);
    if (updateError) {
      setPasswordError(updateError.message);
      return;
    }
    setPasswordSaved(true);
    setNewPassword('');
  }

  if (isEmailAuthenticated) {
    return (
      <section className="nb-card nb-authcard">
        <h1 className="nb-dialog__title">You are signed in</h1>
        <p className="nb-authcard__lead">
          {profile?.user.email ?? 'Your e-mail account is active.'} The e-mail account follows your applications and
          notices. Anything on chain still needs an authorized wallet.
        </p>

        <form onSubmit={handleSetPassword} className="nb-form">
          <div className="nb-field">
            <label className="nb-label" htmlFor="auth-new-password">
              {passwordSaved ? 'Password saved. You can sign in with it from now on' : 'Set a password, to skip the link next time'}
            </label>
            <input id="auth-new-password" className="nb-input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" aria-describedby="auth-new-password-hint" />
            <p id="auth-new-password-hint" className="nb-hint">
              At least 8 characters. Optional.
            </p>
            {passwordError && (
              <p className="nb-error" role="alert">
                {passwordError}
              </p>
            )}
          </div>
          <button type="submit" className="nb-btn nb-btn--secondary nb-btn--block" disabled={savingPassword || newPassword.length === 0}>
            {savingPassword ? 'Saving' : passwordSaved ? 'Update password' : 'Save password'}
          </button>
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" onClick={() => router.replace(redirect)}>
            Continue to the app
          </button>
        </form>
      </section>
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    const result = await signInWithEmail(email, password);
    setSubmitting(false);
    if (!result.ok) {
      setError(result.error ?? 'We could not sign you in. Try again.');
      return;
    }
    if (result.mode === 'password') {
      router.replace(redirect);
      return;
    }
    setSentTo(email.trim().toLowerCase());
  }

  return (
    <section className="nb-card nb-authcard">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="nb-authcard__img" src="/nb/pages/sign-in.webp" alt="" aria-hidden="true" width={388} height={230} />
      <h1 className="nb-dialog__title">Sign in or register</h1>
      <p className="nb-authcard__lead">
        Enter your e-mail and we send you a link to sign in. A new address becomes an account on its first link. The
        e-mail account follows your applications and notices. Anything on chain needs a connected, authorized wallet.
      </p>

      {sentTo ? (
        <div className="nb-notice nb-authcard__sent" role="status">
          <p>
            <strong>Link sent to {sentTo}.</strong> Open it on this device to finish signing in. Look in the spam folder
            if it has not arrived within a minute.
          </p>
          <button type="button" className="nb-link nb-link--button" onClick={() => setSentTo(null)}>
            Use a different address
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="nb-form">
          <div className="nb-field">
            <label className="nb-label" htmlFor="auth-email">
              Email
            </label>
            <input id="auth-email" className="nb-input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" autoComplete="email" />
          </div>
          <div className="nb-field">
            <label className="nb-label" htmlFor="auth-password">
              Password, only if you set one
            </label>
            <input id="auth-password" className="nb-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" aria-describedby="auth-password-hint" />
            <p id="auth-password-hint" className="nb-hint">
              Leave it empty to receive a link.
            </p>
          </div>
          {error && (
            <p className="nb-notice nb-notice--danger" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="nb-btn nb-btn--primary nb-btn--block" disabled={submitting}>
            {submitting ? 'Sending' : password ? 'Sign in' : 'Send sign-in link'}
          </button>
        </form>
      )}

      <p className="nb-authcard__foot">
        Prefer your wallet?{' '}
        <Link href="/app" className="nb-link">
          Open the app
        </Link>{' '}
        and choose Sign in. E-mail is only needed for applications and notices.
      </p>
    </section>
  );
}

export default function AuthPage() {
  return (
    <Suspense fallback={null}>
      <AuthPageInner />
    </Suspense>
  );
}

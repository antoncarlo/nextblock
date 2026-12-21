'use client';

import Link from 'next/link';
import { useEmailSession } from '@/hooks/useEmailSession';

/**
 * The e-mail account in the header. Signed out, it shows nothing: the Sign in window
 * offers "Continue with email". Signed in, it shows the address, and opens the account
 * page where the session is managed and closed.
 */
export function EmailAuthControls() {
  const { profile, isEmailAuthenticated } = useEmailSession();
  if (!isEmailAuthenticated || !profile) return null;

  return (
    <Link href="/auth" className="nb-ondark-pill" aria-label={`E-mail session ${profile.user.email}. Manage account`}>
      <span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}>{profile.user.email}</span>
    </Link>
  );
}

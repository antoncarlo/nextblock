'use client';

import Link from 'next/link';
import { useEmailSession } from '@/hooks/useEmailSession';

/**
 * Header email-account control — the standard-site pattern:
 *   signed out → ONE e-mail button, linking to the full /auth gateway
 *                (magic link, optional password, self-service registration);
 *   signed in  → account pill with the email and a dropdown (roles, account
 *                management, sign out).
 * No inline credential form in the header: credentials belong to /auth.
 */

/** On top of the glass-pill class: the header's size and the account colour. */
const pillStyle: React.CSSProperties = {
  gap: '8px',
  color: '#1B3A6B',
  fontFamily: "'Inter', sans-serif",
  fontWeight: 600,
  padding: '8px 14px',
};

export function EmailAuthControls() {
  const {
    profile,
    loading,
    profileLoading,
    isEmailAuthenticated,
    isAppAdmin,
    canOperateKyb,
    signOutEmail,
  } = useEmailSession();

  if (loading) {
    return <span className="glass-pill" style={pillStyle}>…</span>;
  }

  if (isEmailAuthenticated && profile) {
    const roleLabel = isAppAdmin ? 'Admin email' : canOperateKyb ? 'KYB email' : 'Email';
    return (
      <div className="relative group">
        <button type="button" className="glass-pill" style={pillStyle} aria-label="Email session active">
          <span>{roleLabel}</span>
          <span style={{ color: '#6B7280', maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {profile.user.email}
          </span>
        </button>
        <div
          className="absolute right-0 hidden group-hover:block glass"
          style={{ top: 'calc(100% + 8px)', width: '280px', padding: '14px', zIndex: 1000 }}
        >
          <p style={{ margin: '0 0 8px', fontSize: '12px', color: '#374151', lineHeight: 1.5 }}>
            E-mail session verified. On-chain actions still require a signature from an authorised wallet.
          </p>
          <p style={{ margin: '0 0 12px', fontSize: '11px', color: '#6B7280' }}>
            Roles: {profile.roles.join(', ') || 'none'}
            {profileLoading ? ' · updating…' : ''}
          </p>
          <Link
            href="/auth"
            style={{
              display: 'block',
              width: '100%',
              textAlign: 'center',
              border: '1px solid rgba(27,58,107,0.25)',
              background: 'rgba(27,58,107,0.06)',
              borderRadius: '10px',
              padding: '8px 10px',
              fontSize: '12px',
              fontWeight: 600,
              color: '#1B3A6B',
              textDecoration: 'none',
              marginBottom: '8px',
            }}
          >
            Manage account and password
          </Link>
          <button
            type="button"
            onClick={() => void signOutEmail()}
            style={{
              width: '100%',
              border: '1px solid #D1D5DB',
              background: '#F9FAFB',
              borderRadius: '10px',
              padding: '8px 10px',
              fontSize: '12px',
              fontWeight: 600,
              color: '#374151',
              cursor: 'pointer',
            }}
          >
            Sign out of the e-mail session
          </button>
        </div>
      </div>
    );
  }

  // Signed out. There are two ways in and each button names its own: this one is
  // e-mail, the one beside it is the wallet. Either is enough to enter. The long
  // label shows wherever the header has room for it.
  return (
    <Link href="/auth" className="glass-pill" style={pillStyle} aria-label="Sign in or register with e-mail">
      <span className="md:hidden lg:inline xl:hidden">E-mail</span>
      <span className="hidden md:inline lg:hidden xl:inline">Sign in with e-mail</span>
    </Link>
  );
}

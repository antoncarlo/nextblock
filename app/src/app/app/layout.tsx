import { Header } from '@/components/shared/Header';
import { AutoDisconnect } from '@/components/shared/AutoDisconnect';
import { ActiveRoleProvider } from '@/components/shared/WalletRoleIndicator';
import { NetworkAvailabilityNotice } from '@/components/shared/NetworkAvailabilityNotice';
import { DeployerWalletWarning } from '@/components/shared/DeployerWalletWarning';
import { VerificationReminder } from '@/components/kyb/VerificationReminder';
import { IconsCredit } from '@/components/shared/IconsCredit';
import { SiteFooter } from '@/components/shared/SiteFooter';

// Evaluated at module scope, once per deployment — see the landing Footer.
const COPYRIGHT_YEAR = new Date().getFullYear();

export default function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <ActiveRoleProvider>
      <div className="app-backdrop">
      <AutoDisconnect />
      <Header />
      <VerificationReminder />
      <NetworkAvailabilityNotice />
      <DeployerWalletWarning />
      <main>{children}</main>
      </div>

      {/* Venetian footer frieze */}
      <footer
        style={{
          backgroundColor: '#FFFFFF',
          borderTop: '1px solid rgba(0,0,0,0.06)',
        }}
      >
        {/* Decorative illustration */}
        <div className="w-full overflow-hidden">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/assets/venice-footer-frieze.png"
            alt=""
            aria-hidden="true"
            style={{
              width: '100%',
              height: 'auto',
              display: 'block',
              objectFit: 'cover',
            }}
          />
        </div>

        <SiteFooter />

        {/* Bottom bar */}
        <div
          style={{
            borderTop: '1px solid rgba(0,0,0,0.06)',
          }}
        >
          <div
            className="mx-auto flex flex-col md:flex-row items-center justify-between gap-4"
            style={{
              maxWidth: '1200px',
              padding: '20px 40px',
            }}
          >
            <p
              style={{
                fontFamily: "'Inter', sans-serif",
                fontSize: '13px',
                color: '#9A9A9A',
              }}
            >
              © {COPYRIGHT_YEAR} NextBlock. All rights reserved. ·{' '}
              <a href="/privacy" style={{ color: 'inherit', textDecoration: 'underline' }}>Privacy</a> ·{' '}
              <a href="/terms" style={{ color: 'inherit', textDecoration: 'underline' }}>Terms</a> ·{' '}
              <IconsCredit />
            </p>
            <p
              style={{
                fontFamily: "'Inter', sans-serif",
                fontSize: '13px',
                color: '#9A9A9A',
              }}
            >
              Built on Base · Secured by Ethereum
            </p>
          </div>
        </div>
      </footer>
    </ActiveRoleProvider>
  );
}

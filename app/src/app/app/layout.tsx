import { IBM_Plex_Sans, Playfair_Display } from 'next/font/google';
import Link from 'next/link';
import { Header } from '@/components/shared/Header';
import { AutoDisconnect } from '@/components/shared/AutoDisconnect';
import { ActiveRoleProvider } from '@/components/shared/WalletRoleIndicator';
import { NetworkAvailabilityNotice } from '@/components/shared/NetworkAvailabilityNotice';
import { DeployerWalletWarning } from '@/components/shared/DeployerWalletWarning';
import { VerificationReminder } from '@/components/kyb/VerificationReminder';
import { IconsCredit } from '@/components/shared/IconsCredit';
import { SignInProvider } from '@/components/nb/SignIn';
import { WalletFrame } from '@/components/shared/WalletFrame';

// Served from our own address: the two families of the application.
const plex = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-plex', display: 'swap' });
const playfair = Playfair_Display({ subsets: ['latin'], weight: ['400'], variable: '--font-playfair', display: 'swap' });

// Evaluated at module scope, once per deployment.
const COPYRIGHT_YEAR = new Date().getFullYear();

export default function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <WalletFrame>
    <ActiveRoleProvider>
      <div className={`nb-app ${plex.variable} ${playfair.variable}`}>
        <SignInProvider>
          <AutoDisconnect />
          <Header />
          <VerificationReminder />
          <NetworkAvailabilityNotice />
          <DeployerWalletWarning />
          <main>{children}</main>
          <footer className="nb-footer nb-on-navy">
            <div className="nb-wrap nb-footer__row">
              <p style={{ margin: 0 }}>© {COPYRIGHT_YEAR} NextBlock</p>
              <ul>
                <li>
                  <Link href="/terms">Terms</Link>
                </li>
                <li>
                  <Link href="/privacy">Privacy</Link>
                </li>
                <li>
                  <Link href="/terms#risk">Risk disclosure</Link>
                </li>
                <li>
                  <Link href="/app/contact">Contact</Link>
                </li>
                <li>
                  <IconsCredit />
                </li>
              </ul>
            </div>
          </footer>
        </SignInProvider>
      </div>
    </ActiveRoleProvider>
    </WalletFrame>
  );
}

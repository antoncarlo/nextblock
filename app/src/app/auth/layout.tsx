import { IBM_Plex_Sans, Playfair_Display } from 'next/font/google';
import type { Metadata } from 'next';
import Link from 'next/link';
import { appMetadata } from '@/lib/site/app-metadata';
import { WalletFrame } from '@/components/shared/WalletFrame';
import { SiteFooter } from '@/components/site/SiteFooter';

// The two families of the application, served from our own address.
const plex = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-plex', display: 'swap' });
const playfair = Playfair_Display({ subsets: ['latin'], weight: ['400'], variable: '--font-playfair', display: 'swap' });

export const metadata: Metadata = appMetadata(
  'Sign In or Register | NextBlock',
  'Sign in to NextBlock with a link sent by e-mail. The e-mail account follows your applications and notices.',
);

/**
 * The e-mail sign-in pages wear the application's header, with the ways out a visitor needs.
 * Author: Anton Carlo Santoro
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`nb-app ${plex.variable} ${playfair.variable}`}>
      <header className="nb-header nb-on-navy">
        <div className="nb-wrap nb-header__row">
          <Link href="/" aria-label="NextBlock home" className="nb-wordmark">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/nb/wordmark.svg" alt="NextBlock" width={170} height={24} className="nb-wordmark__full" />
          </Link>
          <nav aria-label="Site" className="nb-nav nb-nav--plain">
            <Link href="/app">Market</Link>
            <Link href="/app/apply">Get access</Link>
          </nav>
        </div>
      </header>
      <main className="nb-authpage">
        <WalletFrame>{children}</WalletFrame>
      </main>
      <SiteFooter />
    </div>
  );
}

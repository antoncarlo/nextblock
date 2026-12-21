import { IBM_Plex_Sans, Playfair_Display } from 'next/font/google';
import Link from 'next/link';

// The two families of the application, served from our own address.
const plex = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-plex', display: 'swap' });
const playfair = Playfair_Display({ subsets: ['latin'], weight: ['400'], variable: '--font-playfair', display: 'swap' });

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
            <img src="/assets/logo-white.svg" alt="NextBlock" width={142} height={142} style={{ left: -3.5, top: -55 }} />
          </Link>
          <nav aria-label="Site" className="nb-nav nb-nav--plain">
            <Link href="/app">Market</Link>
            <Link href="/app/apply">Get access</Link>
          </nav>
        </div>
      </header>
      <main className="nb-authpage">{children}</main>
    </div>
  );
}

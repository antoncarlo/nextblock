import type { Metadata } from 'next';
import './globals.css';
import { siteFontVariables } from '@/lib/site/fonts';
import { TrackerScript } from '@/components/analytics/TrackerScript';
import { Analytics } from '@vercel/analytics/react';
import { PageTop } from '@/components/shared/PageTop';

const SITE = 'https://www.nextblock.finance';

export const metadata: Metadata = {
  // Lets every page give its address as a path and still publish the full one.
  metadataBase: new URL(SITE),
  title: 'NextBlock | Tokenized Reinsurance Vaults',
  description:
    'Institutional protocol for tokenizing reinsurance portfolios on Base. Syndicate-managed USDC vaults for approved institutional Investors.',
  // Base App domain-ownership verification (renders as
  // <meta name="base:app_id" content="…"> in the homepage head).
  other: {
    'base:app_id': '6a596b7558aaa84e3d067546',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={siteFontVariables}>
      <body className="min-h-screen antialiased">
        {/* The wallet and its libraries load only where they are used: the application, the sign-in pages and the console. */}
        {children}
        <PageTop />
        {/* Internal analytics (renders nothing; sendBeacon fire-and-forget). */}
        <TrackerScript />
        {/* Vercel Web Analytics (owner-requested; complements the internal
            system with Vercel's own dashboard — enable it in the Vercel UI). */}
        <Analytics />
      </body>
    </html>
  );
}

import type { Metadata } from 'next';
import './globals.css';
import { Providers } from '@/components/shared/Providers';
import { GlassLight } from '@/components/shared/GlassLight';
import { TrackerScript } from '@/components/analytics/TrackerScript';
import { Analytics } from '@vercel/analytics/react';

export const metadata: Metadata = {
  title: 'NextBlock | Tokenized Reinsurance Vaults',
  description:
    'Institutional protocol for tokenizing reinsurance portfolios on Base. Syndicate-managed USDC vaults for whitelisted Liquidity Providers.',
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
    <html lang="en">
      <body className="min-h-screen antialiased">
        <Providers>
          {children}
        </Providers>
        {/* The reflection on a glass card follows the mouse. */}
        <GlassLight />
        {/* Internal analytics (renders nothing; sendBeacon fire-and-forget). */}
        <TrackerScript />
        {/* Vercel Web Analytics (owner-requested; complements the internal
            system with Vercel's own dashboard — enable it in the Vercel UI). */}
        <Analytics />
      </body>
    </html>
  );
}

import type { Metadata } from 'next';
import './globals.css';
import { Providers } from '@/components/shared/Providers';
import { GlassLight } from '@/components/shared/GlassLight';
import { TrackerScript } from '@/components/analytics/TrackerScript';
import { Analytics } from '@vercel/analytics/react';

const SITE = 'https://www.nextblock.finance';

/** Who the site belongs to, for search engines. Only what is published elsewhere on the site. */
const ORGANIZATION = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': `${SITE}/#organization`,
      name: 'NextBlock',
      url: SITE,
      logo: `${SITE}/assets/logo-black.svg`,
      email: 'info@nextblock.finance',
      sameAs: ['https://x.com/NextBlockRWA', 'https://www.linkedin.com/company/next-block'],
    },
    { '@type': 'WebSite', '@id': `${SITE}/#website`, name: 'NextBlock', url: SITE, inLanguage: 'en', publisher: { '@id': `${SITE}/#organization` } },
  ],
};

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
    <html lang="en">
      <body className="min-h-screen antialiased">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(ORGANIZATION).replace(/</g, '\\u003c') }} />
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

import Link from 'next/link';
import { CONTACT_EMAIL } from '@/lib/contact';

/**
 * Application footer: the same sitemap on every page, so no page is a dead end.
 * Author: Anton Carlo Santoro
 */
const GROUPS: { title: string; links: { label: string; href: string }[] }[] = [
  {
    title: 'Start',
    links: [
      { label: 'Home', href: '/' },
      { label: 'Steps for each participant', href: '/app/start' },
      { label: 'Apply for access', href: '/app/apply' },
      { label: 'Contact', href: '/app/contact' },
    ],
  },
  {
    title: 'Liquidity Providers',
    links: [
      { label: 'Vault market', href: '/app' },
      { label: 'My portfolio and redemptions', href: '/app/portfolio' },
      { label: 'Borrow against shares', href: '/app/borrow' },
      { label: 'LP guide', href: '/app/start#lp' },
    ],
  },
  {
    title: 'Reinsurers',
    links: [
      { label: 'Reinsurer guide', href: '/app/start#reinsurer' },
      { label: 'My company and portfolios', href: '/app/my-company' },
      { label: 'Claims', href: '/app/claims' },
    ],
  },
  {
    title: 'Syndicates',
    links: [
      { label: 'Syndicate guide', href: '/app/start#syndicate' },
      { label: 'Syndicates', href: '/app/syndicates' },
      { label: 'Syndicate dashboard', href: '/app/syndicates/dashboard' },
    ],
  },
  {
    title: 'Resources',
    links: [
      { label: 'How the protocol works', href: '/how-it-works' },
      { label: 'Documentation', href: '/docs' },
      { label: 'Transparency', href: '/app/transparency' },
      { label: 'Insights', href: '/blog' },
      { label: 'Terms of Service', href: '/terms' },
      { label: 'Privacy Policy', href: '/privacy' },
    ],
  },
];

export function SiteFooter() {
  return (
    <nav aria-label="Site map" style={{ borderTop: '1px solid rgba(0,0,0,0.06)' }}>
      <div
        className="mx-auto grid grid-cols-2 gap-x-6 gap-y-8 px-4 py-10 sm:px-6 md:grid-cols-5 md:px-10"
        style={{ maxWidth: '1200px', fontFamily: "'Inter', sans-serif" }}
      >
        {GROUPS.map((group) => (
          <div key={group.title} style={{ minWidth: 0 }}>
            <p style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-heading)', marginBottom: '12px' }}>
              {group.title}
            </p>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '8px' }}>
              {group.links.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className="hover:underline" style={{ fontSize: '14px', color: 'var(--accent-navy)' }}>
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p
        className="mx-auto px-4 pb-8 sm:px-6 md:px-10"
        style={{ maxWidth: '1200px', fontFamily: "'Inter', sans-serif", fontSize: '13px', color: 'var(--text-label)' }}
      >
        Questions:{' '}
        <a href={`mailto:${CONTACT_EMAIL}`} className="hover:underline" style={{ color: 'var(--accent-navy)' }}>
          {CONTACT_EMAIL}
        </a>
      </p>
    </nav>
  );
}

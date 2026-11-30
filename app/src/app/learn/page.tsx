import Link from 'next/link';
import { JsonLd, SitePage, breadcrumbData, pageData } from '@/components/site/SitePage';
import { getDocGroups } from '@/lib/site/docs-content';
import { siteMetadata } from '@/lib/site/topic-page';
import { addressOf, LEARN_HREF } from '@/lib/site/topics';

const TITLE = 'Learn about NextBlock';
const DESCRIPTION =
  'Every page of the NextBlock documentation, by subject: the protocol, vaults, reinsurers, Liquidity Providers, the reinsurance framework, security and legal.';

export const metadata = siteMetadata({ href: LEARN_HREF, title: TITLE, description: DESCRIPTION });

export default function LearnIndexPage() {
  const crumbs = [
    { label: 'Home', href: '/' },
    { label: 'Learn', href: LEARN_HREF },
  ];
  return (
    <>
      <JsonLd data={pageData({ href: LEARN_HREF, title: TITLE, description: DESCRIPTION })} />
      <JsonLd data={breadcrumbData(crumbs)} />
      <SitePage crumbs={crumbs} title={TITLE} lead={DESCRIPTION}>
        <div style={{ display: 'grid', gap: 40 }}>
          {getDocGroups().map(({ group, pages }) => (
            <section key={group} aria-label={group}>
              <h2 style={{ fontSize: 26, marginBottom: 16 }}>{group}</h2>
              <ul className="grid gap-4 sm:grid-cols-2" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {pages.map((page) => (
                  <li key={page.path}>
                    <Link
                      href={addressOf(page.path)}
                      className="glass glass-hover"
                      style={{ display: 'block', height: '100%', padding: '18px 20px', textDecoration: 'none' }}
                    >
                      <span style={{ display: 'block', fontFamily: "'Playfair Display', Georgia, serif", fontSize: 19, lineHeight: 1.25, color: 'var(--text-heading)', marginBottom: 6 }}>
                        {page.title}
                      </span>
                      <span style={{ display: 'block', fontSize: 14, lineHeight: 1.55, color: 'var(--ink-soft)' }}>{page.summary}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </SitePage>
    </>
  );
}

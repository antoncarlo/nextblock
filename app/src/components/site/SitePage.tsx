import Link from 'next/link';
import type { ReactNode } from 'react';
import Header from '@/components/landing/Header';
import Footer from '@/components/landing/Footer';
import { SITE_URL } from '@/lib/site/topics';

/**
 * Frame of the public pages outside the home page: the site menu, a trail back to the home
 * page, the page body on a frosted sheet, the pages to read next, and the footer.
 *
 * Server-rendered, so the whole text is in the HTML a search engine or an assistant receives.
 * The body styles live here, next to the markup they dress, as the blog does.
 */

export interface Crumb {
  label: string;
  href: string;
}

export interface NextRead {
  href: string;
  title: string;
  summary: string;
  group?: string;
}

/** Structured data for search engines. `<` is escaped so the text can never close the tag. */
export function JsonLd({ data }: { data: object }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, '\\u003c') }} />;
}

export function breadcrumbData(crumbs: Crumb[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.label, item: `${SITE_URL}${c.href === '/' ? '' : c.href}` })),
  };
}

export function pageData({ href, title, description }: { href: string; title: string; description: string }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: title,
    description,
    url: `${SITE_URL}${href}`,
    inLanguage: 'en',
    isPartOf: { '@type': 'WebSite', name: 'NextBlock', url: SITE_URL },
  };
}

export function SitePage({
  crumbs,
  group,
  title,
  lead,
  html,
  children,
  next,
  nextHeading = 'Read next',
}: {
  crumbs: Crumb[];
  group?: string;
  title: string;
  lead?: string;
  /** Body markup from the published documentation. */
  html?: string;
  children?: ReactNode;
  next?: NextRead[];
  nextHeading?: string;
}) {
  return (
    <div className="app-backdrop" style={{ minHeight: '100vh' }}>
      <Header />
      <main>
        <div className="mx-auto px-4 pb-16 pt-32 sm:px-6 md:pt-44" style={{ maxWidth: 880 }}>
          <nav aria-label="Breadcrumb" style={{ fontSize: 13, marginBottom: 18 }}>
            <ol style={{ display: 'flex', flexWrap: 'wrap', gap: 8, listStyle: 'none', margin: 0, padding: 0, color: 'var(--text-label)' }}>
              {crumbs.map((c, i) => (
                <li key={c.href} style={{ display: 'flex', gap: 8 }}>
                  {i > 0 && <span aria-hidden="true">/</span>}
                  {i < crumbs.length - 1 ? (
                    <Link href={c.href} style={{ color: 'var(--accent-navy)' }}>
                      {c.label}
                    </Link>
                  ) : (
                    <span aria-current="page">{c.label}</span>
                  )}
                </li>
              ))}
            </ol>
          </nav>

          {group && (
            <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--accent-navy)', marginBottom: 10 }}>{group}</p>
          )}
          <h1 style={{ fontSize: 'clamp(32px, 5vw, 50px)', lineHeight: 1.1, marginBottom: 20, textWrap: 'balance' }}>{title}</h1>
          {lead && (
            <p style={{ fontSize: 19, lineHeight: 1.6, color: 'var(--ink-soft)', maxWidth: '64ch', marginBottom: 32 }}>{lead}</p>
          )}

          {/* A frosted sheet with no live blur: these pages are long. */}
          {html && <article className="glass-tile site-prose px-5 py-7 sm:px-10 sm:py-10" dangerouslySetInnerHTML={{ __html: html }} />}
          {children}

          {next && next.length > 0 && (
            <section aria-labelledby="read-next" style={{ marginTop: 56 }}>
              <h2 id="read-next" style={{ fontSize: 26, marginBottom: 18 }}>
                {nextHeading}
              </h2>
              <ul className="grid gap-4 sm:grid-cols-2" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {next.map((n) => (
                  <li key={n.href}>
                    <Link href={n.href} className="glass glass-hover" style={{ display: 'block', height: '100%', padding: '20px 22px', textDecoration: 'none' }}>
                      {n.group && (
                        <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--accent-navy)', marginBottom: 6 }}>{n.group}</span>
                      )}
                      <span style={{ display: 'block', fontFamily: "'Playfair Display', Georgia, serif", fontSize: 20, lineHeight: 1.25, color: 'var(--text-heading)', marginBottom: 8 }}>
                        {n.title}
                      </span>
                      <span style={{ display: 'block', fontSize: 14, lineHeight: 1.55, color: 'var(--ink-soft)' }}>{n.summary}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </main>
      <Footer />

      <style>{`
        .site-prose { font-size: 17px; line-height: 1.72; color: var(--ink-soft); }
        .site-prose > :first-child { margin-top: 0; }
        .site-prose p { margin: 0 0 16px; max-width: 68ch; }
        .site-prose .lead { font-family: 'Playfair Display', Georgia, serif; font-style: italic; font-size: 19px; line-height: 1.55; color: var(--ink); padding-bottom: 22px; margin-bottom: 24px; border-bottom: 1px solid var(--glass-line); }
        .site-prose h3 { font-family: 'Playfair Display', Georgia, serif; font-size: 25px; line-height: 1.25; margin: 40px 0 12px; scroll-margin-top: 120px; }
        .site-prose h4 { font-family: 'Inter', system-ui, sans-serif; font-size: 17px; font-weight: 600; color: var(--ink); margin: 26px 0 6px; scroll-margin-top: 120px; }
        .site-prose ul, .site-prose ol { margin: 0 0 18px; padding-left: 22px; max-width: 68ch; }
        .site-prose ul { list-style: disc; }
        .site-prose ol { list-style: decimal; }
        .site-prose li { margin: 0 0 6px; }
        .site-prose strong { color: var(--ink); font-weight: 600; }
        .site-prose a { color: var(--accent-navy); text-decoration: underline; text-underline-offset: 3px; }
        .site-prose code { font-size: .88em; background: rgba(27,58,107,.07); border-radius: 6px; padding: 1px 6px; overflow-wrap: anywhere; }
        .site-prose .formula { overflow-x: auto; margin: 0 0 18px; }
        .site-prose .formula code { display: inline-block; white-space: nowrap; padding: 12px 16px; border-radius: 14px; background: var(--tint); color: #fff; }
        .site-prose .tbl { overflow-x: auto; margin: 6px 0 24px; border: 1px solid var(--glass-line); border-radius: 16px; background: rgba(255,255,255,.5); }
        .site-prose table { border-collapse: collapse; width: 100%; font-size: 15px; line-height: 1.45; font-variant-numeric: tabular-nums; }
        .site-prose th { text-align: left; padding: 11px 14px; font-weight: 600; color: var(--ink); border-bottom: 1px solid rgba(27,58,107,.18); white-space: nowrap; }
        .site-prose td { padding: 10px 14px; vertical-align: top; border-top: 1px solid var(--glass-line); min-width: 120px; }
        .site-prose tbody tr:first-child td { border-top: 0; }
        .site-prose .hint { position: relative; margin: 22px 0; padding: 14px 18px 2px 22px; border-radius: 16px; background: rgba(255,255,255,.62); border: 1px solid rgba(255,255,255,.86); box-shadow: var(--glass-edge), inset 3px 0 0 var(--tint); font-size: 15.5px; }
        .site-prose .hint-warning { box-shadow: var(--glass-edge), inset 3px 0 0 #D97706; }
        .site-prose .stepper { counter-reset: step; margin: 14px 0 26px; }
        .site-prose .step { counter-increment: step; position: relative; padding: 0 0 10px 50px; }
        .site-prose .step::before { content: counter(step); position: absolute; left: 0; top: 1px; width: 32px; height: 32px; border-radius: 999px; display: grid; place-items: center; background: var(--tint); color: #fff; font-size: 13px; font-weight: 600; }
        .site-prose .step h4 { margin: 4px 0 4px; }
        .site-prose .tabs { margin: 14px 0 26px; display: grid; gap: 12px; }
        .site-prose .tab { padding: 14px 18px 2px; border-radius: 16px; background: rgba(255,255,255,.5); border: 1px solid rgba(255,255,255,.82); }
        .site-prose .tab h4 { margin-top: 0; }
        .site-prose .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; margin: 8px 0 10px; }
        .site-prose .card { display: flex; flex-direction: column; gap: 6px; padding: 18px; border-radius: 16px; background: rgba(255,255,255,.56); border: 1px solid rgba(255,255,255,.86); box-shadow: var(--glass-edge); text-decoration: none; }
        .site-prose .card-t { font-family: 'Playfair Display', Georgia, serif; font-size: 19px; color: var(--ink); line-height: 1.25; }
        .site-prose .card-d { font-size: 14.5px; line-height: 1.5; color: var(--ink-soft); }
        .site-prose .card-go { font-size: 13px; font-weight: 600; color: var(--accent-navy); margin-top: auto; padding-top: 4px; }
        .site-faq details { border-top: 1px solid var(--glass-line); }
        .site-faq details:first-of-type { border-top: 0; }
        .site-faq summary { cursor: pointer; padding: 16px 0; font-family: 'Inter', system-ui, sans-serif; font-size: 17px; font-weight: 600; color: var(--ink); }
        .site-faq summary:focus-visible { outline: 2px solid var(--tint); outline-offset: 4px; border-radius: 6px; }
        .site-faq details > div { padding-bottom: 12px; }
        @media (max-width: 600px) {
          .site-prose { font-size: 16px; }
          .site-prose h3 { font-size: 22px; }
        }
      `}</style>
    </div>
  );
}

import type { ReactNode } from 'react';
import Link from 'next/link';
import { SiteShell } from '@/components/site/SiteShell';
import { SITE_URL } from '@/lib/site/pages';
import { PRIVACY_CONTACT_EMAIL } from '@/lib/legal/controller';

/**
 * The two legal pages (/privacy, /terms) in the frame of the public site: the same opening,
 * list of sections and reading column as a Learn page.
 * The privacy text lives in lib/legal/privacy-notice.ts; the terms text is in
 * app/terms/page.tsx and must be kept in sync with docs/TERMS.md.
 * Author: Anton Carlo Santoro
 */

export interface LegalSection {
  heading?: string;
  /** Paragraphs; a leading "• " renders as a list item. */
  body: string[];
  /** Anchor id, so a section can be linked to directly (e.g. /terms#risk). */
  id?: string;
  /** Outside documents the section refers to, listed under its paragraphs. */
  links?: { label: string; href: string }[];
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export function LegalPage({
  path,
  title,
  description,
  updated,
  intro,
  sections,
}: {
  /** Address of the page, e.g. "/privacy". */
  path: string;
  title: string;
  /** One or two sentences under the title; the same text search engines show. */
  description: string;
  updated: string;
  intro: string[];
  sections: LegalSection[];
}) {
  const withIds = sections.map((s, i) => ({ ...s, anchor: s.id ?? (s.heading ? slug(s.heading) : `section-${i + 1}`) }));
  const schema = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': `${SITE_URL}${path}#webpage`,
        url: `${SITE_URL}${path}`,
        name: title,
        description,
        inLanguage: 'en',
        dateModified: updated,
        isPartOf: { '@id': `${SITE_URL}/#website` },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: title, item: `${SITE_URL}${path}` },
        ],
      },
    ],
  };
  return (
    <>
      <script
        type="application/ld+json"
        // Built from the constants above: no visitor input reaches this.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, '\\' + 'u003c') }}
      />
      <SiteShell current={null} path={path}>
        <div className="intro">
          <div className="wrap">
            <nav className="crumb" aria-label="Breadcrumb">
              <Link href="/">Home</Link> / <span aria-current="page">{title}</span>
            </nav>
            <h1>{title}</h1>
            <p className="ans">{description}</p>
          </div>
        </div>
        <div className="wrap doc">
          <aside className="toc">
            <b>On this page</b>
            <ul>
              {withIds
                .filter((s) => s.heading)
                .map((s) => (
                  <li key={s.anchor}>
                    <a href={`#${s.anchor}`}>{s.heading}</a>
                  </li>
                ))}
            </ul>
          </aside>
          <article className="rich">
            <p className="legal-date">
              Last updated: <time dateTime={updated}>{updated}</time>. Base Sepolia test network.
            </p>
            {intro.map((p, i) => (
              <p key={i}>{p}</p>
            ))}
            {withIds.map((s) => (
              <section key={s.anchor} id={s.anchor} className="legal-section">
                {s.heading && <h2>{s.heading}</h2>}
                {renderBody(s.body)}
                {s.links && (
                  <ul>
                    {s.links.map((link) => (
                      <li key={link.href}>
                        <a href={link.href} target="_blank" rel="noopener noreferrer">
                          {link.label}
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
            <p className="legal-date">
              This document is kept under version control; the version shown here is the one in force. Questions:{' '}
              <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`}>{PRIVACY_CONTACT_EMAIL}</a>.
            </p>
          </article>
        </div>
      </SiteShell>
    </>
  );
}

function renderBody(body: string[]) {
  const out: ReactNode[] = [];
  let list: string[] = [];
  const flush = (key: number) => {
    if (list.length > 0) {
      out.push(
        <ul key={`ul-${key}`}>
          {list.map((li, j) => (
            <li key={j}>{li}</li>
          ))}
        </ul>,
      );
      list = [];
    }
  };
  body.forEach((p, i) => {
    if (p.startsWith('• ')) {
      list.push(p.slice(2));
    } else {
      flush(i);
      out.push(<p key={i}>{p}</p>);
    }
  });
  flush(body.length);
  return out;
}

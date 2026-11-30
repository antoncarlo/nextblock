import Link from 'next/link';
import { PRIVACY_CONTACT_EMAIL } from '@/lib/legal/controller';

/**
 * Shared shell for the public legal pages (/privacy, /terms). Institutional
 * styling consistent with the landing (Playfair headings, navy accents).
 * Content is passed as structured sections so the pages stay maintainable.
 * The privacy text lives in lib/legal/privacy-notice.ts; the terms text is in
 * app/terms/page.tsx and must be kept in sync with docs/TERMS.md.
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

export function LegalPage({
  title,
  updated,
  intro,
  sections,
}: {
  title: string;
  updated: string;
  intro: string[];
  sections: LegalSection[];
}) {
  return (
    <div className="app-backdrop" style={{ minHeight: '100vh' }}>
      <div className="mx-auto max-w-3xl px-4 py-8 sm:px-8 sm:py-14">
        {/* A frosted sheet with no live blur: these pages are very long. */}
        <div className="glass-tile px-5 py-8 sm:px-10 sm:py-10">
        <Link href="/" style={{ fontFamily: "'Inter', sans-serif", fontSize: 13, color: '#1B3A6B', textDecoration: 'none' }}>
          ← NextBlock
        </Link>
        <h1
          style={{
            fontFamily: "'Playfair Display', Georgia, serif",
            fontSize: 'clamp(28px, 4vw, 40px)',
            fontWeight: 500,
            color: '#0F1218',
            margin: '18px 0 6px',
          }}
        >
          {title}
        </h1>
        <p style={{ fontFamily: "'Inter', sans-serif", fontSize: 13, color: '#6B7280', marginBottom: 28 }}>
          Last updated: {updated} · Base Sepolia testnet
        </p>

        {intro.map((p, i) => (
          <p key={i} style={paragraphStyle}>
            {p}
          </p>
        ))}

        {sections.map((s, i) => (
          <section key={i} id={s.id}>
            {s.heading && (
              <h2
                style={{
                  fontFamily: "'Playfair Display', Georgia, serif",
                  fontSize: 22,
                  fontWeight: 500,
                  color: '#1B3A6B',
                  margin: '32px 0 10px',
                }}
              >
                {s.heading}
              </h2>
            )}
            {renderBody(s.body)}
            {s.links && (
              <ul style={{ ...paragraphStyle, paddingLeft: 22, listStyle: 'disc' }}>
                {s.links.map((link) => (
                  <li key={link.href} style={{ marginBottom: 6 }}>
                    <a href={link.href} target="_blank" rel="noreferrer" style={{ color: '#1B3A6B' }}>
                      {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}

        <p style={{ ...paragraphStyle, marginTop: 40, fontSize: 13, color: '#6B7280' }}>
          This document is maintained under version control; the version shown here is the one in
          force. Questions:{' '}
          <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`} style={{ color: '#1B3A6B' }}>
            {PRIVACY_CONTACT_EMAIL}
          </a>
          .
        </p>
        </div>
      </div>
    </div>
  );
}

const paragraphStyle: React.CSSProperties = {
  fontFamily: "'Inter', sans-serif",
  fontSize: 15,
  lineHeight: 1.75,
  color: '#374151',
  margin: '0 0 14px',
};

function renderBody(body: string[]) {
  const out: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = (key: number) => {
    if (list.length > 0) {
      out.push(
        <ul key={`ul-${key}`} style={{ ...paragraphStyle, paddingLeft: 22, listStyle: 'disc' }}>
          {list.map((li, j) => (
            <li key={j} style={{ marginBottom: 6 }}>
              {li}
            </li>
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
      out.push(
        <p key={i} style={paragraphStyle}>
          {p}
        </p>,
      );
    }
  });
  flush(body.length);
  return out;
}

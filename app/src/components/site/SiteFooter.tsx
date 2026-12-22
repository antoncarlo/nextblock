import Link from 'next/link';
import type { ReactNode } from 'react';
import '@/app/site-footer.css';
import { CONTACT_EMAIL, FOUNDER_CONTACT } from '@/lib/contact';
import { SITE_FOOTER, SITE_SOCIAL } from '@/lib/site/nav';

/**
 * The footer of every page, on the public site and in the application: the wordmark, what
 * NextBlock is in one line, where to follow it, four columns of pages, who to write to, and
 * the notice that nothing here is an offer.
 * Author: Anton Carlo Santoro
 */
// Evaluated once per deployment: the pages are static.
const COPYRIGHT_YEAR = new Date().getFullYear();

const MARKS: Record<string, ReactNode> = {
  LinkedIn: (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.85 0-2.13 1.45-2.13 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28ZM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13ZM7.12 20.45H3.56V9h3.56v11.45Z" />
    </svg>
  ),
  X: (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.65l-5.21-6.82-5.97 6.82H1.68l7.73-8.84L1.25 2.25h6.83l4.71 6.23 5.45-6.23Zm-1.16 17.52h1.83L7.08 4.13H5.12l11.96 15.64Z" />
    </svg>
  ),
  Email: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="4.5" width="19" height="15" rx="2" />
      <path d="m3 7 9 6 9-6" />
    </svg>
  ),
};

export function SiteFooter({ credit }: { /** A line the page owes, such as the credit for its icons. */ credit?: ReactNode }) {
  return (
    <footer className="nbf">
      <div className="nbf__wrap">
        <div className="nbf__top">
          <div className="nbf__lead">
            <Link className="nbf__brand" href="/" aria-label="NextBlock, home">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/nb/wordmark.svg" alt="NextBlock" width={155} height={22} loading="lazy" />
              <span className="nbf__by">Powered by Wavenure</span>
            </Link>
            <p className="nbf__say">Institutional capital for reinsurance, onchain. Permissioned vaults on Base, funded in USDC.</p>
            <ul className="nbf__soc">
              {SITE_SOCIAL.map((item) => (
                <li key={item.label}>
                  <a href={item.href} target="_blank" rel="noopener noreferrer" aria-label={`NextBlock on ${item.label}`}>
                    {MARKS[item.label]}
                  </a>
                </li>
              ))}
              <li>
                <a href={`mailto:${CONTACT_EMAIL}`} aria-label="Write to NextBlock by email">
                  {MARKS.Email}
                </a>
              </li>
            </ul>
          </div>
          {SITE_FOOTER.map((column) => (
            <nav className="nbf__col" key={column.heading} aria-label={column.heading}>
              <h2 className="nbf__h">{column.heading}</h2>
              <ul>
                {column.links.map((link) => (
                  <li key={link.href}>
                    <Link href={link.href}>{link.label}</Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        <div className="nbf__reach">
          <div>
            <span>General enquiries</span>
            <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
          </div>
          <div>
            <span>{FOUNDER_CONTACT.name}</span>
            <a href={`mailto:${FOUNDER_CONTACT.email}`}>{FOUNDER_CONTACT.email}</a>
          </div>
        </div>
        <p className="nbf__note">
          Information only. Not an offer or solicitation. NextBlock runs on a test network with test money and accepts no real funds today. Vault shares are for institutions and other qualified
          investors that pass verification, and investors bear the loss when claims exceed premium.
        </p>
        <div className="nbf__end">
          <span>© {COPYRIGHT_YEAR} NextBlock</span>
          {credit ? <span>{credit}</span> : null}
        </div>
      </div>
      {/* The scene that closes the page: the same engraving as the ship of the home, light lines on navy. */}
      <picture className="nbf__scene">
        <source type="image/avif" srcSet="/site/img/footer-828.avif 828w, /site/img/footer-1440.avif 1440w" sizes="(max-width: 700px) 190vw, 100vw" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/site/img/footer-1440.webp"
          srcSet="/site/img/footer-828.webp 828w, /site/img/footer-1440.webp 1440w"
          sizes="(max-width: 700px) 190vw, 100vw"
          alt=""
          width={1440}
          height={722}
          loading="lazy"
          decoding="async"
        />
      </picture>
    </footer>
  );
}

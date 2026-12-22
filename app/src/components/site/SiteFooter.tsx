import Link from 'next/link';
import { SITE_FOOTER } from '@/lib/site/nav';

/**
 * Footer of the public site: the wordmark and four columns. No company name and no address.
 * Author: Anton Carlo Santoro
 */
// Evaluated once per deployment: the pages are static.
const COPYRIGHT_YEAR = new Date().getFullYear();

export function SiteFooter() {
  return (
    <footer className="ft">
      <div className="wrap">
        <div className="cols">
          <div>
            <Link className="brand" href="/" aria-label="NextBlock, home">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/nb/wordmark.svg" alt="NextBlock" width={141} height={20} loading="lazy" />
              <small>Powered by Wavenure</small>
            </Link>
          </div>
          {SITE_FOOTER.map((column) => (
            <div key={column.heading}>
              <h3>{column.heading}</h3>
              <ul>
                {column.links.map((link) => (
                  <li key={link.href}>
                    {link.href.startsWith('http') ? (
                      <a href={link.href} target="_blank" rel="noopener noreferrer">
                        {link.label}
                      </a>
                    ) : (
                      <Link href={link.href}>{link.label}</Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="leg">
          <span>© {COPYRIGHT_YEAR} NextBlock</span>
          <span>Information only. Not an offer or solicitation.</span>
        </div>
      </div>
    </footer>
  );
}

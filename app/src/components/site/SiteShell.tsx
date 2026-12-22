import type { ReactNode } from 'react';
import '@/app/site.css';
import { siteFontVariables } from '@/lib/site/fonts';
import type { SiteSection } from '@/lib/site/pages';
import { SiteBehaviours } from './SiteBehaviours';
import { SiteFooter } from './SiteFooter';
import { SiteHeader } from './SiteHeader';

/**
 * Frame of every page of the public site: skip link, header, the page, footer.
 * A page written as HTML is passed as `html`; a page built from components as children.
 * Author: Anton Carlo Santoro
 */
export function SiteShell({
  current,
  path,
  html,
  children,
}: {
  current: SiteSection | null;
  path: string;
  html?: string;
  children?: ReactNode;
}) {
  return (
    <div id="site-root" className={`nbs ${siteFontVariables}`}>
      <a className="skip" href="#main">
        Skip to content
      </a>
      {/* A new page starts with the menu closed. */}
      <SiteHeader key={path} current={current} path={path} />
      {html !== undefined ? (
        // The pages are written in-house and stored in content/site: no visitor input reaches this.
        <main id="main" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <main id="main">{children}</main>
      )}
      <SiteFooter />
      <SiteBehaviours path={path} />
    </div>
  );
}

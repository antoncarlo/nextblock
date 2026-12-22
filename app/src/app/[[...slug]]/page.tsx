import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ContactPage } from '@/components/site/ContactPage';
import { DocsHashRedirect } from '@/components/site/DocsHashRedirect';
import { SiteShell } from '@/components/site/SiteShell';
import { SITE_PAGES, findSitePage, readSitePageHtml, readSitePageSchema, sitePageMetadata } from '@/lib/site/pages';

/**
 * Every written page of the public site: the home page, the pages of the menu, Learn and Research.
 * All of them are known at build time and served as static HTML; any other address is not found.
 * The contact page is one of them: its address starts with /app, and it is still a page of the site.
 * Author: Anton Carlo Santoro
 */
export const dynamicParams = false;

const CONTACT_PATH = '/app/contact';

const pathOf = (slug?: string[]) => (slug && slug.length > 0 ? `/${slug.join('/')}` : '/');

export function generateStaticParams() {
  return SITE_PAGES.map((page) => ({
    slug: page.path === '/' ? [] : page.path.slice(1).split('/'),
  }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug?: string[] }> }): Promise<Metadata> {
  const page = findSitePage(pathOf((await params).slug));
  return page ? sitePageMetadata(page) : {};
}

// Runs before the first paint: hides the finished ship only when the opening is about to play,
// that is on the first visit of a session and without reduced motion.
const BEFORE_PAINT =
  'try{var n=navigator,c=n.connection,s=!!(c&&(c.saveData||/2g|3g/.test(c.effectiveType||"")))||(n.deviceMemory>0&&n.deviceMemory<=2);if(!s&&!matchMedia("(prefers-reduced-motion: reduce)").matches&&sessionStorage.getItem("nb-engraving")!=="1")document.documentElement.classList.add("nb-cut")}catch(e){}';

export default async function SitePage({ params }: { params: Promise<{ slug?: string[] }> }) {
  const page = findSitePage(pathOf((await params).slug));
  if (!page) notFound();

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: readSitePageSchema(page).replace(/</g, '\\u003c') }}
      />
      {page.path === '/' && <script dangerouslySetInnerHTML={{ __html: BEFORE_PAINT }} />}      {page.path === CONTACT_PATH ? (
        <ContactPage page={page} />
      ) : (
        <SiteShell current={page.nav} path={page.path} html={readSitePageHtml(page)} />
      )}
      {page.path === '/learn' && <DocsHashRedirect paths={SITE_PAGES.map((entry) => entry.path)} />}
    </>
  );
}

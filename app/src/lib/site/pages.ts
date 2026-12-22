import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Metadata } from 'next';
import index from '../../../content/site/index.json';

/**
 * The pages of the public site. The words live in content/site: one HTML body and one
 * structured-data file per page, plus an index with the title, description and H1 of each.
 * Pages are read at build time and served as static HTML, so the text is there without scripts.
 * Author: Anton Carlo Santoro
 */
export const SITE_URL = 'https://www.nextblock.finance';

export type SiteSection = 'solutions' | 'protocol' | 'resources' | 'company';

export interface SitePageEntry {
  /** Address on the site, "/" for the home page. */
  path: string;
  title: string;
  description: string;
  canonical: string;
  h1: string;
  /** The menu entry that is marked as current on this page. */
  nav: SiteSection | null;
  /** Name of the picture that opens the page, also used for link previews. */
  image: string | null;
  /** Publication date of a research note. */
  date: string | null;
  slug: string;
}

export const SITE_PAGES = index as SitePageEntry[];

const CONTENT_DIR = join(process.cwd(), 'content', 'site', 'pages');

export function findSitePage(path: string): SitePageEntry | undefined {
  return SITE_PAGES.find((p) => p.path === path);
}

/** The body of a page, as written. */
export function readSitePageHtml(page: SitePageEntry): string {
  return readFileSync(join(CONTENT_DIR, `${page.slug}.html`), 'utf8');
}

/** The structured data of a page, inserted as it is. */
export function readSitePageSchema(page: SitePageEntry): string {
  return readFileSync(join(CONTENT_DIR, `${page.slug}.schema.json`), 'utf8');
}

/** Title, description, canonical address and link preview of a page. The title is used as written, with no suffix. */
export function sitePageMetadata(page: SitePageEntry): Metadata {
  const image = `/site/og/${page.image ?? 'hero-ship'}.jpg`;
  const article = page.path.startsWith('/blog/');
  return {
    title: { absolute: page.title },
    description: page.description,
    alternates: { canonical: page.canonical },
    openGraph: {
      title: page.title,
      description: page.description,
      url: page.canonical,
      siteName: 'NextBlock',
      locale: 'en',
      type: article ? 'article' : 'website',
      ...(article && page.date ? { publishedTime: page.date } : {}),
      images: [{ url: image, width: 1200, height: 630 }],
    },
    twitter: { card: 'summary_large_image', title: page.title, description: page.description, images: [image] },
  };
}

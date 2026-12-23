import type { MetadataRoute } from 'next';
import { SITE_PAGES, SITE_URL } from '@/lib/site/pages';

/**
 * The 68 public pages and the two legal texts. Role-gated and wallet-bound routes stay out.
 * Author: Anton Carlo Santoro
 */
const APP_PAGES = ['/app', '/app/lend', '/app/apply', '/app/transparency'];
const LEGAL_PAGES = ['/privacy', '/terms'];

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    ...SITE_PAGES.map((page) => ({
      url: page.canonical,
      ...(page.date ? { lastModified: new Date(page.date) } : {}),
    })),
    ...[...APP_PAGES, ...LEGAL_PAGES].map((path) => ({ url: `${SITE_URL}${path}` })),
  ];
}

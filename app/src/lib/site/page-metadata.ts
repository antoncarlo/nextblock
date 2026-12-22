import type { Metadata } from 'next';

/**
 * Title, description, address and preview image of a page that is not one of the pages in
 * content/site: the legal pages and the public pages of the application.
 * Author: Anton Carlo Santoro
 */
export function pageMetadata(path: string, title: string, description: string, image = 'anchor'): Metadata {
  const picture = { url: `/site/og/${image}.jpg`, width: 1200, height: 630 };
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: path },
    openGraph: { type: 'website', siteName: 'NextBlock', title, description, url: path, images: [picture] },
    twitter: { card: 'summary_large_image', title, description, images: [picture.url] },
  };
}

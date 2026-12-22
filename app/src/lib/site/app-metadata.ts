import type { Metadata } from 'next';

/**
 * Title and description of a page of the application. Pages that only make sense once a wallet
 * is connected are kept out of search results: without one they show a request to sign in.
 * Author: Anton Carlo Santoro
 */
export function appMetadata(title: string, description: string, opts: { path?: string; index?: boolean } = {}): Metadata {
  const index = opts.index ?? false;
  return {
    title: { absolute: title },
    description,
    ...(opts.path ? { alternates: { canonical: opts.path } } : {}),
    robots: index ? { index: true, follow: true } : { index: false, follow: true },
    openGraph: { title, description, images: ['/site/og/anchor.jpg'] },
  };
}

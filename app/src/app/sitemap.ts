import type { MetadataRoute } from 'next';
import { getAllPosts } from '@/lib/blog/content';
import { FAQ_HREF, LEARN_HREF, TOPICS, addressOf, getLearnPages } from '@/lib/site/topics';

const BASE = 'https://www.nextblock.finance';

/** Core public surfaces only — role-gated and wallet-bound routes stay out. */
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${BASE}/`, changeFrequency: 'weekly', priority: 1 },
    // The pages of the menu and the footer, then every documentation page at its own address.
    ...TOPICS.map((t) => ({ url: `${BASE}${t.href}`, changeFrequency: 'monthly' as const, priority: 0.9 })),
    { url: `${BASE}${FAQ_HREF}`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE}${LEARN_HREF}`, changeFrequency: 'monthly', priority: 0.7 },
    ...getLearnPages().map((p) => ({ url: `${BASE}${addressOf(p.path)}`, changeFrequency: 'monthly' as const, priority: 0.6 })),
    { url: `${BASE}/docs`, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE}/app`, changeFrequency: 'weekly', priority: 0.9 },
    { url: `${BASE}/app/apply`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE}/app/start`, changeFrequency: 'monthly', priority: 0.7 },
    { url: `${BASE}/app/contact`, changeFrequency: 'yearly', priority: 0.5 },
    { url: `${BASE}/app/transparency`, changeFrequency: 'daily', priority: 0.6 },
    { url: `${BASE}/blog`, changeFrequency: 'weekly', priority: 0.7 },
    // Each post is listed so the corpus is discoverable without a crawl of the index.
    ...getAllPosts().map((p) => ({
      url: `${BASE}/blog/${p.slug}`,
      lastModified: p.date ? new Date(p.date) : undefined,
      changeFrequency: 'monthly' as const,
      priority: 0.5,
    })),
    { url: `${BASE}/privacy`, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${BASE}/terms`, changeFrequency: 'yearly', priority: 0.3 },
  ];
}

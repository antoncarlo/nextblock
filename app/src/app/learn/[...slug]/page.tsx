import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { JsonLd, SitePage, breadcrumbData, pageData } from '@/components/site/SitePage';
import { getDocGroups, withSiteLinks } from '@/lib/site/docs-content';
import { siteMetadata, toNextRead } from '@/lib/site/topic-page';
import { addressOf, getLearnPages, LEARN_HREF } from '@/lib/site/topics';

/** Every documentation page is known at build time: each one is prerendered, nothing else exists. */
export const dynamicParams = false;

export function generateStaticParams() {
  return getLearnPages().map((p) => ({ slug: p.path.split('/') }));
}

const find = (slug: string[]) => getLearnPages().find((p) => p.path === slug.join('/'));

export async function generateMetadata({ params }: { params: Promise<{ slug: string[] }> }): Promise<Metadata> {
  const page = find((await params).slug);
  if (!page) return { title: 'Not found | NextBlock' };
  return siteMetadata({ href: addressOf(page.path), title: page.title, description: page.summary });
}

export default async function LearnPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const page = find((await params).slug);
  if (!page) notFound();

  const href = addressOf(page.path);
  const crumbs = [
    { label: 'Home', href: '/' },
    { label: 'Learn', href: LEARN_HREF },
    { label: page.title, href },
  ];
  // the other pages of the same group, in the documentation's order
  const siblings = (getDocGroups().find((g) => g.group === page.group)?.pages ?? []).filter((p) => p.path !== page.path);

  return (
    <>
      <JsonLd data={pageData({ href, title: page.title, description: page.summary })} />
      <JsonLd data={breadcrumbData(crumbs)} />
      <SitePage
        crumbs={crumbs}
        group={page.group}
        title={page.title}
        html={withSiteLinks(page.html, addressOf)}
        next={siblings.map(toNextRead)}
        nextHeading={`More in ${page.group}`}
      />
    </>
  );
}

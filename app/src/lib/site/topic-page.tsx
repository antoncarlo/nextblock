import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { JsonLd, SitePage, breadcrumbData, pageData, type NextRead } from '@/components/site/SitePage';
import { getDocPage, withSiteLinks, type DocPage } from './docs-content';
import { addressOf, getTopic, relatedPages } from './topics';

/** What the six topic pages share: each route file names its topic and calls these. */

export const toNextRead = (page: DocPage): NextRead => ({
  href: addressOf(page.path),
  title: page.title,
  summary: page.summary,
  group: page.group,
});

export function siteMetadata({ href, title, description }: { href: string; title: string; description: string }): Metadata {
  return {
    title: `${title} | NextBlock`,
    description,
    alternates: { canonical: href },
    openGraph: { title, description, url: href, type: 'article', siteName: 'NextBlock' },
    twitter: { card: 'summary', title, description },
  };
}

export function topicMetadata(href: string): Metadata {
  return siteMetadata(getTopic(href));
}

export function TopicPage({ href }: { href: string }) {
  const topic = getTopic(href);
  const page = getDocPage(topic.primary);
  if (!page) notFound();
  const crumbs = [
    { label: 'Home', href: '/' },
    { label: topic.label, href: topic.href },
  ];
  return (
    <>
      <JsonLd data={pageData(topic)} />
      <JsonLd data={breadcrumbData(crumbs)} />
      <SitePage
        crumbs={crumbs}
        title={topic.title}
        lead={topic.description}
        html={withSiteLinks(page.html, addressOf)}
        next={relatedPages(topic).map(toNextRead)}
      />
    </>
  );
}

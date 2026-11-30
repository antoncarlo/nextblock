import { JsonLd, SitePage, breadcrumbData } from '@/components/site/SitePage';
import { getFaq, withSiteLinks } from '@/lib/site/docs-content';
import { siteMetadata, toNextRead } from '@/lib/site/topic-page';
import { addressOf, FAQ_HREF, SITE_URL } from '@/lib/site/topics';
import { getDocPage, type DocPage } from '@/lib/site/docs-content';

const TITLE = 'Frequently asked questions';
const DESCRIPTION =
  'Plain answers about NextBlock: what the protocol is, what the nbUSDC vault share is, who can take part, how redemptions work and what is live today.';

export const metadata = siteMetadata({ href: FAQ_HREF, title: TITLE, description: DESCRIPTION });

export default function FaqPage() {
  const faq = getFaq();
  const crumbs = [
    { label: 'Home', href: '/' },
    { label: 'FAQ', href: FAQ_HREF },
  ];
  const next = ['introduction/status', 'legal/risks', 'technical/glossary', 'introduction/gettingstarted']
    .map(getDocPage)
    .filter((p): p is DocPage => p !== undefined)
    .map(toNextRead);

  return (
    <>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          url: `${SITE_URL}${FAQ_HREF}`,
          mainEntity: faq.map((entry) => ({
            '@type': 'Question',
            name: entry.question,
            acceptedAnswer: { '@type': 'Answer', text: entry.answer },
          })),
        }}
      />
      <JsonLd data={breadcrumbData(crumbs)} />
      <SitePage crumbs={crumbs} title={TITLE} lead={DESCRIPTION} next={next}>
        <div className="glass-tile site-prose site-faq px-5 py-3 sm:px-10 sm:py-5">
          {faq.map((entry) => (
            <details key={entry.question}>
              <summary>{entry.question}</summary>
              <div dangerouslySetInnerHTML={{ __html: withSiteLinks(entry.html, addressOf) }} />
            </details>
          ))}
        </div>
      </SitePage>
    </>
  );
}

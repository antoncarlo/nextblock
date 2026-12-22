import type { Metadata } from 'next';
import { JsonLd } from '@/components/site/JsonLd';
import { pageMetadata } from '@/lib/site/page-metadata';
import schema from '../../../../content/site/app/apply.schema.json';

export const metadata: Metadata = pageMetadata(
  '/app/apply',
  'Request Access as an Institution | NextBlock',
  "Apply for access to NextBlock as an investor, reinsurer or Syndicate. Tell us about your entity, upload its documents and follow the review from one page.",
  'letter',
);

/** The page itself runs in the browser; its title, description and structured data are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <JsonLd data={schema} />
      {children}
    </>
  );
}

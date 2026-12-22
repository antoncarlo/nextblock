import type { Metadata } from 'next';
import { JsonLd } from '@/components/site/JsonLd';
import { pageMetadata } from '@/lib/site/page-metadata';
import schema from '../../../../content/site/app/transparency.schema.json';

export const metadata: Metadata = pageMetadata(
  '/app/transparency',
  'Vault Transparency: Balances and Claims | NextBlock',
  "Balances, share value, capital set aside, claims and contract addresses for every NextBlock vault, read directly from the Base Sepolia test network.",
  'logbook',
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

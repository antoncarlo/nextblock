import type { Metadata } from 'next';
import { appMetadata } from '@/lib/site/app-metadata';

export const metadata: Metadata = appMetadata(
  "Open a Vault | NextBlock",
  "Open a NextBlock vault as its Syndicate: the vault takes deposits and puts them behind reinsurance portfolios.",
);

/** The page itself runs in the browser; its title and description are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

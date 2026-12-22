import type { Metadata } from 'next';
import { appMetadata } from '@/lib/site/app-metadata';

export const metadata: Metadata = appMetadata(
  "Strategy | NextBlock",
  "A NextBlock strategy: the vaults it holds, its terms and its value, read from the chain.",
);

/** The page itself runs in the browser; its title and description are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

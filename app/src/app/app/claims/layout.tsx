import type { Metadata } from 'next';
import { appMetadata } from '@/lib/site/app-metadata';

export const metadata: Metadata = appMetadata(
  "Claims Record | NextBlock",
  "Every claim on record in NextBlock vaults: the queue, how long each has waited and the steps of its decision, read from the chain.",
);

/** The page itself runs in the browser; its title and description are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

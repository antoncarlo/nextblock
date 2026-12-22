import type { Metadata } from 'next';
import { appMetadata } from '@/lib/site/app-metadata';

export const metadata: Metadata = appMetadata(
  "Reinsurer Workspace | NextBlock",
  "The workspace of a reinsurer on NextBlock: portfolios submitted, premium paid and claims filed.",
);

/** The page itself runs in the browser; its title and description are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

import type { Metadata } from 'next';
import { appMetadata } from '@/lib/site/app-metadata';

export const metadata: Metadata = appMetadata(
  "Syndicate Workspace | NextBlock",
  "The workspace of a Syndicate on NextBlock: portfolios to review, vaults run and claims to decide.",
);

/** The page itself runs in the browser; its title and description are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

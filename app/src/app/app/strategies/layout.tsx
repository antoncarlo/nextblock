import type { Metadata } from 'next';
import { appMetadata } from '@/lib/site/app-metadata';

export const metadata: Metadata = appMetadata(
  "Strategies: Several Vaults Under One Mandate | NextBlock",
  "A strategy holds several NextBlock vaults under terms its Syndicate fixed when it was created: concentration, free cash, fees and size.",
);

/** The page itself runs in the browser; its title and description are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

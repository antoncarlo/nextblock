import type { Metadata } from 'next';
import { appMetadata } from '@/lib/site/app-metadata';

export const metadata: Metadata = appMetadata(
  "Multiply a Vault Position | NextBlock",
  "Increase the exposure of a NextBlock vault position by borrowing against its shares. Open only to verified wallets.",
);

/** The page itself runs in the browser; its title and description are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

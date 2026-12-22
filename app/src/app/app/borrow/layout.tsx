import type { Metadata } from 'next';
import { appMetadata } from '@/lib/site/app-metadata';

export const metadata: Metadata = appMetadata(
  "Borrow Against Vault Shares | NextBlock",
  "Post the shares of a NextBlock vault as collateral and borrow USDC against them, in a market open only to verified wallets.",
);

/** The page itself runs in the browser; its title and description are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

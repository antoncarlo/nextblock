import type { Metadata } from 'next';
import { appMetadata } from '@/lib/site/app-metadata';

export const metadata: Metadata = appMetadata(
  "Portfolio: Your Vault Positions | NextBlock",
  "Your positions in NextBlock vaults: shares held, their value, deposits, withdrawals and loans, read from the chain for the connected wallet.",
);

/** The page itself runs in the browser; its title and description are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

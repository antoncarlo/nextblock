import type { Metadata } from 'next';
import { appMetadata } from '@/lib/site/app-metadata';

export const metadata: Metadata = appMetadata(
  'Lend and Borrow USDC, NextBlock',
  'Supply USDC and earn interest, or borrow USDC against the vault shares you hold, in lending markets open only to verified wallets.',
  { path: '/app/lend', index: true },
);

/** The page itself runs in the browser; its title and description are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

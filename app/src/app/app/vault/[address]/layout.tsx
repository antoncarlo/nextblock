import type { Metadata } from 'next';
import { unstable_cache } from 'next/cache';
import { readVaultName } from '@/lib/market/server-names';
import { appMetadata } from '@/lib/site/app-metadata';

// A vault does not change its name: one read of the chain serves an hour of visits.
const vaultName = unstable_cache((address: string) => readVaultName(address), ['vault-name'], { revalidate: 3600 });

export async function generateMetadata({ params }: { params: Promise<{ address: string }> }): Promise<Metadata> {
  const { address } = await params;
  const name = await vaultName(address.toLowerCase());
  const path = `/app/vault/${address}`;
  if (!name) {
    return appMetadata('Reinsurance Vault | NextBlock', 'A NextBlock reinsurance vault on Base Sepolia: portfolios, share value, cash and claims, read from the chain.', { path });
  }
  return appMetadata(
    `${name}: Reinsurance Vault | NextBlock`,
    `${name} is a reinsurance vault on NextBlock, on the Base Sepolia test network: its portfolios, share value, free cash and claims, read from the chain.`,
    { path, index: true },
  );
}

/** The page itself runs in the browser; its title and description are set here. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

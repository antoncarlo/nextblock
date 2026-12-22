import type { ReactNode } from 'react';
import { GlassLight } from './GlassLight';
import { Providers } from './Providers';

/**
 * What the application needs and the public site does not: the wallet, its queries and the
 * reflection on the glass cards. Mounted by the layouts of /app, /auth and /admin.
 * Author: Anton Carlo Santoro
 */
export function WalletFrame({ children }: { children: ReactNode }) {
  return (
    <>
      <Providers>{children}</Providers>
      <GlassLight />
    </>
  );
}

'use client';

import { ReactNode } from 'react';
import { WagmiProvider } from 'wagmi';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RainbowKitProvider, lightTheme } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import { wagmiConfig } from '@/config/wagmi';
import { WalletAvatar } from '@/components/shared/WalletAvatar';
import { EmailSessionProvider } from '@/hooks/useEmailSession';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 5_000,
    },
  },
});

// The wallet button and its window, with the site's shapes: a capsule, large radii and a
// frosted background behind the window.
const walletBase = lightTheme({
  accentColor: '#1B3A6B',
  accentColorForeground: 'white',
  borderRadius: 'large',
  fontStack: 'system',
  overlayBlur: 'small',
});
const walletTheme = {
  ...walletBase,
  radii: { ...walletBase.radii, connectButton: '999px' },
  shadows: { ...walletBase.shadows, connectButton: '0 12px 24px -14px rgba(27, 58, 107, 0.6)' },
};

export function Providers({ children }: { children: ReactNode }) {
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider
          avatar={WalletAvatar}
          theme={walletTheme}
        >
          <EmailSessionProvider>{children}</EmailSessionProvider>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

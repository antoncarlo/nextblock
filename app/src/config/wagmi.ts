"use client";

import { getDefaultConfig } from "@rainbow-me/rainbowkit";
import {
  baseAccount,
  metaMaskWallet,
  phantomWallet,
  rainbowWallet,
  safeWallet,
  trustWallet,
  walletConnectWallet,
} from "@rainbow-me/rainbowkit/wallets";
import { baseSepolia } from "./chains";

export const wagmiConfig = getDefaultConfig({
  appName: "NextBlock",
  projectId:
    process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || "nextblock-dev",
  chains: [baseSepolia],
  ssr: true,
  // RainbowKit's own default list leaves out Phantom and Trust Wallet. The Safe entry
  // only appears when the site is opened inside Safe. Checked by
  // app/scripts/wallet-connect-smoke.ts.
  wallets: [
    {
      groupName: "Popular",
      wallets: [
        safeWallet,
        metaMaskWallet,
        baseAccount,
        phantomWallet,
        trustWallet,
        rainbowWallet,
        walletConnectWallet,
      ],
    },
  ],
});

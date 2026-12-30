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
  // A shared endpoint counts requests, not what is in them: reads made together travel in few
  // large calls. The endpoint is the public one; a dedicated one has a key, which stays on
  // the server (src/lib/server/chain-client.ts).
  batch: { multicall: { batchSize: 8_192, wait: 16 } },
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

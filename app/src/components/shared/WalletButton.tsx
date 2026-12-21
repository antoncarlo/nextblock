'use client';

import { ConnectButton } from '@rainbow-me/rainbowkit';
import { useSignIn } from '@/components/nb/SignIn';

const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

/**
 * The right end of the header. Without a wallet: "Sign in", which opens the Sign in window.
 * With one: a white chip with a green dot and the short address, which opens the wallet's
 * own account window. On another network the chip says so and opens the network window.
 */
export function WalletButton() {
  const { openSignIn } = useSignIn();
  return (
    <ConnectButton.Custom>
      {({ account, chain, mounted, openAccountModal, openChainModal }) => {
        if (!mounted) return <span className="nb-btn nb-btn--ondark" aria-hidden="true" style={{ visibility: 'hidden' }}>Sign in</span>;
        if (!account || !chain) {
          return (
            <button type="button" className="nb-btn nb-btn--ondark" onClick={openSignIn}>
              Sign in
            </button>
          );
        }
        if (chain.unsupported) {
          return (
            <button type="button" className="nb-wallet-chip" data-state="wrong" onClick={openChainModal} aria-label="Wrong network">
              <span className="nb-wallet-chip__dot" aria-hidden="true" />
              <span className="nb-wallet-chip__text">Wrong network</span>
            </button>
          );
        }
        return (
          <button type="button" className="nb-wallet-chip" onClick={openAccountModal} aria-label={`Wallet ${account.address}, connected`}>
            <span className="nb-wallet-chip__dot" aria-hidden="true" />
            <span className="nb-wallet-chip__text">{short(account.address)}</span>
          </button>
        );
      }}
    </ConnectButton.Custom>
  );
}

'use client';

import type { AvatarComponent } from '@rainbow-me/rainbowkit';
import { AppIcon } from './AppIcon';

/** The picture next to the wallet address: the account's own one, or the site's wallet icon. */
export const WalletAvatar: AvatarComponent = ({ ensImage, size }) =>
  ensImage ? (
    // eslint-disable-next-line @next/next/no-img-element -- an address from the chain, not one of ours
    <img src={ensImage} alt="" width={size} height={size} style={{ borderRadius: '50%' }} />
  ) : (
    <span
      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: size, height: size, borderRadius: '50%', background: '#E8EEF7' }}
    >
      <AppIcon name="wallet" size={Math.round(size * 0.64)} />
    </span>
  );

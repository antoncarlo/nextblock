'use client';

import { useQuery } from '@tanstack/react-query';
import { useAccount } from 'wagmi';

/**
 * Whether the connected wallet is linked to an account with an application admin role
 * (GET /api/app/wallet-access). It only decides what the menu and the admin page show:
 * every action behind them is checked again on the server against a fresh signature of
 * the wallet, or on-chain.
 */

interface WalletAccessReply {
  isAppAdmin?: boolean;
  canOperateKyb?: boolean;
}

export function useLinkedWalletAccess() {
  const { address, isConnected } = useAccount();
  const wallet = isConnected ? address : undefined;

  const query = useQuery({
    queryKey: ['wallet-access', wallet?.toLowerCase() ?? null],
    enabled: !!wallet,
    queryFn: async (): Promise<WalletAccessReply> => {
      const response = await fetch(`/api/app/wallet-access?address=${wallet}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as WalletAccessReply;
    },
    staleTime: 60_000,
  });

  return {
    loading: !!wallet && query.isPending,
    isAppAdmin: !!wallet && query.data?.isAppAdmin === true,
    canOperateKyb: !!wallet && query.data?.canOperateKyb === true,
  };
}

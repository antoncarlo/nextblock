"use client";

import { useMemo } from "react";
import { useReadContract, useReadContracts } from "wagmi";
import { erc20Abi } from 'viem';
import {
  INSURANCE_VAULT_ABI,
} from "@/config/contracts";
import { POLL_INTERVAL } from "@/config/constants";
import { useAddresses } from "./useAddresses";
import { useMarketSnapshot } from "./useMarketSnapshot";

/**
 * Vault info returned from getVaultInfo().
 *
 * The last two slots are not read by the app. On the vaults deployed before generation 3
 * they belong to the retired per-policy path and are always zero; from generation 3 they
 * carry the capital committed to lines and the number of portfolios written on. So that
 * one reading holds for both, the capital committed comes from `useCommittedCapital`
 * and the portfolios a vault is on risk for from `useVaultLines`.
 */
export interface VaultInfo {
  name: string;
  manager: `0x${string}`;
  assets: bigint;
  shares: bigint;
  sharePrice: bigint;
  bufferBps: bigint;
  feeBps: bigint;
  availableBuffer: bigint;
  deployedCapital: bigint;
  policyCount: bigint;
}

/**
 * The vaults of the VaultFactory, in its order, from the ready copy of the Market.
 */
export function useVaultAddresses(): { data: readonly `0x${string}`[] | undefined; isLoading: boolean; error: boolean; refetch: () => void } {
  const { snapshot, isLoading, failed, refetch } = useMarketSnapshot();
  const data = useMemo(() => snapshot?.vaults.map((v) => v.address), [snapshot]);
  return { data, isLoading, error: failed, refetch };
}

/**
 * Fetch vault info for a single vault address.
 * Uses useReadContracts with allowFailure:true so that contract reverts
 * (e.g. Panic 0x12 division-by-zero on broken vaults) are returned as
 * { status: 'failure', error } instead of throwing, allowing the UI to
 * render a graceful fallback row.
 */
export function useVaultInfo(vaultAddress: `0x${string}` | undefined) {
  const result = useReadContracts({
    contracts: vaultAddress
      ? [
          {
            address: vaultAddress,
            abi: INSURANCE_VAULT_ABI,
            functionName: "getVaultInfo" as const,
          },
        ]
      : [],
    allowFailure: true,
    query: {
      refetchInterval: POLL_INTERVAL,
      enabled: !!vaultAddress,
    },
  });

  const first = result.data?.[0];
  return {
    ...result,
    data: first?.status === "success" ? first.result : undefined,
    error: first?.status === "failure" ? first.error : result.error,
  };
}

/**
 * Fetch vault info for multiple vaults in a single multicall.
 */
export function useMultiVaultInfo(
  vaultAddresses: readonly `0x${string}`[] | undefined,
) {
  const contracts = (vaultAddresses ?? []).map((address) => ({
    address,
    abi: INSURANCE_VAULT_ABI,
    functionName: "getVaultInfo" as const,
  }));

  return useReadContracts({
    contracts,
    allowFailure: true,
    query: {
      refetchInterval: POLL_INTERVAL,
      enabled: !!vaultAddresses && vaultAddresses.length > 0,
    },
  });
}

/**
 * Fetch user's share balance for a specific vault.
 */
export function useUserShares(
  vaultAddress: `0x${string}` | undefined,
  userAddress: `0x${string}` | undefined,
) {
  return useReadContract({
    address: vaultAddress,
    abi: INSURANCE_VAULT_ABI,
    functionName: "balanceOf",
    args: userAddress ? [userAddress] : undefined,
    query: {
      refetchInterval: POLL_INTERVAL,
      enabled: !!vaultAddress && !!userAddress,
    },
  });
}

/**
 * Fetch user's max withdrawable amount from a vault.
 */
export function useMaxWithdraw(
  vaultAddress: `0x${string}` | undefined,
  userAddress: `0x${string}` | undefined,
) {
  return useReadContract({
    address: vaultAddress,
    abi: INSURANCE_VAULT_ABI,
    functionName: "maxWithdraw",
    args: userAddress ? [userAddress] : undefined,
    query: {
      refetchInterval: POLL_INTERVAL,
      enabled: !!vaultAddress && !!userAddress,
    },
  });
}

/**
 * Fetch user's USDC balance.
 */
export function useUSDCBalance(userAddress: `0x${string}` | undefined) {
  const addresses = useAddresses();
  return useReadContract({
    address: addresses.usdc,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: userAddress ? [userAddress] : undefined,
    query: {
      refetchInterval: POLL_INTERVAL,
      enabled:
        !!userAddress &&
        addresses.usdc !== "0x0000000000000000000000000000000000000000",
    },
  });
}

/**
 * Fetch USDC allowance for a vault.
 */
export function useUSDCAllowance(
  userAddress: `0x${string}` | undefined,
  spenderAddress: `0x${string}` | undefined,
) {
  const addresses = useAddresses();
  return useReadContract({
    address: addresses.usdc,
    abi: erc20Abi,
    functionName: "allowance",
    args:
      userAddress && spenderAddress ? [userAddress, spenderAddress] : undefined,
    query: {
      refetchInterval: POLL_INTERVAL,
      enabled:
        !!userAddress &&
        !!spenderAddress &&
        addresses.usdc !== "0x0000000000000000000000000000000000000000",
    },
  });
}

/**
 * Fetch total pending claims for a vault (shortfall claims awaiting manual exercise).
 */
export function usePendingClaims(vaultAddress: `0x${string}` | undefined) {
  return useReadContract({
    address: vaultAddress,
    abi: INSURANCE_VAULT_ABI,
    functionName: "totalPendingClaims",
    query: {
      refetchInterval: POLL_INTERVAL,
      enabled: !!vaultAddress,
    },
  });
}

/**
 * Preview how many shares a deposit amount would yield.
 */
export function usePreviewDeposit(
  vaultAddress: `0x${string}` | undefined,
  assets: bigint,
) {
  return useReadContract({
    address: vaultAddress,
    abi: INSURANCE_VAULT_ABI,
    functionName: "previewDeposit",
    args: [assets],
    query: {
      enabled: !!vaultAddress && assets > 0n,
    },
  });
}

/**
 * Fetch multiple user position data points in a single multicall.
 */
export function useUserPositions(
  vaultAddresses: readonly `0x${string}`[] | undefined,
  userAddress: `0x${string}` | undefined,
) {
  const contracts = (vaultAddresses ?? []).flatMap((address) => [
    {
      address,
      abi: INSURANCE_VAULT_ABI,
      functionName: "balanceOf" as const,
      args: userAddress ? ([userAddress] as const) : undefined,
    },
    {
      address,
      abi: INSURANCE_VAULT_ABI,
      functionName: "convertToAssets" as const,
      args: [1n] as const, // Will multiply by balance client-side
    },
  ]);

  return useReadContracts({
    contracts,
    query: {
      refetchInterval: POLL_INTERVAL,
      enabled: !!vaultAddresses && vaultAddresses.length > 0 && !!userAddress,
    },
  });
}

/**
 * The capital a vault has committed to its lines on ceded portfolios. It is the vault's
 * own running total, the figure its capacity and its solvency check are computed from.
 */
export function useCommittedCapital(vaultAddress: `0x${string}` | undefined) {
  return useReadContract({
    address: vaultAddress,
    abi: INSURANCE_VAULT_ABI,
    functionName: "totalPortfolioAllocated",
    query: { refetchInterval: POLL_INTERVAL, enabled: !!vaultAddress },
  });
}

/**
 * Fetch vault data using individual contract functions instead of getVaultInfo().
 * This is a fallback for vaults where getVaultInfo() reverts (e.g. Panic 0x12
 * division-by-zero caused by a zero-duration policy in the registry).
 * Returns data in the same shape as VaultInfo so callers can use it transparently.
 */
export function useVaultInfoFallback(vaultAddress: `0x${string}` | undefined) {
  const result = useReadContracts({
    contracts: vaultAddress
      ? [
          { address: vaultAddress, abi: INSURANCE_VAULT_ABI, functionName: "vaultName" as const },
          { address: vaultAddress, abi: INSURANCE_VAULT_ABI, functionName: "vaultManager" as const },
          { address: vaultAddress, abi: INSURANCE_VAULT_ABI, functionName: "totalAssets" as const },
          { address: vaultAddress, abi: INSURANCE_VAULT_ABI, functionName: "totalSupply" as const },
          { address: vaultAddress, abi: INSURANCE_VAULT_ABI, functionName: "bufferRatioBps" as const },
          { address: vaultAddress, abi: INSURANCE_VAULT_ABI, functionName: "managementFeeBps" as const },
          { address: vaultAddress, abi: INSURANCE_VAULT_ABI, functionName: "totalPortfolioAllocated" as const },
          { address: vaultAddress, abi: INSURANCE_VAULT_ABI, functionName: "totalPendingClaims" as const },
        ]
      : [],
    allowFailure: true,
    query: {
      refetchInterval: POLL_INTERVAL,
      enabled: !!vaultAddress,
    },
  });

  const d = result.data;
  if (!d || d.length < 8) {
    return { ...result, data: undefined };
  }

  const get = (i: number) => (d[i]?.status === "success" ? d[i].result : undefined);

  const name = get(0) as string | undefined;
  const manager = get(1) as `0x${string}` | undefined;
  const assets = get(2) as bigint | undefined;
  const shares = get(3) as bigint | undefined;
  const bufferBps = get(4) as bigint | undefined;
  const feeBps = get(5) as bigint | undefined;
  const committed = get(6) as bigint | undefined;

  // If we couldn't read even the basics, return undefined
  if (!name || !manager || assets === undefined || shares === undefined) {
    return { ...result, data: undefined };
  }

  // Reconstruct sharePrice safely (avoid division by zero)
  const sharePrice = shares > 0n ? (assets * BigInt(1e18)) / shares : BigInt(1e6);
  // What is not committed to a line, as a simplified stand-in for the vault's own
  // buffer figure, which this fallback exists to avoid calling.
  const dc = committed ?? 0n;
  const availableBuffer = assets > dc ? assets - dc : 0n;

  // The last slot of the tuple is not filled here: nothing reads it from this hook.
  const unusedCount = 0n;

  const vaultInfo: [string, `0x${string}`, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint] = [
    name,
    manager,
    assets,
    shares,
    sharePrice,
    bufferBps ?? 0n,
    feeBps ?? 0n,
    availableBuffer,
    dc,
    unusedCount,
  ];

  return { ...result, data: vaultInfo };
}

/**
 * Smart vault info hook: tries getVaultInfo() first, falls back to individual
 * function calls if the contract reverts (e.g. Panic 0x12 on Vault A).
 */
export function useVaultInfoSafe(vaultAddress: `0x${string}` | undefined) {
  const primary = useVaultInfo(vaultAddress);
  const fallback = useVaultInfoFallback(vaultAddress);

  // If primary succeeded, use it; otherwise use fallback
  if (primary.data !== undefined) {
    return { ...primary, usingFallback: false };
  }
  return { ...fallback, usingFallback: true };
}

import { baseSepolia } from 'viem/chains';
import { CHAIN_ADDRESSES, INSURANCE_VAULT_ABI, VAULT_FACTORY_ABI } from '@/config/contracts';
import { createChainClient } from '@/lib/server/chain-client';

const ZERO = '0x0000000000000000000000000000000000000000';

/**
 * Names of the vaults, read from the factory on the server so the first HTML of the Market
 * carries them. Any failure returns an empty list: the browser reads the chain again anyway.
 * Author: Anton Carlo Santoro
 */
/** The name of one vault, or null when the address is not a vault or the chain does not answer. */
export async function readVaultName(address: string): Promise<string | null> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return null;
  try {
    const info = await createChainClient().readContract({ address: address as `0x${string}`, abi: INSURANCE_VAULT_ABI, functionName: 'getVaultInfo' });
    const name = (info as readonly unknown[])[0];
    return typeof name === 'string' && name.trim().length > 0 ? name.trim() : null;
  } catch {
    return null;
  }
}

export async function readVaultNames(): Promise<string[]> {
  const factory = CHAIN_ADDRESSES[baseSepolia.id]?.vaultFactory;
  if (!factory || factory === ZERO) return [];
  try {
    const client = createChainClient();
    const vaults = await client.readContract({ address: factory, abi: VAULT_FACTORY_ABI, functionName: 'getVaults' });
    if (vaults.length === 0) return [];
    const infos = await client.multicall({
      allowFailure: true,
      contracts: vaults.map((address) => ({ address, abi: INSURANCE_VAULT_ABI, functionName: 'getVaultInfo' as const })),
    });
    const names: string[] = [];
    for (const info of infos) {
      if (info.status !== 'success') continue;
      const name = (info.result as readonly unknown[])[0];
      if (typeof name === 'string' && name.trim().length > 0) names.push(name.trim());
    }
    return names;
  } catch {
    return [];
  }
}

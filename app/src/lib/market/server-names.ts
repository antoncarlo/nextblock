import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { createChainClient } from '@/lib/server/chain-client';

/** The name of one vault, or null when the address is not a vault or the chain does not answer. Author: Anton Carlo Santoro */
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

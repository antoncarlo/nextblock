/**
 * Whether the connected wallet can send several calls as one atomic batch on this chain
 * (EIP-5792 `wallet_getCapabilities`). Coinbase Smart Wallet / Base Account say "supported";
 * an EOA upgraded by EIP-7702 may say "ready". Anything else falls back to one transaction
 * per call, in order. Pure, run by app/scripts/portfolio-figures-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */
export function canBatchAtomically(capabilities: unknown, chainId: number): boolean {
  if (!capabilities || typeof capabilities !== 'object') return false;
  const forChain = (capabilities as Record<number, unknown>)[chainId];
  if (!forChain || typeof forChain !== 'object') return false;
  const c = forChain as { atomic?: { status?: unknown }; atomicBatch?: { supported?: unknown } };
  if (c.atomic?.status === 'supported' || c.atomic?.status === 'ready') return true;
  return c.atomicBatch?.supported === true;
}

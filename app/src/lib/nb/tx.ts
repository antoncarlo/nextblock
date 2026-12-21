/**
 * A transaction as the application shows it: where to see it, and what went wrong in plain
 * words. No contract or function name reaches the screen.
 */
const EXPLORERS: Record<number, string> = {
  84532: 'https://sepolia.basescan.org',
  8453: 'https://basescan.org',
};

export function explorerTx(chainId: number, hash: string): string | null {
  const base = EXPLORERS[chainId];
  return base ? `${base}/tx/${hash}` : null;
}

export function explorerAddress(chainId: number, address: string): string | null {
  const base = EXPLORERS[chainId];
  return base ? `${base}/address/${address}` : null;
}

/** What happened and what to do, from whatever the wallet or the node answered. */
export function plainTxError(message: string | null | undefined, nothing: string): string {
  const m = (message ?? '').trim();
  if (/user rejected|user denied|rejected the request|request rejected|user cancel/i.test(m)) return 'You declined the request in your wallet. ' + nothing;
  if (/insufficient funds|gas required exceeds/i.test(m)) return 'The wallet has not enough ETH for the network fee. ' + nothing;
  if (/switch to base sepolia|chain 84532|chain mismatch|does not match the target chain/i.test(m)) return 'Your wallet is on another network. Switch to Base Sepolia and try again.';
  if (/no receipt arrived/i.test(m)) return 'No confirmation arrived. Check the transaction in your wallet before trying again.';
  if (/refused/i.test(m) && !/0x|function|contract call/i.test(m)) return m;
  return 'The transaction did not go through. ' + nothing;
}

// Hand-maintained ABI + config for the periodic-window RedemptionQueue UI.
//
// SEPARATE from the auto-generated `config/contracts.ts`: the queue is deployed
// via `script/DeployRedemptionQueue.s.sol` as a parallel generation bound to its
// own vault. Until an address is provided through
// `NEXT_PUBLIC_REDEMPTION_QUEUE_ADDRESS` the UI renders a "not yet deployed"
// state. The bound vault is read FROM the queue (`vault()`), never assumed.

import { NEXTBLOCK_DEPLOYMENT, NEXTBLOCK_OPTIONAL_ADDRESSES } from './generated/addressBook';

export const REDEMPTION_CHAIN_ID = 84_532 as const;

const ZERO = '0x0000000000000000000000000000000000000000';

/**
 * The queue of the generation the app reads: from the deployment record when it names
 * one, otherwise (staging only) from env. A queue address set in env for another
 * generation is never applied to this one.
 */
export function getRedemptionQueueAddress(): `0x${string}` | undefined {
  if (NEXTBLOCK_OPTIONAL_ADDRESSES.redemptionQueue) return NEXTBLOCK_OPTIONAL_ADDRESSES.redemptionQueue;
  if (NEXTBLOCK_DEPLOYMENT !== '84532-staging') return undefined;
  const raw = process.env.NEXT_PUBLIC_REDEMPTION_QUEUE_ADDRESS;
  if (!raw || !/^0x[0-9a-fA-F]{40}$/.test(raw) || raw.toLowerCase() === ZERO) {
    return undefined;
  }
  return raw as `0x${string}`;
}

export const REDEMPTION_QUEUE_ABI = [
  // --- views ---
  { type: 'function', name: 'vault', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'asset', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'paused', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'epochDuration', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint64' }] },
  { type: 'function', name: 'currentEpochId', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'currentEpochMaturesAt', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint64' }] },
  { type: 'function', name: 'escrowedShares', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  {
    type: 'function',
    name: 'epochs',
    stateMutability: 'view',
    inputs: [{ name: 'epochId', type: 'uint256' }],
    outputs: [
      { name: 'totalSharesRequested', type: 'uint256' },
      { name: 'settledShares', type: 'uint256' },
      { name: 'settledAssets', type: 'uint256' },
      { name: 'settledAt', type: 'uint64' },
      { name: 'settled', type: 'bool' },
    ],
  },
  {
    type: 'function',
    name: 'sharesRequested',
    stateMutability: 'view',
    inputs: [{ name: 'epochId', type: 'uint256' }, { name: 'lp', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'claimed',
    stateMutability: 'view',
    inputs: [{ name: 'epochId', type: 'uint256' }, { name: 'lp', type: 'address' }],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'previewClaim',
    stateMutability: 'view',
    inputs: [{ name: 'epochId', type: 'uint256' }, { name: 'lp', type: 'address' }],
    outputs: [{ name: 'assetsPaid', type: 'uint256' }, { name: 'sharesReturned', type: 'uint256' }],
  },
  // Present from the generation whose queue keeps one open request per LP;
  // an earlier queue does not answer it, and the read is allowed to fail.
  {
    type: 'function',
    name: 'lastRequestEpoch',
    stateMutability: 'view',
    inputs: [{ name: 'lp', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
  // --- writes ---
  {
    type: 'function',
    name: 'requestRedemption',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'shares', type: 'uint256' }],
    outputs: [{ name: 'epochId', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'claim',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'epochId', type: 'uint256' }],
    outputs: [{ name: 'assetsPaid', type: 'uint256' }, { name: 'sharesReturned', type: 'uint256' }],
  },
  // --- errors a wallet may meet, so a refusal is named instead of shown as raw data ---
  { type: 'error', name: 'RQ__ZeroShares', inputs: [] },
  { type: 'error', name: 'RQ__QueuePaused', inputs: [] },
  { type: 'error', name: 'RQ__NotSettled', inputs: [{ name: 'epochId', type: 'uint256' }] },
  { type: 'error', name: 'RQ__NothingToClaim', inputs: [] },
  { type: 'error', name: 'RQ__AlreadyClaimed', inputs: [{ name: 'epochId', type: 'uint256' }] },
  { type: 'error', name: 'RQ__Blocked', inputs: [{ name: 'lp', type: 'address' }] },
  { type: 'error', name: 'RQ__NotBound', inputs: [] },
  { type: 'error', name: 'RQ__ClaimFirst', inputs: [{ name: 'epochId', type: 'uint256' }] },
] as const;

/** A refusal of the queue in plain words; undefined when the error is not one of its own. */
export function describeQueueRefusal(message: string): string | undefined {
  if (message.includes('RQ__NotBound')) {
    return 'This queue is not bound to its vault yet, so a request here would earn no priority. Requests open once governance binds it.';
  }
  if (message.includes('RQ__Blocked')) {
    return 'This wallet is blocked by the Sentinel. What the queue owes it stays in the queue until the block is lifted.';
  }
  if (message.includes('RQ__ClaimFirst')) {
    return 'You have an earlier withdrawal that was settled and not collected. Collect it first: one request is open at a time.';
  }
  if (message.includes('RQ__QueuePaused')) return 'The queue is paused by the Sentinel.';
  if (message.includes('RQ__AlreadyClaimed')) return 'This epoch has already been claimed.';
  if (message.includes('RQ__NothingToClaim')) return 'This wallet has no request in that epoch.';
  return undefined;
}

// Config and the ABI the Multiply screen reads and calls. Hand-kept, like config/lending.ts:
// only the functions the screen uses. The address comes from the deployment record.

import { NEXTBLOCK_OPTIONAL_ADDRESSES } from './generated/addressBook';

export const MULTIPLY_CHAIN_ID = 84_532 as const;

/** The leveraged position of the generation the app reads, when it has one. */
export function getMultiplyAddress(): `0x${string}` | undefined {
  return NEXTBLOCK_OPTIONAL_ADDRESSES.multiplyVault;
}

const view = (name: string, outputs: { type: string }[], inputs: { type: string; name?: string }[] = []) =>
  ({ type: 'function', name, stateMutability: 'view', inputs, outputs }) as const;

export const MULTIPLY_ABI = [
  view('totalAssets', [{ type: 'uint256' }]),
  view('totalSupply', [{ type: 'uint256' }]),
  view('leverageBps', [{ type: 'uint256' }]),
  view('ltvBps', [{ type: 'uint256' }]),
  view('targetLtvBps', [{ type: 'uint256' }]),
  view('maxLtvBps', [{ type: 'uint256' }]),
  view('asset', [{ type: 'address' }]),
  view('market', [{ type: 'address' }]),
  view('insuranceVault', [{ type: 'address' }]),
  view('balanceOf', [{ type: 'uint256' }], [{ type: 'address', name: 'account' }]),
  view('convertToAssets', [{ type: 'uint256' }], [{ type: 'uint256', name: 'shares' }]),
  view('maxDeposit', [{ type: 'uint256' }], [{ type: 'address', name: 'receiver' }]),
  view('maxRedeem', [{ type: 'uint256' }], [{ type: 'address', name: 'owner' }]),
  view('maxWithdraw', [{ type: 'uint256' }], [{ type: 'address', name: 'owner' }]),
  view('previewRedeem', [{ type: 'uint256' }], [{ type: 'uint256', name: 'shares' }]),
  {
    type: 'function',
    name: 'deposit',
    stateMutability: 'nonpayable',
    inputs: [
      { type: 'uint256', name: 'assets' },
      { type: 'address', name: 'receiver' },
    ],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'redeem',
    stateMutability: 'nonpayable',
    inputs: [
      { type: 'uint256', name: 'shares' },
      { type: 'address', name: 'receiver' },
      { type: 'address', name: 'owner' },
    ],
    outputs: [{ type: 'uint256' }],
  },
  { type: 'error', name: 'MultiplyVault__NotEligible', inputs: [{ type: 'address', name: 'account' }] },
  { type: 'error', name: 'MultiplyVault__Paused', inputs: [] },
  { type: 'error', name: 'MultiplyVault__NoPrice', inputs: [] },
  {
    type: 'error',
    name: 'MultiplyVault__ExitNotAvailable',
    inputs: [
      { type: 'uint256', name: 'debtLeft' },
      { type: 'uint256', name: 'collateralLeft' },
    ],
  },
  {
    type: 'error',
    name: 'ERC4626ExceededMaxDeposit',
    inputs: [
      { type: 'address', name: 'receiver' },
      { type: 'uint256', name: 'assets' },
      { type: 'uint256', name: 'max' },
    ],
  },
  {
    type: 'error',
    name: 'ERC4626ExceededMaxRedeem',
    inputs: [
      { type: 'address', name: 'owner' },
      { type: 'uint256', name: 'shares' },
      { type: 'uint256', name: 'max' },
    ],
  },
] as const;

/** Multiply shares carry 12 decimals: 6 of USDC and a decimals offset of 6. */
export const MULTIPLY_SHARE_DECIMALS = 12;

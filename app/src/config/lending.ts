// Hand-maintained ABIs + config for the permissioned LendingMarket UI.
//
// This is intentionally SEPARATE from the auto-generated `config/contracts.ts`
// (which is codegen'd from Foundry artifacts + the deployments address book).
// The on-chain LendingMarket is deployed via `script/DeployLendingMarket.s.sol`;
// until a market address is provided through `NEXT_PUBLIC_LENDING_MARKET_ADDRESS`
// the UI renders an explicit "not yet deployed" state.

import { NEXTBLOCK_DEPLOYMENT, NEXTBLOCK_OPTIONAL_ADDRESSES } from './generated/addressBook';

export const LENDING_CHAIN_ID = 84_532 as const;

const ZERO = '0x0000000000000000000000000000000000000000';

/**
 * The market of the generation the app reads: from the deployment record when it names
 * one, otherwise (staging only) from env. A market of another generation takes another
 * vault's shares as collateral and is never shown here.
 */
export function getLendingMarketAddress(): `0x${string}` | undefined {
  if (NEXTBLOCK_OPTIONAL_ADDRESSES.lendingMarket) return NEXTBLOCK_OPTIONAL_ADDRESSES.lendingMarket;
  if (NEXTBLOCK_DEPLOYMENT !== '84532-staging') return undefined;
  const raw = process.env.NEXT_PUBLIC_LENDING_MARKET_ADDRESS;
  if (!raw || !/^0x[0-9a-fA-F]{40}$/.test(raw) || raw.toLowerCase() === ZERO) {
    return undefined;
  }
  return raw as `0x${string}`;
}

/** The factory every market of the generation is opened from; undefined when the record does not name it. */
export function getLendingFactoryAddress(): `0x${string}` | undefined {
  return NEXTBLOCK_OPTIONAL_ADDRESSES.lendingFactory;
}

/** The book of the government bonds of a market: what is open, and what each one earns. */
export const BOND_RESERVE_ABI = [
  { type: 'function', name: 'openBonds', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256[]' }] },
  {
    type: 'function',
    name: 'getBond',
    stateMutability: 'view',
    inputs: [{ name: 'id', type: 'uint256' }],
    outputs: [
      {
        type: 'tuple',
        components: [
          { name: 'cost', type: 'uint128' },
          { name: 'face', type: 'uint128' },
          { name: 'boughtAt', type: 'uint64' },
          { name: 'maturity', type: 'uint64' },
          { name: 'reference_', type: 'bytes32' },
        ],
      },
    ],
  },
] as const;

export const LENDING_MARKET_ABI = [
  // --- views ---
  { type: 'function', name: 'oracle', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'lltvBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'liqLtvBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'totalSupplyAssets', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'totalBorrowAssets', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  // Absent on markets deployed before the bond book: read, and left out when they fail.
  { type: 'function', name: 'cash', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'bondAssets', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'bondReserve', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'totalSupplyShares', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'baseRatePerSecondWad', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'slopePerSecondWad', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'protocolFeeBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'totalCollateral', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'paused', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'collateralToken', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'loanToken', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'compliance', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  {
    type: 'function',
    name: 'supplyShares',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'collateralOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'borrowAssetsOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'isHealthy',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ type: 'bool' }],
  },
  // --- writes ---
  {
    type: 'function',
    name: 'supply',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'assets', type: 'uint256' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'withdraw',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'assets', type: 'uint256' }, { name: 'to', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'depositCollateral',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'shares', type: 'uint256' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'withdrawCollateral',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'shares', type: 'uint256' }, { name: 'to', type: 'address' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'borrow',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'assets', type: 'uint256' }, { name: 'to', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'repay',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'assets', type: 'uint256' }],
    outputs: [{ type: 'uint256' }],
  },
  // --- errors: listed so a simulated call names the reason it would fail ---
  { type: 'error', name: 'LendingMarket__InvalidParams', inputs: [] },
  { type: 'error', name: 'LendingMarket__ZeroAmount', inputs: [] },
  { type: 'error', name: 'LendingMarket__NotWhitelisted', inputs: [{ name: 'account', type: 'address' }] },
  { type: 'error', name: 'LendingMarket__SupplyCapExceeded', inputs: [{ name: 'cap', type: 'uint256' }] },
  { type: 'error', name: 'LendingMarket__InsufficientShares', inputs: [] },
  { type: 'error', name: 'LendingMarket__InsufficientCollateral', inputs: [] },
  { type: 'error', name: 'LendingMarket__HealthFactorTooLow', inputs: [] },
  { type: 'error', name: 'LendingMarket__InsufficientLiquidity', inputs: [] },
  { type: 'error', name: 'LendingMarket__BorrowCapExceeded', inputs: [{ name: 'cap', type: 'uint256' }] },
  { type: 'error', name: 'LendingMarket__NoDebt', inputs: [] },
  { type: 'error', name: 'LendingMarket__PositionHealthy', inputs: [] },
  { type: 'error', name: 'LendingMarket__Unauthorized', inputs: [{ name: 'account', type: 'address' }, { name: 'role', type: 'bytes32' }] },
  { type: 'error', name: 'LendingMarket__Paused', inputs: [] },
  { type: 'error', name: 'NavOracle__NoAttestation', inputs: [{ name: 'vault', type: 'address' }] },
  { type: 'error', name: 'NavOracle__StaleNav', inputs: [{ name: 'vault', type: 'address' }, { name: 'updatedAt', type: 'uint64' }, { name: 'maxStaleness', type: 'uint64' }] },
  { type: 'error', name: 'NavOracle__FeedPaused', inputs: [{ name: 'vault', type: 'address' }] },
  { type: 'error', name: 'NavShareOracle__NoSupply', inputs: [] },
  { type: 'error', name: 'ERC20InsufficientBalance', inputs: [{ name: 'sender', type: 'address' }, { name: 'balance', type: 'uint256' }, { name: 'needed', type: 'uint256' }] },
  { type: 'error', name: 'ERC20InsufficientAllowance', inputs: [{ name: 'spender', type: 'address' }, { name: 'allowance', type: 'uint256' }, { name: 'needed', type: 'uint256' }] },
] as const;

/** The market's compliance check: the same answer the market reads before supply, collateral and borrow. */
export const COMPLIANCE_CAN_RECEIVE_ABI = [
  {
    type: 'function',
    name: 'canReceive',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ type: 'bool' }],
  },
] as const;

export const LENDING_MARKET_FACTORY_ABI = [
  { type: 'function', name: 'getMarkets', stateMutability: 'view', inputs: [], outputs: [{ type: 'address[]' }] },
  { type: 'function', name: 'getMarketCount', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  {
    type: 'function',
    name: 'isMarket',
    stateMutability: 'view',
    inputs: [{ name: 'market', type: 'address' }],
    outputs: [{ type: 'bool' }],
  },
] as const;

/** The price feed of the market's collateral (NavShareOracle). Only the non-reverting read. */
export const NAV_SHARE_ORACLE_ABI = [
  {
    type: 'function',
    name: 'tryPriceCollateralUSDC',
    stateMutability: 'view',
    inputs: [{ name: 'shares', type: 'uint256' }],
    outputs: [
      { name: 'ok', type: 'bool' },
      { name: 'value', type: 'uint256' },
    ],
  },
] as const;

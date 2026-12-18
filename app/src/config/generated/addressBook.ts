// Generated file. Do not edit manually.
// Source of truth: contracts/deployments/84532-sim.json
// Regenerate with: npm run codegen:addressbook (repository root)
// Drift is rejected in CI by: npm run check:addressbook
// Addresses are emitted verbatim from the deployment record, preserving the
// EIP-55 checksum casing written by the deployment broadcast.

export const NEXTBLOCK_CHAIN_ID = 84532 as const;

export const NEXTBLOCK_NETWORK_NAME = "base-sepolia" as const;

export const NEXTBLOCK_SCHEMA_VERSION = 1 as const;

/** The deployment record the app reads, e.g. "84532-sim" or "84532-staging". */
export const NEXTBLOCK_DEPLOYMENT: string = "84532-sim";

export const NEXTBLOCK_DEPLOYMENT_TIMESTAMP = 1797608508 as const;

export const NEXTBLOCK_ADDRESSES = {
  adapterRegistry: "0xB95827d7BD8E5Ceb9a3B0B6cc41ba1f95c7CACA8",
  aiAssessor: "0x78CB13Be6382C7957E7dFb90E137F1427caF1973",
  bordereauOracle: "0xDa3Af26B542a5E04F012DC3e437a2fA0a8cd8d17",
  claimManager: "0xfa26d9D2eAF8bfa551a684E58040a8BA4573FC77",
  claimReceipt: "0xfF12c7111d889e609D9f4f9956A3c8Cff5a1d0ae",
  complianceRegistry: "0xa6ca1747A0A35176Bc046Bc756bEe81755483Af7",
  lens: "0x29134cc8d48c828DCC8910A860ee92e874e3A061",
  navOracle: "0xd2Bade4B21eBC0F1FC305b27edf7a68B5a79Aa43",
  portfolioRegistry: "0xB0df906aef3afE08f7bc8918d91da824CB251a79",
  premiumDistributor: "0x9d8Df6d30097120cF3b91e917bcE3392f549C913",
  protocolRoles: "0x2F11282F923D9494E7C6f8386C4D58EF17F9Be5c",
  protocolTimelock: "0x0000000000000000000000000000000000000000",
  safe: "0x0000000000000000000000000000000000000000",
  usdc: "0x9ef15F41780F62AfF561537f4c614bC9C83F5b4B",
  vault: "0x49545C5Cc368622d177d48688e17474d0D110a16",
  vaultAllocator: "0x97870B737A999831A529bbd3479E7FE012b169FD",
  vaultDeployer: "0x6337cd7b08BB6bE3bdc1Eecb2DbdD582aB34770d",
  vaultFactory: "0x333f76E7d7c704C9eB8b25ee60835fE7138f304C",
} as const;

/** Contracts deployed after the generation; a key is absent until its deploy. */
export const NEXTBLOCK_OPTIONAL_ADDRESSES: Partial<Record<"lendingMarket" | "lendingSupplyVault" | "multiplyVault" | "poolListing" | "redemptionQueue" | "strategyFactory" | "trancheFactory", `0x${string}`>> = {
  lendingMarket: "0xe77C9CfB67dD0afF2471Cb46077587b32Cf7C99c",
  lendingSupplyVault: "0x609179E2718c44E991FE1776a5EF3A5EfD42B161",
  multiplyVault: "0x15ceb83CE497E9920DE696B9D9576fD36177a3b6",
  poolListing: "0x08014f364181A139978ec8C4440A6982Dd89047F",
  redemptionQueue: "0x6A9734A43e2040B34Fb319e4DcdEf9f938ACf31b",
  strategyFactory: "0x832d42dfeE354f7aFd25d205E82e555946e9bAA6",
  trancheFactory: "0x7687Bd2684dDB1afaBe7e3bFbCd2417F9Df1B800",
};

export const NEXTBLOCK_ROLES = {
  allocatorBot: "0xe10E5ed4f28405f3D65691BF0D35Da3dC81A23D8",
  cedant: "0xbF0b13e1319857f0f537bF024125B5e525fFce4D",
  committee: "0x4dA5dAa1D1702074aF919A5937d0e00E0DCaF555",
  curator: "0xBDEE4a8B7E23243de2113cfAA5ae6F5622fB5907",
  deployer: "0xf23857f357AC9D7cAdd9AFBbe12a975A63A197cD",
  kycOperator: "0xe6b36f7Fcfb497714006B22e938F150CbeC97cf0",
  oracleNode: "0x899b0840Da6da6356a05b2Da122A79F54CFbFecd",
  owner: "0xf23857f357AC9D7cAdd9AFBbe12a975A63A197cD",
  sentinel: "0xDD66a82A13b62684b23430eB250b61c2F9A9FDF5",
} as const;

export type NextBlockContractName = keyof typeof NEXTBLOCK_ADDRESSES;

export type NextBlockRoleName = keyof typeof NEXTBLOCK_ROLES;

export interface NextBlockAddressBook {
  readonly chainId: typeof NEXTBLOCK_CHAIN_ID;
  readonly networkName: typeof NEXTBLOCK_NETWORK_NAME;
  readonly schemaVersion: typeof NEXTBLOCK_SCHEMA_VERSION;
  readonly deploymentTimestamp: typeof NEXTBLOCK_DEPLOYMENT_TIMESTAMP;
  readonly addresses: typeof NEXTBLOCK_ADDRESSES;
  readonly roles: typeof NEXTBLOCK_ROLES;
}

export const NEXTBLOCK_ADDRESS_BOOK: NextBlockAddressBook = {
  chainId: NEXTBLOCK_CHAIN_ID,
  networkName: NEXTBLOCK_NETWORK_NAME,
  schemaVersion: NEXTBLOCK_SCHEMA_VERSION,
  deploymentTimestamp: NEXTBLOCK_DEPLOYMENT_TIMESTAMP,
  addresses: NEXTBLOCK_ADDRESSES,
  roles: NEXTBLOCK_ROLES,
};

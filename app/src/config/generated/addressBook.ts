// Generated file. Do not edit manually.
// Source of truth: contracts/deployments/84532-staging.json
// Regenerate with: npm run codegen:addressbook (repository root)
// Drift is rejected in CI by: npm run check:addressbook
// Addresses are emitted verbatim from the deployment record, preserving the
// EIP-55 checksum casing written by the deployment broadcast.

export const NEXTBLOCK_CHAIN_ID = 84532 as const;

export const NEXTBLOCK_NETWORK_NAME = "base-sepolia" as const;

export const NEXTBLOCK_SCHEMA_VERSION = 1 as const;

export const NEXTBLOCK_DEPLOYMENT_TIMESTAMP = 1796917338 as const;

export const NEXTBLOCK_ADDRESSES = {
  adapterRegistry: "0x6d0751A28B7CDFa77A46Cf97996EbB771E810378",
  aiAssessor: "0x07347dC16e7d690c45a0e3C4DF4141f67fd7A0b8",
  bordereauOracle: "0x746815Bea7c795DA0472383E40Bc74F734Ce0B11",
  claimManager: "0x4f992D2244A046AF96E6F88791A12A2EA9B5fA24",
  claimReceipt: "0x9248F99bBd4d31A25C73E4cc6Edb3C68B2dAa53F",
  complianceRegistry: "0x1685Bcf32d6F681D874721Cc6fc52F8068B25C4f",
  lens: "0xF30719E8b9EecB6A8049cde73Fe1aFB4d358d793",
  navOracle: "0x44b553D6F449d53673650D9B5f45fA134e36fd2D",
  portfolioRegistry: "0x753fe8B26a856c0370411DFec1B8799a07b6D1b2",
  premiumDistributor: "0x25AAEe70EDf1cFD5fE8abFa984a4CE1699F46203",
  protocolRoles: "0xD167e15B716452b7EdE6F99C5187fB3D89A7A8b5",
  protocolTimelock: "0xBb312b7c27828Bc0E89B9f34319680Bf99EA2c8e",
  safe: "0x0969B20f1d8a5628613f00fa6aDBE85e715fEf15",
  usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  vault: "0x57dC0c76Ac17949B482E5A729DaEebC36e72ACE2",
  vaultAllocator: "0x0AA28b814228B7d12784F7E3B08216F4B8Cd744d",
  vaultDeployer: "0xea270a5A97411FD9AFAd9dbf01aD8aA0576C8229",
  vaultFactory: "0x1F617d338F877d95b7aefEc6D1AAdedbcC61a692",
} as const;

/** Contracts deployed after the generation; a key is absent until its deploy. */
export const NEXTBLOCK_OPTIONAL_ADDRESSES: Partial<Record<"strategyFactory", `0x${string}`>> = {
  strategyFactory: "0x2273e80b65b30f564b72A0cA44eA21A56f20e5bD",
};

export const NEXTBLOCK_ROLES = {
  allocatorBot: "0xe10E5ed4f28405f3D65691BF0D35Da3dC81A23D8",
  cedant: "0xbF0b13e1319857f0f537bF024125B5e525fFce4D",
  committee: "0x4dA5dAa1D1702074aF919A5937d0e00E0DCaF555",
  curator: "0xBDEE4a8B7E23243de2113cfAA5ae6F5622fB5907",
  deployer: "0x090043bF030C12d8761441790EB2CF81F0eDcf2c",
  kycOperator: "0xe6b36f7Fcfb497714006B22e938F150CbeC97cf0",
  oracleNode: "0x899b0840Da6da6356a05b2Da122A79F54CFbFecd",
  owner: "0x0969B20f1d8a5628613f00fa6aDBE85e715fEf15",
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

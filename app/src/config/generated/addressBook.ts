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

export const NEXTBLOCK_DEPLOYMENT_TIMESTAMP = 1797438815 as const;

export const NEXTBLOCK_ADDRESSES = {
  adapterRegistry: "0x6dbC1917a9cab5BcB4f02b6439EfbAF02757D49c",
  aiAssessor: "0x9f1cb6b5b43372BCbFB0B618C1F35604fa487C34",
  bordereauOracle: "0x860aBEEAE4Bf13cC1861Dcc9cc60c4D986C11587",
  claimManager: "0x79a1aA150418E44dD1B48DFdF9ab7BE26ee70210",
  claimReceipt: "0x6dd11a1EC1A937B640Ac90ff46B51e7BF12F6280",
  complianceRegistry: "0xEc77FFA52d0f758f77E57dB3fAcBCB6aA248E26E",
  lens: "0xb6EAB8F129A5915cf127F7845f1E0Be1E160c692",
  navOracle: "0x25aFC8e96B600920A90f07027C0356a2CFb9b038",
  portfolioRegistry: "0x3ED33439e136152c0fa16AA29b235Cffa3263acD",
  premiumDistributor: "0x6Eeaed872ad3c8AC81E64c9F9E025CD716C482d2",
  protocolRoles: "0x3A3da48f4b2Ebbd945c714a7994e5127d122e5f0",
  protocolTimelock: "0x0000000000000000000000000000000000000000",
  safe: "0x0000000000000000000000000000000000000000",
  usdc: "0x5ef2a107E939B0E9027b609513cDA22C6047dCed",
  vault: "0x94ED8C20364a04de1812978729A9C15089e04610",
  vaultAllocator: "0x9c35e7977792Fd03E90609CC1f905551De7961fB",
  vaultDeployer: "0x8FdfF34f749Fae086641533528507625bF19e2aB",
  vaultFactory: "0xC6Ac954c8eB8BEb7A108D4481A1D033bd58a5a23",
} as const;

/** Contracts deployed after the generation; a key is absent until its deploy. */
export const NEXTBLOCK_OPTIONAL_ADDRESSES: Partial<Record<"lendingMarket" | "poolListing" | "redemptionQueue" | "strategyFactory" | "trancheFactory", `0x${string}`>> = {
  lendingMarket: "0xcdfc2f090f5337e1931Ce569275911cD551b6882",
  poolListing: "0x9A5A818a095Dad30A63a44aF83D506e11A8F0ec5",
  redemptionQueue: "0x9683225461da71410371F9F12e91e24C65072183",
  strategyFactory: "0x970FF0E351bFBE67812A1D8454Fae6166eC2650e",
  trancheFactory: "0x4aD11e6AA729425957A1062E8a0F99F3503e482c",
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

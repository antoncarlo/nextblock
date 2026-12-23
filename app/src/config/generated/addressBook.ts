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

export const NEXTBLOCK_DEPLOYMENT_TIMESTAMP = 1797807009 as const;

export const NEXTBLOCK_ADDRESSES = {
  adapterRegistry: "0xB3BAd7fAA1FE0402bd7c941c2B9d358d3DE3f896",
  aiAssessor: "0x3D7f9bCFa893f38630A33b6Dd6c69B5Ea7B39865",
  bordereauOracle: "0xB749387e1f03FF08a442fCdA3B60Bbe4A4F6789E",
  claimManager: "0xF13013AAA17D0f679F3e7221Db372Bf348c275E3",
  claimReceipt: "0x3c612fD93d2034E1fA173dFFF36E6Ec13B78AD69",
  complianceRegistry: "0xfC9A3FFB997Cda154C30a7e0dA9922aa8CdEBF97",
  lens: "0x04D06A71Ee2f00D7D89Afd3584A14ae6d2Ab8f8C",
  navOracle: "0xf2cb71c4B7774aaba5E0119aa0DA293D86e0544a",
  portfolioRegistry: "0x015a73c1bc8F8a4F8400e8722EaE29315b78bD88",
  premiumDistributor: "0xE890C8c037dC51152FEbDBaA82235FF0FE346Ee9",
  protocolRoles: "0x9A08851f0354A085700EFA97beb69A9566e42F11",
  protocolTimelock: "0x0000000000000000000000000000000000000000",
  safe: "0x0000000000000000000000000000000000000000",
  usdc: "0xFb98c244E79bb5b65d235145E993a07127263e1b",
  vault: "0x250ea57372fB3CeEfC02050b328B8C7745F0E16f",
  vaultAllocator: "0xeB07eA7a629b23526E03540D18Abe8a79dAc12D3",
  vaultDeployer: "0x8b11b80DAA3311da06b61fDAe4C6d1361BFf40AE",
  vaultFactory: "0xC924454a0c057932C8F513f26D3126BD2f9B62cb",
} as const;

/** Contracts deployed after the generation; a key is absent until its deploy. */
export const NEXTBLOCK_OPTIONAL_ADDRESSES: Partial<Record<"bondReserve" | "lendingFactory" | "lendingMarket" | "lendingSupplyVault" | "multiplyVault" | "poolListing" | "redemptionQueue" | "strategyFactory" | "trancheFactory" | "treatyDesk", `0x${string}`>> = {
  lendingFactory: "0xA58B24200d8DA6112e451e2c59607e2B155E20dE",
  lendingMarket: "0x37BcB9915fb19eFE997E361cbb656f0f0D78b496",
  lendingSupplyVault: "0x153FE2df31ab00CA5CD3Cd46035F7290c05d2B3B",
  multiplyVault: "0xa0809BF7408d5ceD3846922E0cA06454981785a8",
  poolListing: "0x8A07B67284ca1F7C8a769CB501F8a45398949845",
  redemptionQueue: "0xa30d9449c61d46413b4DB9307c394Af91751F99C",
  strategyFactory: "0x81EF9653498bEF11eF0045Bc44D1bd6fB461eeaF",
  trancheFactory: "0x0C13728e8dF9Cc2D4D785C3bf09c5ca3ECae50e2",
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

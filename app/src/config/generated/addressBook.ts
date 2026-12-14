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

export const NEXTBLOCK_DEPLOYMENT_TIMESTAMP = 1797258003 as const;

export const NEXTBLOCK_ADDRESSES = {
  adapterRegistry: "0x8bb59467C3a314AE7d9147e2530F2E3Be6178d55",
  aiAssessor: "0xA39DD0A5c2A74Fdb532e81861438A270eD64A7EE",
  bordereauOracle: "0x7E7B78631BF6a435E4f658A200166c3aF490b417",
  claimManager: "0x8F795575d6DE9E9986972bBE42C6100C03C1b84e",
  claimReceipt: "0xE813677b66A7cF9edfBC020eF8a7B327E9597569",
  complianceRegistry: "0xFBE7Ab3A8A870479CBb834AE65882317dA3a2FF0",
  lens: "0x28D1a5eEc91969b03d3621C56a47036d6815f770",
  navOracle: "0xDac06C4DAD7fE69B0183f08d28b1EcbFFE9fFa7C",
  portfolioRegistry: "0xb1AA077B39Ef1eF356386249f3805FD539bDD547",
  premiumDistributor: "0x78d56898703C28F4C9469B0aC1607898423Fe84B",
  protocolRoles: "0xCB1bFCF8F637334F18888741DBD0dE75e7294aB6",
  protocolTimelock: "0x0000000000000000000000000000000000000000",
  safe: "0x0000000000000000000000000000000000000000",
  usdc: "0xa14035Be08a5eA31A5A6D3B808B52807Fea6b4D2",
  vault: "0x6a9c48e939C9F5ac8b79B236414EC287B97718b8",
  vaultAllocator: "0xeceE60d87508D83ceD30E4DBA228Aa149342dFb5",
  vaultDeployer: "0x989B92fbbc9c526d022b7F9677acfF565877D680",
  vaultFactory: "0xB25BF16c30A4d5db9d7B6a5EC397849D8b166D40",
} as const;

/** Contracts deployed after the generation; a key is absent until its deploy. */
export const NEXTBLOCK_OPTIONAL_ADDRESSES: Partial<Record<"lendingMarket" | "redemptionQueue" | "strategyFactory", `0x${string}`>> = {
  lendingMarket: "0x9E4B7e6c1F36Eb7d26C2aa5C17F530dC36005670",
  redemptionQueue: "0xe4218795d6648577a0556754E955e5333f9cc81f",
  strategyFactory: "0x952601e3A57bDcE17b3B375313CC264232297950",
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

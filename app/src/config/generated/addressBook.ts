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

export const NEXTBLOCK_DEPLOYMENT_TIMESTAMP = 1797249308 as const;

export const NEXTBLOCK_ADDRESSES = {
  adapterRegistry: "0x336f81f7cc0b71B961e1Ec5e0cA74C20cBC61e03",
  aiAssessor: "0x7f8307f528DCFD3A7bCCBfC01C710bbaf0a49b0F",
  bordereauOracle: "0xB0d9Ccffd31fb108e519Ed26c99ee79C0a9dc0D5",
  claimManager: "0xADCD7Fd0F5e231343f2609211CBB2f0ae02A741e",
  claimReceipt: "0xa663275b8Ed9bFC0cA392Db33b7C8f4243B6053E",
  complianceRegistry: "0xcfe9c339ec3d3A693e28782C6301b41687352D9c",
  lens: "0x0AA01f1fC2E096997000570B452A2aB98A56b416",
  navOracle: "0xF4519d265E641Ea65caEd9FdaA61412d6791867A",
  portfolioRegistry: "0x2D183B1fA1e81c7801277411e0C2fFdd4aA748b6",
  premiumDistributor: "0xb731F15a2f8F6b863f9Abbb5043f553e6e56bA33",
  protocolRoles: "0x38562fEeACb462974090b900D6FB7BebD5e182FF",
  protocolTimelock: "0x0000000000000000000000000000000000000000",
  safe: "0x0000000000000000000000000000000000000000",
  usdc: "0x95C9583d087b55A574B4f49599418aA16380F5b1",
  vault: "0xEF0754eE119940b6a65BBc454Fc91dDcf0E9Dd53",
  vaultAllocator: "0xb922043C8F864d78986a0154B000eA4A0f966DDc",
  vaultDeployer: "0x05C0fCB5ACB90C07b5a609dFc11E330A22c71C62",
  vaultFactory: "0x9882Cb0292e9fF64B0305Ad34536fc528E8F2983",
} as const;

/** Contracts deployed after the generation; a key is absent until its deploy. */
export const NEXTBLOCK_OPTIONAL_ADDRESSES: Partial<Record<"lendingMarket" | "redemptionQueue" | "strategyFactory", `0x${string}`>> = {
  lendingMarket: "0x7719c9CE9CD3ABA9985F7ff93C4756D318426Cf8",
  redemptionQueue: "0x1a44EA98B3596DECd23D5925b231C74196bA31A0",
  strategyFactory: "0xB3dBD39eCE64B3046a9B3075D197906CAd2AA9Dc",
};

export const NEXTBLOCK_ROLES = {
  allocatorBot: "0xe10E5ed4f28405f3D65691BF0D35Da3dC81A23D8",
  cedant: "0xbF0b13e1319857f0f537bF024125B5e525fFce4D",
  committee: "0x4dA5dAa1D1702074aF919A5937d0e00E0DCaF555",
  curator: "0xBDEE4a8B7E23243de2113cfAA5ae6F5622fB5907",
  deployer: "0x810fa6726eeB6014c2F77Bb4802A5734C28b0F3e",
  kycOperator: "0xe6b36f7Fcfb497714006B22e938F150CbeC97cf0",
  oracleNode: "0x899b0840Da6da6356a05b2Da122A79F54CFbFecd",
  owner: "0x810fa6726eeB6014c2F77Bb4802A5734C28b0F3e",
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

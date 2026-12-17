#!/usr/bin/env node
/**
 * Points every data source of subgraph.yaml at the generation the app reads
 * (contracts/deployments/ACTIVE, or the staging record when absent), from one start
 * block: the block the generation was deployed at, passed as an argument because the
 * record does not keep it.
 *
 *   node scripts/point-manifest.mjs <startBlock>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEPLOYMENTS = join(HERE, '..', '..', 'contracts', 'deployments');
const ACTIVE = existsSync(join(DEPLOYMENTS, 'ACTIVE')) ? readFileSync(join(DEPLOYMENTS, 'ACTIVE'), 'utf8').trim() : '84532-staging.json';
const record = JSON.parse(readFileSync(join(DEPLOYMENTS, ACTIVE), 'utf8'));
const MANIFEST = join(HERE, '..', 'subgraph.yaml');

const startBlock = Number(process.argv[2]);
if (!Number.isInteger(startBlock) || startBlock <= 0) {
  console.error('usage: node scripts/point-manifest.mjs <startBlock>');
  process.exit(1);
}

/** Data source name -> key of the deployment record. */
const KEY = {
  RedemptionQueue: 'redemptionQueue',
  VaultFactory: 'vaultFactory',
  PortfolioRegistry: 'portfolioRegistry',
  ClaimManager: 'claimManager',
  ComplianceRegistry: 'complianceRegistry',
  PremiumDistributor: 'premiumDistributor',
  NavOracle: 'navOracle',
  BordereauOracle: 'bordereauOracle',
  VaultAllocator: 'vaultAllocator',
  AIAssessor: 'aiAssessor',
  AdapterRegistry: 'adapterRegistry',
  ProtocolRoles: 'protocolRoles',
  PastPremiumPool: 'pastPremiumPool',
  StrategyFactory: 'strategyFactory',
  PoolListing: 'poolListing',
  TrancheFactory: 'trancheFactory',
};

const raw = readFileSync(MANIFEST, 'utf8');
const crlf = raw.includes('\r\n');
let text = raw.replace(/\r\n/g, '\n');
const missing = [];
text = text.replace(
  /(- kind: ethereum\n\s+name: (\w+)\n\s+network: [\w-]+\n\s+source:\n\s+address: ")(0x[0-9a-fA-F]+)("\n\s+abi: \w+\n\s+startBlock: )(\d+)/g,
  (m, a, name, _addr, b) => {
    const key = KEY[name];
    const value = key ? record[key] : undefined;
    if (!value) {
      missing.push(name);
      return m;
    }
    return a + value + b + startBlock;
  },
);
if (missing.length) {
  console.error(`no address in ${ACTIVE} for: ${missing.join(', ')}`);
  process.exit(1);
}
writeFileSync(MANIFEST, crlf ? text.replace(/\n/g, '\r\n') : text);
console.log(`subgraph.yaml points at ${ACTIVE} from block ${startBlock}`);

#!/usr/bin/env node
/**
 * Adds the StrategyFactory data source to subgraph.yaml once the factory is
 * deployed. Reads its address from contracts/deployments/84532-staging.json
 * (written by DeployStrategyFactory.s.sol) and takes the deploy block as an
 * argument, because the record does not keep blocks.
 *
 *   node scripts/add-strategy-factory.mjs <startBlock>
 *
 * Does nothing when the data source is already in the manifest. Until the
 * factory is deployed the manifest has only the StrategyVault template, which
 * no data source creates: the subgraph indexes no strategy, and says so.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MANIFEST = join(HERE, '..', 'subgraph.yaml');
const RECORD = join(HERE, '..', '..', 'contracts', 'deployments', '84532-staging.json');

const startBlock = Number(process.argv[2]);
if (!Number.isInteger(startBlock) || startBlock <= 0) {
  console.error('usage: node scripts/add-strategy-factory.mjs <startBlock>');
  process.exit(1);
}
const record = JSON.parse(readFileSync(RECORD, 'utf8'));
const address = record.strategyFactory;
if (typeof address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(address) || /^0x0{40}$/.test(address)) {
  console.error('strategyFactory is not in the deployment record: deploy it first (DeployStrategyFactory.s.sol)');
  process.exit(1);
}

const raw = readFileSync(MANIFEST, 'utf8');
const crlf = raw.includes('\r\n');
const text = raw.replace(/\r\n/g, '\n');
if (text.includes('name: StrategyFactory')) {
  console.log('StrategyFactory data source already present');
  process.exit(0);
}

const block = `  - kind: ethereum
    name: StrategyFactory
    network: base-sepolia
    source:
      address: "${address}"
      abi: StrategyFactory
      startBlock: ${startBlock}
    mapping:
      kind: ethereum/events
      apiVersion: 0.0.7
      language: wasm/assemblyscript
      entities:
        - Strategy
        - ProtocolEvent
      abis:
        - name: StrategyFactory
          file: ./abis/StrategyFactory.json
        - name: StrategyVault
          file: ./abis/StrategyVault.json
      eventHandlers:
        - event: StrategyCreated(indexed address,indexed address,indexed bytes32,string,string,(uint16,uint16,uint8,uint16,uint16,uint64,uint256,uint256,bytes32))
          handler: handleStrategyCreated
        - event: SimulationAttested(indexed address,indexed address,bytes32)
          handler: handleSimulationAttested
        - event: StrategyPublished(indexed address,bytes32)
          handler: handleStrategyPublished
      file: ./src/strategy-factory.ts

`;
const at = text.indexOf('\ntemplates:');
if (at === -1) {
  console.error('no templates: section in subgraph.yaml');
  process.exit(1);
}
const out = text.slice(0, at + 1) + block + text.slice(at + 1);
writeFileSync(MANIFEST, crlf ? out.replace(/\n/g, '\r\n') : out);
console.log(`StrategyFactory data source added at ${address}, start block ${startBlock}`);

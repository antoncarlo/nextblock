/**
 * The role grants the simulation roster still needs on Base Sepolia, as one batch for the
 * ProtocolTimelock (the only holder of DEFAULT_ADMIN that should act). Reads the chain,
 * lists what is missing, and prints the scheduleBatch and executeBatch calldata for the
 * Safe. Sends nothing.
 *
 *   node --experimental-strip-types src/bin/grant-plan.ts --map <keys.map.json> --deployment <84532-staging.json>
 */

import { readFileSync } from 'node:fs';
import { createPublicClient, encodeFunctionData, http, keccak256, parseAbi, toHex, type Address, type Hex } from 'viem';
import { baseSepolia } from 'viem/chains';

import { fromInvocation } from '../util/invocation.ts';
import { rosterFromMap, type KeyMap } from './roster-map.ts';

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${name}`);
}

const ROLES = parseAbi(['function hasRole(bytes32,address) view returns (bool)', 'function grantRole(bytes32,address)']);
const TIMELOCK = parseAbi([
  'function getMinDelay() view returns (uint256)',
  'function scheduleBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt, uint256 delay)',
  'function executeBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt)',
]);

async function main() {
  const rpc = arg('rpc', 'https://sepolia.base.org');
  const keyMap = JSON.parse(readFileSync(fromInvocation(arg('map')), 'utf8')) as KeyMap;
  const dep = JSON.parse(readFileSync(fromInvocation(arg('deployment')), 'utf8'));
  const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
  if ((await pub.getChainId()) !== 84_532) throw new Error('not Base Sepolia');
  const { roleOf } = rosterFromMap(keyMap);
  const payloads: Hex[] = [];
  for (const [address, role] of roleOf) {
    const hash = keccak256(toHex(role));
    const has = await pub.readContract({ address: dep.protocolRoles, abi: ROLES, functionName: 'hasRole', args: [hash, address] });
    if (has) continue;
    console.log(`missing: ${role} for ${address}`);
    payloads.push(encodeFunctionData({ abi: ROLES, functionName: 'grantRole', args: [hash, address as Address] }));
  }
  if (payloads.length === 0) {
    console.log('every role of the roster is granted');
    return;
  }
  const targets = payloads.map(() => dep.protocolRoles as Address);
  const values = payloads.map(() => 0n);
  const salt = keccak256(toHex(`sim-roles:${keyMap.mnemonicFingerprint}:${payloads.length}`));
  const delay = await pub.readContract({ address: dep.protocolTimelock, abi: TIMELOCK, functionName: 'getMinDelay' });
  const zero = `0x${'0'.repeat(64)}` as Hex;
  console.log(`\nSafe -> ProtocolTimelock ${dep.protocolTimelock}, then wait ${delay} s`);
  console.log('scheduleBatch:', encodeFunctionData({ abi: TIMELOCK, functionName: 'scheduleBatch', args: [targets, values, payloads, zero, salt, delay] }));
  console.log('executeBatch: ', encodeFunctionData({ abi: TIMELOCK, functionName: 'executeBatch', args: [targets, values, payloads, zero, salt] }));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

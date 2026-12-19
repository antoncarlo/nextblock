/**
 * Applies NextBlock's fee schedule (src/books/fees.ts, from the business plan) to the
 * simulation generation, and makes sure the fees can be paid:
 *
 * - the protocol's part of every premium is set to PROTOCOL_FEE_BPS (owner, setPremiumSplit),
 *   the syndicate's part is left as it is;
 * - the fee recipient of every strategy is screened (whitelist and a year of KYC): a
 *   strategy mints its fees only to an address that may hold its shares, and skips them
 *   silently otherwise, keeping the clock where it is, so nothing is lost;
 * - every strategy then books the fees it owes (accrueFees).
 *
 * Vault management fees are fixed when a vault is created: the vaults the simulation
 * creates from now on carry VAULT_MANAGEMENT_FEE_BPS; existing vaults keep their own.
 *
 *   node --experimental-strip-types src/bin/apply-fees.ts --map <keys.map.json> --secret <.sim-keys.json> \
 *     --deployment <84532-sim.json> --state <seed-live-*.json>
 *
 * Every step reads the chain first and is skipped when already done: it can run every hour.
 *
 * Author: Anton Carlo Santoro
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, type Abi, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

import { fromInvocation } from '../util/invocation.ts';
import { loadSimKeys } from '../adapters/staging.ts';
import { decodeRevert } from '../adapters/anvil.ts';
import { PROTOCOL_FEE_BPS } from '../books/fees.ts';

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  throw new Error(`missing --${name}`);
}
const keyMap = JSON.parse(readFileSync(fromInvocation(arg('map')), 'utf8')) as { accounts: { id: string; address: Address }[] };
const dep = JSON.parse(readFileSync(fromInvocation(arg('deployment')), 'utf8'));
const state = JSON.parse(readFileSync(fromInvocation(arg('state')), 'utf8')) as { strategies?: Record<string, Address> };
const rpc = process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org';
const who = (id: string) => keyMap.accounts.find((a) => a.id === id)!.address;
const ID = { owner: who('safe-signer-2'), kyc: who('kyc-operator') };

const A = {
  distributor: parseAbi(['function protocolFeeBps() view returns (uint256)', 'function underwritingFeeBps() view returns (uint256)', 'function setPremiumSplit(uint256,uint256)']),
  compliance: parseAbi(['function canReceive(address) view returns (bool)', 'function whitelisted(address) view returns (bool)', 'function setWhitelist(address,bool)', 'function setKycExpiry(address,uint64)']),
  strategy: parseAbi(['function feeRecipient() view returns (address)', 'function accrueFees()', 'function status() view returns (uint8)']),
};
const LIVE = 2; // StrategyVault.Status.Live

const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc, { retryCount: 6, retryDelay: 800 }) });
const keys = loadSimKeys(fromInvocation(arg('secret')));
const keyOf = new Map(keys.map((k) => [privateKeyToAccount(k).address.toLowerCase(), k] as const));
const wallet = (a: Address) => createWalletClient({ account: privateKeyToAccount(keyOf.get(a.toLowerCase())!), chain: baseSepolia, transport: http(rpc) });

async function send(from: Address, address: Address, abi: Abi, functionName: string, args: readonly unknown[], label: string) {
  let gas: bigint;
  try {
    await pub.simulateContract({ account: from, address, abi, functionName, args } as never);
    gas = (await pub.estimateContractGas({ account: from, address, abi, functionName, args } as never)) * 2n;
  } catch (e) {
    throw new Error(`${label}: refused before sending: ${decodeRevert(e)}`);
  }
  const hash = await wallet(from).writeContract({ address, abi, functionName, args, gas } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label}: reverted on chain (${hash})`);
  console.log(`  ok  ${label}  ${hash}`);
}

async function main() {
  if ((await pub.getChainId()) !== 84_532) throw new Error('not Base Sepolia');
  const now = (await pub.getBlock()).timestamp;

  // 1. The protocol's part of every premium.
  const [proto, uw] = await Promise.all([
    pub.readContract({ address: dep.premiumDistributor, abi: A.distributor, functionName: 'protocolFeeBps' }),
    pub.readContract({ address: dep.premiumDistributor, abi: A.distributor, functionName: 'underwritingFeeBps' }),
  ]);
  if (proto !== PROTOCOL_FEE_BPS) {
    await send(ID.owner, dep.premiumDistributor, A.distributor, 'setPremiumSplit', [PROTOCOL_FEE_BPS, uw], `protocol fee ${proto} -> ${PROTOCOL_FEE_BPS} bps`);
  } else {
    console.log(`  --  protocol fee already ${proto} bps`);
  }

  // 2. Every strategy's fee recipient may hold its shares, then the fees are booked.
  for (const [id, s] of Object.entries(state.strategies ?? {})) {
    const fr = await pub.readContract({ address: s, abi: A.strategy, functionName: 'feeRecipient' });
    if (!(await pub.readContract({ address: dep.complianceRegistry, abi: A.compliance, functionName: 'canReceive', args: [fr] }))) {
      if (!(await pub.readContract({ address: dep.complianceRegistry, abi: A.compliance, functionName: 'whitelisted', args: [fr] }))) {
        await send(ID.kyc, dep.complianceRegistry, A.compliance, 'setWhitelist', [fr, true], `whitelist fee recipient of ${id}`);
      }
      await send(ID.kyc, dep.complianceRegistry, A.compliance, 'setKycExpiry', [fr, now + 365n * 86_400n], `KYC expiry fee recipient of ${id}`);
    }
    if ((await pub.readContract({ address: s, abi: A.strategy, functionName: 'status' })) === LIVE) {
      await send(ID.owner, s, A.strategy, 'accrueFees', [], `fees of ${id}`);
    }
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

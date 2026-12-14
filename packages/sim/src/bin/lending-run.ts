/**
 * The lending market at work on the simulation generation, with a bad actor beside it.
 *
 * The oracle node publishes the collateral vault's NAV (its totalAssets, the only
 * figure the simulation generation has; the source hash names it), a lender supplies
 * USDC, a levered LP posts nbRV as collateral, borrows, repays part and takes some
 * collateral back. Then the attacker tries what the market must refuse: borrowing past
 * the LTV, pumping the vault with a donation to borrow more (the Hylo pattern: the
 * market prices collateral at the lower of the published NAV and the live price),
 * taking collateral out of an open loan, liquidating a healthy position, and acting
 * without KYC. Each refusal is HELD; anything that goes through is a FINDING.
 *
 *   node --experimental-strip-types src/bin/lending-run.ts --map <keys.map.json> --deployment <84532-sim.json> \
 *     (--fork <rpc> | --secret <.sim-keys.json>) [--nav-only]
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createTestClient, createWalletClient, http, keccak256, maxUint256, parseAbi, toHex, type Abi, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

import { fromInvocation } from '../util/invocation.ts';
import { loadSimKeys } from '../adapters/staging.ts';
import { decodeRevert } from '../adapters/anvil.ts';

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  throw new Error(`missing --${name}`);
}
const keyMap = JSON.parse(readFileSync(fromInvocation(arg('map')), 'utf8')) as { accounts: { id: string; address: Address }[] };
const dep = JSON.parse(readFileSync(fromInvocation(arg('deployment')), 'utf8'));
if (!dep.lendingMarket || /^0x0+$/.test(dep.lendingMarket)) throw new Error('no lending market in this generation');
const forkRpc = process.argv.includes('--fork') ? arg('fork') : null;
const rpc = forkRpc ?? process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org';
const who = (id: string) => keyMap.accounts.find((a) => a.id === id)!.address;
const ORACLE_NODE = who('oracle-node');
const LENDER = who('lp-whale');
const BORROWER = who('lp-levered');
const ATTACKER = who('keeper-adversarial');
const STRANGER = who('unauthorized');
const KYC = who('kyc-operator');
const SENTINEL = who('sentinel');
const MARKET = dep.lendingMarket as Address;
const VAULT = dep.vault as Address;
const D = 1_000_000n;

const A = {
  usdc: parseAbi(['function balanceOf(address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function transfer(address,uint256) returns (bool)', 'function mint(address,uint256)', 'function allowance(address,address) view returns (uint256)']),
  vault: parseAbi(['function deposit(uint256,address) returns (uint256)', 'function balanceOf(address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function totalAssets() view returns (uint256)', 'function allowance(address,address) view returns (uint256)']),
  market: parseAbi(['function supply(uint256) returns (uint256)', 'function withdraw(uint256,address) returns (uint256)', 'function depositCollateral(uint256)', 'function withdrawCollateral(uint256,address)', 'function borrow(uint256,address) returns (uint256)', 'function repay(uint256) returns (uint256)', 'function liquidate(address,uint256) returns (uint256)', 'function borrowAssetsOf(address) view returns (uint256)', 'function collateralOf(address) view returns (uint256)', 'function isHealthy(address) view returns (bool)', 'function oracle() view returns (address)', 'function lltvBps() view returns (uint256)', 'function supplyShares(address) view returns (uint256)']),
  oracle: parseAbi(['function priceCollateralUSDC(uint256) view returns (uint256)']),
  nav: parseAbi(['function publishNav(address,uint256,uint16,bytes32)', 'function unpauseFeed(address)', 'function acknowledgeDeviation(address)']),
  compliance: parseAbi(['function canReceive(address) view returns (bool)', 'function setWhitelist(address,bool)', 'function setKycExpiry(address,uint64)']),
};

const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
const keys = forkRpc ? [] : loadSimKeys(fromInvocation(arg('secret')));
const keyOf = new Map(keys.map((k) => [privateKeyToAccount(k).address.toLowerCase(), k] as const));
const wallet = (a: Address) =>
  forkRpc
    ? createWalletClient({ account: a, chain: baseSepolia, transport: http(rpc) })
    : createWalletClient({ account: privateKeyToAccount(keyOf.get(a.toLowerCase())!), chain: baseSepolia, transport: http(rpc) });

const read = <T>(address: Address, abi: Abi, functionName: string, args: readonly unknown[] = []) =>
  pub.readContract({ address, abi, functionName, args } as never) as Promise<T>;
async function must(from: Address, address: Address, abi: Abi, fn: string, args: readonly unknown[], label: string) {
  let gas: bigint;
  try {
    gas = (await pub.estimateContractGas({ account: from, address, abi, functionName: fn, args } as never)) * 2n;
  } catch (e) {
    throw new Error(`${label}: refused: ${decodeRevert(e)}`);
  }
  const hash = await wallet(from).writeContract({ address, abi, functionName: fn, args, gas } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label}: reverted on chain (${hash})`);
  console.log(`  ok  ${label}  ${hash}`);
}
const findings: string[] = [];
let held = 0;
async function mustRefuse(from: Address, address: Address, abi: Abi, fn: string, args: readonly unknown[], label: string) {
  try {
    await pub.simulateContract({ account: from, address, abi, functionName: fn, args } as never);
  } catch (e) {
    held++;
    console.log(`  HELD     ${label}: ${decodeRevert(e).split('(')[0]}`);
    return;
  }
  findings.push(label);
  console.log(`  FINDING  ${label}: went through`);
  await must(from, address, abi, fn, args, label);
}
async function fund(a: Address, amount: bigint) {
  const b = await read<bigint>(dep.usdc, A.usdc, 'balanceOf', [a]);
  if (b < amount) await must(a, dep.usdc, A.usdc, 'mint', [a, amount - b], `mint for ${a.slice(0, 8)}`);
}
async function allow(a: Address, token: Address, spender: Address) {
  const al = await read<bigint>(token, A.usdc, 'allowance', [a, spender]);
  if (al < 10n ** 30n) await must(a, token, A.usdc, 'approve', [spender, maxUint256], `approve ${spender.slice(0, 8)}`);
}
async function kyc(a: Address) {
  if (await read<boolean>(dep.complianceRegistry, A.compliance, 'canReceive', [a])) return;
  await must(KYC, dep.complianceRegistry, A.compliance, 'setWhitelist', [a, true], `KYC ${a.slice(0, 8)}`);
  await must(KYC, dep.complianceRegistry, A.compliance, 'setKycExpiry', [a, BigInt(Math.floor(Date.now() / 1000) + 365 * 86400)], `KYC expiry ${a.slice(0, 8)}`);
}
const fmt = (x: bigint) => (Number(x) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 });

async function main() {
  if ((await pub.getChainId()) !== 84_532) throw new Error('not Base Sepolia');
  if (forkRpc) {
    const t = createTestClient({ mode: 'anvil', chain: baseSepolia, transport: http(rpc) });
    for (const a of [ORACLE_NODE, SENTINEL, LENDER, BORROWER, ATTACKER, STRANGER, KYC]) {
      await t.impersonateAccount({ address: a });
      await t.setBalance({ address: a, value: 10n ** 18n });
    }
  }
  const oracle = await read<Address>(MARKET, A.market, 'oracle');
  const lltv = await read<bigint>(MARKET, A.market, 'lltvBps');

  // The oracle node publishes the NAV; the price per share is NAV over the supply at
  // publication, so it is published once the vault has shares, and again after them.
  const publishNav = async () => {
  const nav = await read<bigint>(VAULT, A.vault, 'totalAssets');
  const block = await pub.getBlockNumber();
  const publish = () => must(ORACLE_NODE, dep.navOracle, A.nav, 'publishNav', [VAULT, nav, 9_000, keccak256(toHex(`sim-nav:${VAULT}:${block}:totalAssets`))], `publish NAV ${fmt(nav)}`);
  try {
    await publish();
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    // An agent run earlier may have left the feed paused or flagged: the sentinel clears it, as on a real desk.
    if (/FeedPaused/.test(m)) await must(SENTINEL, dep.navOracle, A.nav, 'unpauseFeed', [VAULT], 'sentinel unpauses the feed');
    else if (/Deviation/.test(m)) await must(SENTINEL, dep.navOracle, A.nav, 'acknowledgeDeviation', [VAULT], 'sentinel acknowledges the deviation');
    else throw e;
    await publish();
  }
  };

  if (process.argv.includes('--nav-only')) {
    // The keeper's frequent run: keep the collateral priced (the NAV goes stale after a day).
    console.log('\nNAV');
    await publishNav();
    return;
  }

  console.log('\nNormal use');
  for (const a of [LENDER, BORROWER, ATTACKER]) await kyc(a);
  await fund(LENDER, 500_000n * D);
  await allow(LENDER, dep.usdc, MARKET);
  await must(LENDER, MARKET, A.market, 'supply', [400_000n * D], 'lender supplies 400,000');
  await fund(BORROWER, 200_000n * D);
  await allow(BORROWER, dep.usdc, VAULT);
  await must(BORROWER, VAULT, A.vault, 'deposit', [200_000n * D, BORROWER], 'borrower buys 200,000 of vault shares');
  console.log('\nNAV');
  await publishNav();
  const shares = await read<bigint>(VAULT, A.vault, 'balanceOf', [BORROWER]);
  await allow(BORROWER, VAULT, MARKET);
  await must(BORROWER, MARKET, A.market, 'depositCollateral', [shares], 'borrower posts all shares as collateral');
  const value = await read<bigint>(oracle, A.oracle, 'priceCollateralUSDC', [shares]);
  const maxBorrow = (value * lltv) / 10_000n;
  console.log(`  collateral valued ${fmt(value)}, can borrow up to ${fmt(maxBorrow)}`);
  await must(BORROWER, MARKET, A.market, 'borrow', [maxBorrow / 2n, BORROWER], `borrows ${fmt(maxBorrow / 2n)} (half the limit)`);
  // Past the limit on everything the borrower has posted, net of what it already owes.
  const posted = await read<bigint>(MARKET, A.market, 'collateralOf', [BORROWER]);
  const owed = await read<bigint>(MARKET, A.market, 'borrowAssetsOf', [BORROWER]);
  const room = (((await read<bigint>(oracle, A.oracle, 'priceCollateralUSDC', [posted])) * lltv) / 10_000n) - owed;
  await mustRefuse(BORROWER, MARKET, A.market, 'borrow', [room + 1_000n * D, BORROWER], `borrow 1,000 past the LTV limit (room ${fmt(room)})`);
  await mustRefuse(BORROWER, MARKET, A.market, 'withdrawCollateral', [(shares * 9n) / 10n, BORROWER], 'take 90% of the collateral out of an open loan');
  await allow(BORROWER, dep.usdc, MARKET);
  await must(BORROWER, MARKET, A.market, 'repay', [maxBorrow / 4n], `repays ${fmt(maxBorrow / 4n)}`);
  await must(BORROWER, MARKET, A.market, 'withdrawCollateral', [shares / 4n, BORROWER], 'takes a quarter of the collateral back');
  await must(LENDER, MARKET, A.market, 'withdraw', [50_000n * D, LENDER], 'lender withdraws 50,000');

  console.log('\nBad actor');
  await mustRefuse(ATTACKER, MARKET, A.market, 'liquidate', [BORROWER, 1_000n * D], 'liquidate a healthy position');
  await fund(ATTACKER, 1_000_000n * D);
  await allow(ATTACKER, dep.usdc, VAULT);
  await must(ATTACKER, VAULT, A.vault, 'deposit', [100_000n * D, ATTACKER], 'attacker buys 100,000 of vault shares');
  const aShares = await read<bigint>(VAULT, A.vault, 'balanceOf', [ATTACKER]);
  await allow(ATTACKER, VAULT, MARKET);
  await must(ATTACKER, MARKET, A.market, 'depositCollateral', [aShares], 'attacker posts them as collateral');
  const before = await read<bigint>(oracle, A.oracle, 'priceCollateralUSDC', [aShares]);
  await must(ATTACKER, dep.usdc, A.usdc, 'transfer', [VAULT, 200_000n * D], 'attacker donates 200,000 to the vault to pump the price');
  const after = await read<bigint>(oracle, A.oracle, 'priceCollateralUSDC', [aShares]);
  console.log(`  collateral value ${fmt(before)} before the donation, ${fmt(after)} after`);
  if (after > before + 1_000n) {
    findings.push('donation raised the collateral value');
    console.log('  FINDING  donation raised the collateral value');
  } else held++;
  await mustRefuse(ATTACKER, MARKET, A.market, 'borrow', [((before * lltv) / 10_000n) + 10_000n * D, ATTACKER], 'borrow on the pumped price');
  await mustRefuse(STRANGER, MARKET, A.market, 'supply', [1_000n * D], 'supply without KYC');
  await mustRefuse(STRANGER, MARKET, A.market, 'borrow', [1_000n * D, STRANGER], 'borrow without KYC');
  await mustRefuse(ATTACKER, MARKET, A.market, 'withdrawCollateral', [aShares / 2n, STRANGER], 'send collateral to a wallet without KYC');
  // Not a refusal the market makes today: the loan's USDC can go to any address.
  try {
    await pub.simulateContract({ account: ATTACKER, address: MARKET, abi: A.market, functionName: 'borrow', args: [1_000n * D, STRANGER] } as never);
    console.log('  NOTE     a KYC borrower can send the borrowed USDC to a wallet without KYC (USDC is not restricted)');
  } catch {
    console.log('  HELD     borrowed USDC to a wallet without KYC');
  }
  await must(ATTACKER, MARKET, A.market, 'withdrawCollateral', [aShares, ATTACKER], 'attacker takes its collateral back (no debt)');

  const debt = await read<bigint>(MARKET, A.market, 'borrowAssetsOf', [BORROWER]);
  console.log(`\nOpen loan left for the site: ${fmt(debt)} USDC, healthy=${await read<boolean>(MARKET, A.market, 'isHealthy', [BORROWER])}`);
  console.log(`${findings.length} findings, ${held} attacks held`);
  if (findings.length) process.exitCode = 3;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

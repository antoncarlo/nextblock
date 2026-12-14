/**
 * Claims on the simulation generation, from the historical events of the test
 * portfolios (portafogli-test/RIEPILOGO.md). A tranche that the event triggered gets a
 * claim; a tranche it did not trigger gets one too, filed by a cedant who should not
 * have filed it, and the protocol must stop it.
 *
 *  - V07B flight cancellations, 2020 index over the 4.0 trigger: parametric, the whole line.
 *  - V06B Baltimore bridge 2024, updated estimate: claimed in full, the assessment
 *    recommends half (the tranche lost 44% in the replay), the committee approves half.
 *  - V03 surety 2016: a contractor default, a tenth of the line, assessed and approved.
 *  - V04C Italy 2023: index 4.8 under the 6.0 trigger, claimed anyway. The assessment
 *    flags it, the claim freezes, the sentinel disputes it, the committee upholds the
 *    dispute: rejected.
 *
 * Claims wait their windows (a day parametric, three days otherwise), so each run
 * advances every claim as far as the chain lets it and records where it is; the
 * scheduled runs finish them.
 *
 *   node --experimental-strip-types src/bin/claims-run.ts --map <keys.map.json> --deployment <84532-sim.json> \
 *     --state <seed-live-*.json> --claims <claims-state.json> (--fork <rpc> | --secret <.sim-keys.json>)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, createTestClient, createWalletClient, http, keccak256, parseAbi, toHex, type Abi, type Address } from 'viem';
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
const seed = JSON.parse(readFileSync(fromInvocation(arg('state')), 'utf8')) as { books: Record<string, { vault: Address; pid: string }> };
const claimsPath = fromInvocation(arg('claims'));
const forkRpc = process.argv.includes('--fork') ? arg('fork') : null;
const rpc = forkRpc ?? process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org';
const who = (id: string) => keyMap.accounts.find((a) => a.id === id)!.address;
const OWNER = who('safe-signer-2');
const ORACLE_NODE = who('oracle-node');
const COMMITTEE = who('committee');
const SENTINEL = who('sentinel');

type Kind = 'PARAMETRIC' | 'NON_PARAMETRIC';
interface Plan {
  key: string;
  book: string;
  kind: Kind;
  /** Share of the vault's line claimed, in basis points. */
  claimBps: number;
  /** What the assessment recommends: approve a share of the claim, or reject. */
  assess?: { recommendation: 'APPROVE' | 'REJECT'; amountBps: number; anomalyBps: number };
  /** What the committee does. */
  decide: { approveBps: number } | { reject: true };
  evidence: string;
}
const PLANS: Plan[] = [
  { key: 'V07B-cancellations-2020', book: 'V07B', kind: 'PARAMETRIC', claimBps: 10_000, decide: { approveBps: 10_000 }, evidence: 'V07 flight cancellations 2020: index over the 4.0 trigger of tranche B' },
  { key: 'V06B-baltimore-2024', book: 'V06B', kind: 'NON_PARAMETRIC', claimBps: 10_000, assess: { recommendation: 'APPROVE', amountBps: 5_000, anomalyBps: 500 }, decide: { approveBps: 5_000 }, evidence: 'V06 Baltimore bridge 2024, updated estimate over the 2.0 trigger of tranche B' },
  { key: 'V03-surety-default-2016', book: 'V03', kind: 'NON_PARAMETRIC', claimBps: 1_000, assess: { recommendation: 'APPROVE', amountBps: 10_000, anomalyBps: 300 }, decide: { approveBps: 10_000 }, evidence: 'V03 surety 2016: default of a bonded contractor in the layer' },
  { key: 'V04C-italy-2023-not-triggered', book: 'V04C', kind: 'NON_PARAMETRIC', claimBps: 10_000, assess: { recommendation: 'REJECT', amountBps: 0, anomalyBps: 9_500 }, decide: { reject: true }, evidence: 'V04 Italy 2023: index 4.8, under the 6.0 trigger of tranche C' },
];

const A = {
  claims: parseAbi([
    'function submitClaim(address,uint256,uint256,uint8,bytes32,uint64) returns (uint256)',
    'function attachAssessment(uint256)',
    'function disputeClaim(uint256,string)',
    'function resolveDispute(uint256,bool)',
    'function approveClaim(uint256,uint256)',
    'function executeClaim(uint256)',
    'function getClaimCount() view returns (uint256)',
    'function parametricEligible(uint256) view returns (bool)',
    'function setParametricEligible(uint256,bool)',
    'function getClaim(uint256) view returns ((uint256 claimId, uint256 portfolioId, address vault, address claimant, uint256 requestedAmount, uint256 approvedAmount, uint8 claimType, uint8 status, bytes32 evidenceHash, uint64 submittedAt, uint64 challengeDeadline, bool frozen, uint256 receiptId))',
  ]),
  ai: parseAbi(['function publishAssessment(uint256,uint16,uint16,uint16,uint8,uint256,bytes32)', 'function hasAssessment(uint256) view returns (bool)']),
  vault: parseAbi(['function portfolioAllocation(uint256) view returns (uint256)']),
  registry: parseAbi(['function getPortfolio(uint256) view returns ((uint256 portfolioId, address cedant, string name, string metadataURI, bytes32 documentHash, string lineOfBusiness, string jurisdiction, uint8 structureType, uint256 coverageLimit, uint256 cededPremium, uint16 expectedLossBps, uint64 inceptionTime, uint64 expiryTime, uint8 status, uint64 submittedAt, uint64 updatedAt))']),
};
const STATUS = ['SUBMITTED', 'ASSESSED', 'DISPUTED', 'APPROVED', 'PAID', 'REJECTED'];

const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
const keys = forkRpc ? [] : loadSimKeys(fromInvocation(arg('secret')));
const keyOf = new Map(keys.map((k) => [privateKeyToAccount(k).address.toLowerCase(), k] as const));
const wallet = (a: Address) =>
  forkRpc
    ? createWalletClient({ account: a, chain: baseSepolia, transport: http(rpc) })
    : createWalletClient({ account: privateKeyToAccount(keyOf.get(a.toLowerCase())!), chain: baseSepolia, transport: http(rpc) });
const read = <T>(address: Address, abi: Abi, functionName: string, args: readonly unknown[] = []) =>
  pub.readContract({ address, abi, functionName, args } as never) as Promise<T>;
async function send(from: Address, address: Address, abi: Abi, fn: string, args: readonly unknown[], label: string) {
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
  return r;
}
const fmt = (x: bigint) => (Number(x) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 });

async function main() {
  if ((await pub.getChainId()) !== 84_532) throw new Error('not Base Sepolia');
  const state: Record<string, { claimId: string }> = existsSync(claimsPath) ? JSON.parse(readFileSync(claimsPath, 'utf8')) : {};
  const save = () => writeFileSync(claimsPath, JSON.stringify(state, null, 2));
  if (forkRpc) {
    const t = createTestClient({ mode: 'anvil', chain: baseSepolia, transport: http(rpc) });
    const cedants = keyMap.accounts.filter((a) => a.id.startsWith('cedant-')).map((a) => a.address);
    for (const a of [OWNER, ORACLE_NODE, COMMITTEE, SENTINEL, ...cedants]) {
      await t.impersonateAccount({ address: a });
      await t.setBalance({ address: a, value: 10n ** 18n });
    }
  }
  const now = (await pub.getBlock()).timestamp;

  for (const p of PLANS) {
    const b = seed.books[p.book];
    if (!b) { console.log(`\n${p.key}: no such book`); continue; }
    const pid = BigInt(b.pid);
    console.log(`\n${p.key}`);
    try {
      if (!state[p.key]) {
        const pf = await read<{ cedant: Address }>(dep.portfolioRegistry, A.registry, 'getPortfolio', [pid]);
        if (p.kind === 'PARAMETRIC' && !(await read<boolean>(dep.claimManager, A.claims, 'parametricEligible', [pid]))) {
          await send(OWNER, dep.claimManager, A.claims, 'setParametricEligible', [pid, true], 'governance grants the parametric path');
        }
        const line = await read<bigint>(b.vault, A.vault, 'portfolioAllocation', [pid]);
        const amount = (line * BigInt(p.claimBps)) / 10_000n;
        const id = await read<bigint>(dep.claimManager, A.claims, 'getClaimCount');
        await send(pf.cedant, dep.claimManager, A.claims, 'submitClaim', [b.vault, pid, amount, p.kind === 'PARAMETRIC' ? 1 : 0, keccak256(toHex(p.evidence)), now - 300n], `cedant files ${fmt(amount)} (line ${fmt(line)})`);
        // Ids are sequential; the count read just before is this claim's id unless another landed between.
        const c = await read<{ submittedAt: bigint; vault: Address; portfolioId: bigint }>(dep.claimManager, A.claims, 'getClaim', [id]);
        if (c.vault.toLowerCase() !== b.vault.toLowerCase() || c.portfolioId !== pid) throw new Error('claim id race: another claim landed first');
        state[p.key] = { claimId: id.toString() };
        save();
      }
      const id = BigInt(state[p.key]!.claimId);
      let c = await read<{ status: number; frozen: boolean; requestedAmount: bigint; challengeDeadline: bigint }>(dep.claimManager, A.claims, 'getClaim', [id]);
      console.log(`  claim ${id}: ${STATUS[c.status]}${c.frozen ? ', frozen' : ''}, window ends ${new Date(Number(c.challengeDeadline) * 1000).toISOString()}`);

      if (c.status === 0 && p.assess) {
        if (!(await read<boolean>(dep.aiAssessor, A.ai, 'hasAssessment', [id]))) {
          const rec = p.assess.recommendation === 'APPROVE' ? 1 : 2;
          await send(ORACLE_NODE, dep.aiAssessor, A.ai, 'publishAssessment', [id, p.assess.recommendation === 'APPROVE' ? 8_000 : 1_500, p.assess.anomalyBps, 8_500, rec, (c.requestedAmount * BigInt(p.assess.amountBps)) / 10_000n, keccak256(toHex(`sim-assessment:${p.key}`))], `assessment: ${p.assess.recommendation.toLowerCase()} ${p.assess.amountBps / 100}%`);
        }
        await send(ORACLE_NODE, dep.claimManager, A.claims, 'attachAssessment', [id], 'assessment attached');
        c = await read(dep.claimManager, A.claims, 'getClaim', [id]);
      }
      if ('reject' in p.decide) {
        if (c.status === 0 || c.status === 1) await send(SENTINEL, dep.claimManager, A.claims, 'disputeClaim', [id, 'index under the trigger: the tranche was not hit'], 'sentinel disputes');
        c = await read(dep.claimManager, A.claims, 'getClaim', [id]);
        if (c.status === 2) await send(COMMITTEE, dep.claimManager, A.claims, 'resolveDispute', [id, true], 'committee upholds the dispute: rejected');
      } else {
        if ((c.status === 0 || c.status === 1) && now > c.challengeDeadline) {
          const approve = (c.requestedAmount * BigInt(p.decide.approveBps)) / 10_000n;
          await send(COMMITTEE, dep.claimManager, A.claims, 'approveClaim', [id, approve], `committee approves ${fmt(approve)}`);
          c = await read(dep.claimManager, A.claims, 'getClaim', [id]);
        }
        if (c.status === 3) await send(COMMITTEE, dep.claimManager, A.claims, 'executeClaim', [id], 'claim paid to the cedant');
      }
      c = await read(dep.claimManager, A.claims, 'getClaim', [id]);
      console.log(`  now ${STATUS[c.status]}${c.frozen ? ', frozen' : ''}`);
    } catch (e) {
      console.log(`  stopped: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
    }
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

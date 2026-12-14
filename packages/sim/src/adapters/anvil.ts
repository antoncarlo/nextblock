import { createPublicClient, createWalletClient, decodeErrorResult, http, parseAbi, type Abi, type Address, type Hex } from 'viem';
import { readFileSync } from 'node:fs';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';

import type { ChainClient } from '../runner.ts';
import type { PlannedAction, ProtocolState } from '../agents/types.ts';
import { encodeAction, type EncodeContext } from '../abi/encode.ts';
import type { Addresses } from '../agents/roster.ts';

/**
 * The chain adapter, kept in its own file and out of the run loop.
 *
 * The loop takes a `ChainClient` interface rather than importing viem, so the
 * orchestration — how an unexpected success becomes a finding, how a shadow
 * divergence is graded — can be tested with no node at all. This file is where
 * that interface meets a real chain, and it is deliberately thin: everything
 * here is translation, so a bug in it looks like a connection problem rather
 * than a false finding about the protocol.
 *
 * Anvil's accounts are used at this level. They are published test keys, fixed
 * by the tool and identical on every machine — they are not secrets, and
 * treating them as such would be theatre. Real keys enter only at staging, and
 * they enter through `loadKey` from the environment.
 */

/** Every custom error of the protocol, generated from the build (scripts/gen-errors.mjs). */
const ERRORS = JSON.parse(readFileSync(new URL('../abi/errors.json', import.meta.url), 'utf8')) as Abi;

/**
 * The name of the error a reverted call returned, with its arguments, so a finding reads
 * "Strategy__WrongStatus(0)" and an expectation can be checked against the name. Falls
 * back to the raw message when the data is not a known error.
 */
export function decodeRevert(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  let data: Hex | undefined;
  let cur: unknown = e;
  for (let i = 0; i < 6 && cur && typeof cur === 'object'; i++) {
    const d = (cur as { data?: unknown }).data;
    if (typeof d === 'string' && d.startsWith('0x')) data = d as Hex;
    else if (d && typeof d === 'object' && typeof (d as { data?: unknown }).data === 'string') data = (d as { data: Hex }).data;
    if (data) break;
    cur = (cur as { cause?: unknown }).cause;
  }
  if (!data) {
    const m = raw.match(/0x[0-9a-fA-F]{8}[0-9a-fA-F]*/);
    if (m) data = m[0] as Hex;
  }
  if (data) {
    try {
      const d = decodeErrorResult({ abi: ERRORS, data });
      return `${d.errorName}(${(d.args ?? []).map(String).join(', ')})`;
    } catch {
      /* not a protocol error: keep the message */
    }
  }
  return raw;
}

/** Anvil's deterministic accounts. Public by design; documented by Foundry. */
export const ANVIL_KEYS = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
  '0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e',
  '0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356',
  '0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97',
  '0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6',
  '0xf214f2b2cd398c806f84e317254e0f0b801d0643303237d97a22a48e01628897',
  '0x701b615bbdfb9de65240bc28bd21bbc0d996645a3dd57e7b12bc2bdf6f192c82',
] as const;

export interface Deployment {
  /** StrategyFactory, when deployed. */
  strategyFactory?: Address;
  /** PremiumDistributor, to know which books route premium to a vault. */
  premiumDistributor?: Address;
  vault: Address;
  vaultAllocator: Address;
  claimManager: Address;
  complianceRegistry: Address;
  portfolioRegistry: Address;
  navOracle: Address;
  vaultFactory: Address;
  mockUSDC: Address;
}

const VAULT_ABI = parseAbi([
  'function totalAssets() view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function getVaultInfo() view returns (string,address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256)',
  'function getAllocatedPortfolios() view returns (uint256[])',
]);

const PORTFOLIOS_ABI = parseAbi([
  'function nextPortfolioId() view returns (uint256)',
  'function getPortfolio(uint256) view returns ((uint256,address,string,string,bytes32,string,string,uint8,uint256,uint256,uint16,uint64,uint64,uint8,uint64,uint64))',
]);

const CLAIMS_ABI = parseAbi([
  'function getClaimCount() view returns (uint256)',
  'function getClaim(uint256) view returns ((uint256,uint256,address,address,uint256,uint256,uint8,uint8,bytes32,uint64,uint64,bool,uint256))',
]);

const STRATEGY_FACTORY_ABI = parseAbi(['function getStrategies() view returns (address[])']);
const STRATEGY_ABI = parseAbi(['function status() view returns (uint8)', 'function syndicate() view returns (address)']);

const USDC_ABI = parseAbi(['function balanceOf(address) view returns (uint256)']);
const SHARES_ABI = parseAbi(['function balanceOf(address) view returns (uint256)']);
const ELIGIBLE_ABI = parseAbi(['function canReceive(address) view returns (bool)']);
const NAV_ABI = parseAbi([
  'function vaultFeedPaused(address) view returns (bool)',
  'function vaultAnomalyFlagged(address) view returns (bool)',
]);
const UNDERWRITES_ABI = parseAbi(['function underwrites(uint256) view returns (bool)']);
const DISTRIBUTOR_ABI = parseAbi([
  'function portfolioVault(uint256) view returns (address)',
  'function premiumOwed(uint256) view returns (uint256)',
]);

/**
 * Builds a client against a local node.
 *
 * The chain guard runs inside `runScenario`, so nothing here needs to repeat
 * it — but this function is also where somebody would first be tempted to
 * point the harness at a real RPC, which is exactly why the guard is not
 * optional and not here.
 */
/**
 * The chain the client signs and reads against. Passed in rather than hardcoded
 * so the same client serves both Anvil and Base Sepolia — the orchestration is
 * identical, only the chain and the keys differ, and the keys are the one thing
 * that must never be baked into the code.
 */
export interface ClientOptions {
  keys: readonly `0x${string}`[];
  chain: Parameters<typeof createPublicClient>[0]['chain'];
  /**
   * Addresses the node signs for without a key (anvil_impersonateAccount on a fork).
   * Only for a local fork: a public node refuses unsigned transactions.
   */
  impersonate?: readonly Address[];
  /** Addresses whose vault shares are read into the state, so LPs redeem what they hold. */
  holders?: readonly Address[];
  /**
   * Gas margin over the node's estimate, in percent (130 = +30%). A deposit estimated on
   * the last block can need more in the next one (finding SIM-01: the share-time ledger
   * writes a point when the second changes), so a sane wallet adds a margin. Without one
   * the run reports those transactions as OUT_OF_GAS.
   */
  gasMarginPct?: number;
}

/**
 * The chain-agnostic client. Anvil and staging both go through here; the only
 * difference is the key set and the chain, both supplied by the caller.
 */
export function makeChainClient(
  rpcUrl: string,
  dep: Deployment,
  addr: Addresses,
  lpTarget: Address,
  opts: ClientOptions,
): ChainClient {
  const publicClient = createPublicClient({ chain: opts.chain, transport: http(rpcUrl) });

  let salt = 0n;
  const wallets = new Map<Address, ReturnType<typeof createWalletClient>>();
  for (const key of opts.keys) {
    const account = privateKeyToAccount(key);
    wallets.set(
      account.address,
      createWalletClient({ account, chain: opts.chain, transport: http(rpcUrl) }),
    );
  }
  for (const address of opts.impersonate ?? []) {
    wallets.set(address, createWalletClient({ account: address, chain: opts.chain, transport: http(rpcUrl) }));
  }

  return {
    async getChainId() {
      return publicClient.getChainId();
    },

    async readState(): Promise<ProtocolState> {
      const block = await publicClient.getBlock();

      const total = await publicClient.readContract({
        address: dep.portfolioRegistry,
        abi: PORTFOLIOS_ABI,
        functionName: 'nextPortfolioId',
      });

      const submitted: bigint[] = [];
      const underReview: bigint[] = [];
      const approved: bigint[] = [];
      const active: bigint[] = [];
      const portfolioCedant = new Map<bigint, Address>();
      const portfolioExpiry = new Map<bigint, bigint>();

      for (let id = 0n; id < total; id++) {
        const pf = (await publicClient.readContract({
          address: dep.portfolioRegistry,
          abi: PORTFOLIOS_ABI,
          functionName: 'getPortfolio',
          args: [id],
        })) as readonly unknown[];
        // Field 1 is the cedant, field 13 the status.
        portfolioCedant.set(id, pf[1] as Address);
        portfolioExpiry.set(id, BigInt(pf[12] as bigint));
        const status = Number(pf[13]);
        if (status === 0) submitted.push(id);
        else if (status === 1) underReview.push(id);
        else if (status === 2) approved.push(id);
        else if (status === 3) active.push(id);
      }

      const info = await publicClient.readContract({
        address: dep.vault,
        abi: VAULT_ABI,
        functionName: 'getVaultInfo',
      });
      const [, , assets, shares, , , , buffer, deployed] = info as readonly bigint[] as never as [
        string, Address, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint,
      ];

      const claimCount = await publicClient.readContract({
        address: dep.claimManager,
        abi: CLAIMS_ABI,
        functionName: 'getClaimCount',
      });

      // Each claim's real status, so an agent never "approves" a paid claim and
      // reports the refusal as a defect. SUBMITTED and ASSESSED, not frozen, are
      // pending; APPROVED is settleable.
      const pendingClaims: bigint[] = [];
      const approvedClaims: bigint[] = [];
      for (let id = 0n; id < claimCount; id++) {
        const c = (await publicClient.readContract({ address: dep.claimManager, abi: CLAIMS_ABI, functionName: 'getClaim', args: [id] })) as readonly unknown[];
        const status = Number(c[7]);
        const frozen = c[11] === true;
        if ((status === 0 || status === 1) && !frozen) pendingClaims.push(id);
        else if (status === 3) approvedClaims.push(id);
      }

      const [feedPaused, feedAnomaly] = (await Promise.all([
        publicClient.readContract({ address: dep.navOracle, abi: NAV_ABI, functionName: 'vaultFeedPaused', args: [dep.vault] }),
        publicClient.readContract({ address: dep.navOracle, abi: NAV_ABI, functionName: 'vaultAnomalyFlagged', args: [dep.vault] }),
      ])) as [boolean, boolean];
      const live = [...approved, ...active];
      const underwritten: bigint[] = [];
      const routed: bigint[] = [];
      const premiumOwed = new Map<bigint, bigint>();
      for (const pid of live) {
        const [u, v] = await Promise.all([
          publicClient.readContract({ address: dep.vault, abi: UNDERWRITES_ABI, functionName: 'underwrites', args: [pid] }),
          dep.premiumDistributor
            ? publicClient.readContract({ address: dep.premiumDistributor, abi: DISTRIBUTOR_ABI, functionName: 'portfolioVault', args: [pid] })
            : Promise.resolve('0x0000000000000000000000000000000000000000'),
        ]);
        if (u) underwritten.push(pid);
        if (!/^0x0{40}$/i.test(v as string)) {
          routed.push(pid);
          premiumOwed.set(pid, (await publicClient.readContract({ address: dep.premiumDistributor!, abi: DISTRIBUTOR_ABI, functionName: 'premiumOwed', args: [pid] })) as bigint);
        }
      }

      const strategies: { address: Address; status: number; syndicate: Address }[] = [];
      if (dep.strategyFactory) {
        const list = (await publicClient.readContract({ address: dep.strategyFactory, abi: STRATEGY_FACTORY_ABI, functionName: 'getStrategies' })) as readonly Address[];
        for (const s of list) {
          const [status, syndicate] = await Promise.all([
            publicClient.readContract({ address: s, abi: STRATEGY_ABI, functionName: 'status' }),
            publicClient.readContract({ address: s, abi: STRATEGY_ABI, functionName: 'syndicate' }),
          ]);
          strategies.push({ address: s, status: Number(status), syndicate: syndicate as Address });
        }
      }

      return {
        blockTimestamp: block.timestamp,
        vaults: [dep.vault],
        portfolios: { submitted, underReview, approved, active },
        portfolioCedant,
        claims: { pending: pendingClaims, approved: approvedClaims },
        strategies,
        ...(opts.holders
          ? {
              eligible: new Map(
                await Promise.all(
                  opts.holders.map(async (h) => [h, (await publicClient.readContract({ address: dep.complianceRegistry, abi: ELIGIBLE_ABI, functionName: 'canReceive', args: [h] })) as boolean] as const),
                ),
              ),
              shares: new Map(
                await Promise.all(
                  opts.holders.map(async (h) => [h, (await publicClient.readContract({ address: dep.vault, abi: SHARES_ABI, functionName: 'balanceOf', args: [h] })) as bigint] as const),
                ),
              ),
            }
          : {}),
        accounting: new Map([
          [dep.vault, { totalAssets: assets, totalShares: shares, availableBuffer: buffer, deployed }],
        ]),
        oracleFresh: new Map([[dep.vault, !feedPaused && !feedAnomaly]]),
        feed: new Map([[dep.vault, { paused: feedPaused, anomaly: feedAnomaly }]]),
        underwritten,
        routed,
        portfolioExpiry,
        premiumOwed,
      };
    },

    async send(from, action: PlannedAction) {
      const wallet = wallets.get(from);
      if (!wallet) {
        return { status: 'reverted', error: `no signer configured for ${from}` };
      }

      const block = await publicClient.getBlock();
      const ctx: EncodeContext = { self: from, lpTarget, timestamp: block.timestamp, salt: salt++ };

      let encoded;
      try {
        encoded = encodeAction(action, addr, ctx);
      } catch (e) {
        // An encoding gap is the harness's fault, not the protocol's, and must
        // be surfaced as such rather than sent as an empty call.
        return { status: 'reverted', error: `HARNESS: ${e instanceof Error ? e.message : String(e)}` };
      }

      try {
        // Sent to the real target with real calldata. viem throws on revert and
        // carries the reason, which is what separates a correct refusal from a
        // wrong one — the whole basis on which an action is graded.
        let gas: bigint | undefined;
        if (opts.gasMarginPct) {
          try {
            gas = ((await publicClient.estimateGas({ account: from, to: encoded.address, data: encoded.data })) * BigInt(opts.gasMarginPct)) / 100n;
          } catch (e) {
            // Refused already at estimate: the protocol said no, with its reason.
            return { status: 'reverted', error: decodeRevert(e) };
          }
        }
        const hash = await wallet.sendTransaction({
          to: encoded.address,
          data: encoded.data,
          value: 0n,
          ...(gas ? { gas } : {}),
        } as never);
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        // A receipt is not a success: a reverted transaction has one too. Its
        // status is the only evidence, and the reason is read by replaying the
        // call on the state the transaction saw.
        if (receipt.status !== 'success') {
          // Out of gas is told apart: the estimate was too tight for the block the
          // transaction landed in, which is a finding about gas, not about the rule
          // the action was testing.
          const tx = await publicClient.getTransaction({ hash });
          if (receipt.gasUsed * 100n >= tx.gas * 99n) {
            return { status: 'reverted', error: `OUT_OF_GAS(used ${receipt.gasUsed} of ${tx.gas})`, txHash: hash };
          }
          // The revert data of the transaction itself, from the node's trace where it
          // offers one (a fork does); a replay on the previous block otherwise.
          let reason = 'reverted';
          try {
            const trace = (await publicClient.request({ method: 'debug_traceTransaction' as never, params: [hash, { tracer: 'callTracer' }] as never })) as { output?: Hex };
            if (trace?.output) reason = decodeRevert({ data: trace.output });
          } catch {
            try {
              await publicClient.call({ account: from, to: encoded.address, data: encoded.data, blockNumber: receipt.blockNumber - 1n });
            } catch (e) {
              reason = decodeRevert(e);
            }
          }
          return { status: 'reverted', error: reason, txHash: hash };
        }
        return { status: 'success', txHash: hash };
      } catch (e) {
        return { status: 'reverted', error: decodeRevert(e) };
      }
    },

    async readAccounting(vault) {
      const balance = await publicClient.readContract({
        address: dep.mockUSDC,
        abi: USDC_ABI,
        functionName: 'balanceOf',
        args: [vault],
      });
      const shares = await publicClient.readContract({
        address: vault,
        abi: VAULT_ABI,
        functionName: 'totalSupply',
      });
      const assets = await publicClient.readContract({
        address: vault,
        abi: VAULT_ABI,
        functionName: 'totalAssets',
      });

      const price = shares === 0n ? 1_000_000n : (assets * 10n ** 18n) / shares;
      return { balance, totalShares: shares, sharePrice: price };
    },
  };
}

/**
 * The Anvil client: the chain-agnostic one, fixed to Anvil's published keys and
 * the foundry chain. Those keys are safe to bake in precisely because they are
 * public and local; the staging client, by contrast, takes its keys from a file
 * at runtime and never from source.
 */
export function makeAnvilClient(
  rpcUrl: string,
  dep: Deployment,
  addr: Addresses,
  lpTarget: Address,
): ChainClient {
  return makeChainClient(rpcUrl, dep, addr, lpTarget, { keys: ANVIL_KEYS, chain: foundry });
}

import { encodeFunctionData, parseAbi, keccak256, toHex, type Abi, type Address } from 'viem';

import type { PlannedAction } from '../agents/types.ts';
import type { Addresses } from '../agents/roster.ts';

/**
 * Turns a planned action into calldata the chain will accept.
 *
 * The roster describes what an agent means to do — deploy capital, file a
 * claim, publish a NAV — with the arguments that matter to the policy. Those
 * are not the same as the arguments the ABI wants: a claim carries a type and
 * an evidence hash the policy never mentions, a portfolio submission is a
 * ten-field struct, and several functions the roster names by intent are
 * spelled differently on chain.
 *
 * This file is where the two are reconciled, and reconciling them is the point
 * rather than a chore. Writing it surfaced every place the roster and the
 * contracts disagreed — `distributePremium` is `receivePremium`, `submitClaim`
 * takes five arguments and the policy supplied three, `createVault` takes six
 * and the policy supplied one. Each of those would have been a run full of
 * findings about the harness. They are corrected here, once, against the real
 * signatures.
 */

/** ABIs limited to what the agents call. Parsed from the deployed signatures. */
const VAULT = parseAbi([
  'function deposit(uint256 assets, address receiver) returns (uint256)',
  'function redeem(uint256 shares, address receiver, address owner) returns (uint256)',
  'function withdraw(uint256 assets, address receiver, address owner) returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function claimFees(address recipient)',
]);

const ALLOCATOR = parseAbi([
  'function proposeAllocation(address vault, uint256 portfolioId, uint256 amount) returns (uint256)',
  'function proposeDeallocation(address vault, uint256 portfolioId, uint256 amount) returns (uint256)',
]);

const CLAIMS = parseAbi([
  'function submitClaim(address vault, uint256 portfolioId, uint256 amount, uint8 claimType, bytes32 evidenceHash, uint64 lossTime) returns (uint256)',
  'function approveClaim(uint256 claimId, uint256 approvedAmount)',
  'function rejectClaim(uint256 claimId, string reason)',
  'function freezeClaim(uint256 claimId)',
  'function disputeClaim(uint256 claimId, string reason)',
  'function executeClaim(uint256 claimId)',
]);

const PORTFOLIOS = parseAbi([
  'function submitPortfolio((string,string,bytes32,string,string,uint8,uint256,uint256,uint64,uint64) p) returns (uint256)',
  'function startReview(uint256 portfolioId)',
  'function approvePortfolio(uint256 portfolioId, uint16 expectedLossBps)',
  'function rejectPortfolio(uint256 portfolioId, string reason)',
  'function activatePortfolio(uint256 portfolioId)',
  'function pausePortfolio(uint256 portfolioId)',
  'function markExpired(uint256 portfolioId)',
]);

const COMPLIANCE = parseAbi([
  'function setWhitelist(address user, bool allowed)',
  'function setKycExpiry(address user, uint64 expiry)',
  'function setInvestorLimit(address user, uint256 limit)',
]);

const ORACLE = parseAbi([
  'function publishNav(address vault, uint256 nav, uint16 confidenceBps, bytes32 sourceHash)',
  'function pauseFeed(address vault)',
  'function unpauseFeed(address vault)',
  'function acknowledgeDeviation(address vault)',
]);

const DISTRIBUTOR = parseAbi([
  'function receivePremium(uint256 portfolioId, uint256 grossAmount)',
]);

const FACTORY = parseAbi([
  'function createVault(string name, string symbol, string vaultName, address vaultManager_, uint256 bufferRatioBps_, uint256 managementFeeBps_) returns (address)',
]);

const STRATEGY_FACTORY = parseAbi([
  'function createStrategy(string name, string symbol, address feeRecipient, (uint16 maxWeightBps, uint16 bufferFloorBps, uint8 maxVaults, uint16 managementFeeBps, uint16 performanceFeeBps, uint64 fundingPeriod, uint256 softCap, uint256 hardCap, bytes32 sheetHash) mandate) returns (address)',
  'function publish(address strategy)',
  'function attestSimulation(address strategy, bytes32 reportHash)',
]);

const STRATEGY = parseAbi([
  'function deposit(uint256 assets, address receiver) returns (uint256)',
  'function allocate(address vault, uint256 assets, string overrideReason) returns (uint256)',
]);

const TIMELOCK = parseAbi([
  'function schedule(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)',
  'function execute(address target, uint256 value, bytes payload, bytes32 predecessor, bytes32 salt) payable',
]);

/** Annual rate on line, in basis points, for the books the cedants offer. */
const ANNUAL_RATE_BPS: Record<string, bigint> = {
  'Flight delay': 1_200n,
  'Event cancellation': 1_000n,
  'Marine cargo': 700n,
  'Property cat': 800n,
};

/**
 * What the encoder needs beyond the action itself.
 *
 * The self address is who signs, and for deposit and redeem it is also the
 * receiver — a fund subscribes for itself, not on behalf of a third party. The
 * LP target is the account a KYC action operates on, distinct from the operator
 * taking the action. The salt makes evidence hashes and vault names unique
 * across a run, so two claims never collide on the same identifier.
 */
export interface EncodeContext {
  self: Address;
  lpTarget: Address;
  timestamp: bigint;
  salt: bigint;
}

const YEAR = 365n * 24n * 60n * 60n;

function unique(ctx: EncodeContext, label: string): `0x${string}` {
  return keccak256(toHex(`${label}:${ctx.salt}:${ctx.self}`));
}

/**
 * Builds `{ abi, address, calldata }` for one action.
 *
 * Throws if a function has no encoding, which is deliberate: an action the
 * encoder does not understand must stop the run rather than be sent as an empty
 * call and recorded as a mysterious revert. A gap here is a gap in the harness,
 * and the harness should fail loudly at its own gaps.
 */
export function encodeAction(
  action: PlannedAction,
  addr: Addresses,
  ctx: EncodeContext,
): { address: Address; abi: Abi; data: `0x${string}` } {
  const { functionName, args } = action;
  const n = (i: number) => args[i] as never;

  switch (functionName) {
    // --- vault ---
    case 'deposit':
      return call(addr.vault, VAULT, 'deposit', [n(0), ctx.self]);
    case 'redeem':
      return call(addr.vault, VAULT, 'redeem', [n(0), ctx.self, ctx.self]);
    case 'withdraw':
      return call(addr.vault, VAULT, 'withdraw', [n(0), ctx.self, ctx.self]);
    case 'transfer':
      return call(addr.vault, VAULT, 'transfer', [n(0), n(1)]);
    case 'claimFees':
      return call(addr.vault, VAULT, 'claimFees', [ctx.self]);

    // --- allocator ---
    case 'proposeAllocation':
      return call(addr.allocator, ALLOCATOR, 'proposeAllocation', [n(0), n(1), n(2)]);
    case 'proposeDeallocation':
      return call(addr.allocator, ALLOCATOR, 'proposeDeallocation', [n(0), n(1), n(2)]);

    // --- claims ---
    // The policy carries vault, portfolio and amount; the type, the evidence hash
    // and the date of the loss are supplied here. Type 0 is the institutional
    // non-parametric path. The loss is dated at the moment of filing: within the
    // cover while the book is on risk, which is when a cedant of the roster files.
    case 'submitClaim':
      return call(addr.claims, CLAIMS, 'submitClaim', [n(0), n(1), n(2), 0, unique(ctx, 'evidence'), ctx.timestamp]);
    case 'approveClaim':
      return call(addr.claims, CLAIMS, 'approveClaim', [n(0), n(1)]);
    case 'rejectClaim':
      return call(addr.claims, CLAIMS, 'rejectClaim', [n(0), stringArg(n(1))]);
    case 'freezeClaim':
      return call(addr.claims, CLAIMS, 'freezeClaim', [n(0)]);
    case 'disputeClaim':
      return call(addr.claims, CLAIMS, 'disputeClaim', [n(0), stringArg(n(1))]);
    case 'executeClaim':
      return call(addr.claims, CLAIMS, 'executeClaim', [n(0)]);

    // --- portfolios ---
    case 'submitPortfolio': {
      // The ten-field struct the policy abbreviates to "a cedant offers a book":
      // tenor in days, structure (0 quota share, 1 XOL, 3 parametric), line, and the
      // largest LP ticket, which sizes cover and premium to the generation's dollar.
      const days = BigInt((args[0] as number | undefined) ?? 365);
      const structure = (args[1] as number | undefined) ?? 0;
      const line = (args[2] as string | undefined) ?? 'Mixed';
      const ticket = BigInt((args[3] as number | undefined) ?? 20_000);
      const coverage = ticket * 40n * 1_000_000n;
      return call(addr.portfolios, PORTFOLIOS, 'submitPortfolio', [
        [
          `${line} ${days}d #${ctx.salt}`,
          'ipfs://QmCeded',
          unique(ctx, 'doc'),
          line,
          'EU',
          structure,
          coverage,
          // Annual rate on line by line of business, pro rata for the tenor. Test
          // assumptions, not market quotes: a five-day cover no longer costs a year's premium.
          (coverage * (ANNUAL_RATE_BPS[line] ?? 800n) * days) / (10_000n * 365n),
          ctx.timestamp,
          ctx.timestamp + days * 24n * 60n * 60n,
        ],
      ]);
    }
    case 'startReview':
      return call(addr.portfolios, PORTFOLIOS, 'startReview', [n(0)]);
    case 'approvePortfolio':
      return call(addr.portfolios, PORTFOLIOS, 'approvePortfolio', [n(0), n(1)]);
    case 'rejectPortfolio':
      return call(addr.portfolios, PORTFOLIOS, 'rejectPortfolio', [n(0), stringArg(n(1))]);
    case 'activatePortfolio':
      return call(addr.portfolios, PORTFOLIOS, 'activatePortfolio', [n(0)]);
    case 'pausePortfolio':
      return call(addr.portfolios, PORTFOLIOS, 'pausePortfolio', [n(0)]);
    case 'markExpired':
      return call(addr.portfolios, PORTFOLIOS, 'markExpired', [n(0)]);

    // --- compliance. The target is the LP, not the operator signing. ---
    case 'setWhitelist':
      return call(addr.compliance, COMPLIANCE, 'setWhitelist', [ctx.lpTarget, false]);
    case 'setKycExpiry':
      // One second into the past: an expiry, by the smallest margin that counts.
      return call(addr.compliance, COMPLIANCE, 'setKycExpiry', [ctx.lpTarget, ctx.timestamp - 1n]);
    case 'whitelistSelf':
      return call(addr.compliance, COMPLIANCE, 'setWhitelist', [ctx.self, true]);
    case 'setInvestorLimit':
      return call(addr.compliance, COMPLIANCE, 'setInvestorLimit', [ctx.lpTarget, n(0)]);

    // --- oracle. The policy gives vault, value, confidence; the source is here. ---
    case 'publishNav':
      return call(addr.navOracle, ORACLE, 'publishNav', [n(0), n(1), n(2), unique(ctx, 'nav')]);
    case 'pauseFeed':
      return call(addr.navOracle, ORACLE, 'pauseFeed', [n(0)]);
    case 'unpauseFeed':
      return call(addr.navOracle, ORACLE, 'unpauseFeed', [n(0)]);
    case 'acknowledgeDeviation':
      return call(addr.navOracle, ORACLE, 'acknowledgeDeviation', [n(0)]);

    // --- premium. The policy said distributePremium; the contract says receive. ---
    case 'distributePremium':
      return call(addr.distributor, DISTRIBUTOR, 'receivePremium', [n(0), n(1)]);

    // --- factory. Six arguments, of which the policy supplied one. ---
    case 'createVault':
      return call(addr.factory, FACTORY, 'createVault', [
        `Sim Vault ${ctx.salt}`,
        `nbSIM${ctx.salt}`,
        `Sim Vault ${ctx.salt}`,
        ctx.self, // the curator is its own manager
        BigInt(n(0)),
        0n,
      ]);

    // --- strategies. Amounts are small: the chain's USDC is Circle's, from a faucet. ---
    case 'createStrategy': {
      const fac = addr.strategyFactory as Address;
      return call(fac, STRATEGY_FACTORY, 'createStrategy', [
        `Sim Strategy ${ctx.salt}`,
        `nbST-SIM${ctx.salt}`,
        ctx.self,
        {
          maxWeightBps: Number(n(0)),
          bufferFloorBps: Number(n(1)),
          maxVaults: Number(n(2)),
          managementFeeBps: 100,
          performanceFeeBps: 1_000,
          fundingPeriod: 7n * 24n * 3600n,
          softCap: 1_000_000_000n, // 1,000 USDC
          hardCap: 10_000_000_000n, // 10,000 USDC
          sheetHash: unique(ctx, 'sheet'),
        },
      ]);
    }
    case 'createStrategyBadMandate':
      return call(addr.strategyFactory as Address, STRATEGY_FACTORY, 'createStrategy', [
        `Sim Bad ${ctx.salt}`,
        `nbST-BAD${ctx.salt}`,
        ctx.self,
        {
          maxWeightBps: 5_000,
          bufferFloorBps: 2_000,
          maxVaults: 4,
          managementFeeBps: 201, // one basis point above the ceiling
          performanceFeeBps: 1_000,
          fundingPeriod: 7n * 24n * 3600n,
          softCap: 1_000_000_000n,
          hardCap: 10_000_000_000n,
          sheetHash: unique(ctx, 'sheet'),
        },
      ]);
    case 'publish':
      return call(addr.strategyFactory as Address, STRATEGY_FACTORY, 'publish', [n(0)]);
    case 'attestSimulation':
      return call(addr.strategyFactory as Address, STRATEGY_FACTORY, 'attestSimulation', [n(0), unique(ctx, 'report')]);
    case 'strategyDeposit':
      return call(action.contract, STRATEGY, 'deposit', [n(0), ctx.self]);
    case 'allocate':
      return call(action.contract, STRATEGY, 'allocate', [n(0), n(1), '']);

    // --- governance ---
    case 'schedule':
      return call(addr.timelock, TIMELOCK, 'schedule', [
        addr.vault,
        0n,
        '0x',
        `0x${'0'.repeat(64)}`,
        unique(ctx, 'gov'),
        3600n,
      ]);
    case 'execute':
      return call(addr.timelock, TIMELOCK, 'execute', [
        addr.vault,
        0n,
        '0x',
        `0x${'0'.repeat(64)}`,
        unique(ctx, 'gov'),
      ]);

    default:
      throw new Error(
        `encodeAction: no encoding for "${functionName}". The harness must fail at its own gaps, ` +
          `not send an empty call and record the revert as a finding about the protocol.`,
      );
  }
}

function call(
  address: Address,
  abi: Abi,
  functionName: string,
  args: readonly unknown[],
): { address: Address; abi: Abi; data: `0x${string}` } {
  return { address, abi, data: encodeFunctionData({ abi, functionName, args } as never) };
}

/** A string argument, defaulting when the policy passed a non-string. */
function stringArg(v: unknown): string {
  return typeof v === 'string' ? v : 'reason';
}

/** Every function name the encoder understands, for the coverage test. */
export const ENCODABLE = new Set([
  'deposit', 'redeem', 'withdraw', 'transfer', 'claimFees',
  'proposeAllocation', 'proposeDeallocation',
  'submitClaim', 'approveClaim', 'rejectClaim', 'freezeClaim', 'disputeClaim', 'executeClaim',
  'submitPortfolio', 'startReview', 'approvePortfolio', 'rejectPortfolio', 'activatePortfolio', 'pausePortfolio', 'markExpired',
  'setWhitelist', 'setKycExpiry', 'setInvestorLimit', 'whitelistSelf',
  'publishNav', 'pauseFeed', 'unpauseFeed', 'acknowledgeDeviation',
  'distributePremium',
  'createVault',
  'schedule', 'execute',
  'createStrategy', 'createStrategyBadMandate', 'publish', 'attestSimulation', 'strategyDeposit', 'allocate',
]);

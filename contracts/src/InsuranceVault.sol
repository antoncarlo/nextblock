// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {ProtocolRoles, ProtocolRoleConstants} from "./ProtocolRoles.sol";
import {IComplianceRegistry} from "./ComplianceRegistry.sol";
import {PortfolioRegistry} from "./PortfolioRegistry.sol";

/// @notice What the vault asks its claim manager before letting capital out.
interface IClaimHold {
    /// @notice True while a claim against `vault` awaits a decision.
    function exitsHeld(address vault) external view returns (bool);
}

/// @notice What the vault tells the ledger of who held its shares, and when.
interface IShareTimeLedger {
    /// @notice A movement of the caller's shares: a mint when `from` is zero, a burn when `to` is.
    function onShareUpdate(address from, address to, uint256 value) external;
}

/// @title InsuranceVault
/// @notice ERC-4626 vault holding the capital of Liquidity Providers and the premium
///         of the ceded portfolios it holds a line on. Tracks NAV via totalAssets().
///         Capital is committed only through the bound allocator
///         (allocateToPortfolio), premium is taken only for a portfolio the vault
///         holds a line on (recordPortfolioPremium), and the only claim flow is the
///         ClaimManager path (reservePortfolioClaim / payPortfolioClaim, bound
///         address), committee-gated with a mandatory dispute window upstream.
/// @dev totalAssets() = USDC.balanceOf(vault) - unearnedPremiums - pendingClaims - accruedFees
///      Uses virtual shares offset (_decimalsOffset = 12) to prevent first-deposit inflation attack.
///      Access control: every permissioned function is gated on-chain through the
///      central ProtocolRoles manager. vaultManager names the Syndicate of the
///      vault: it is read by governance and by the application, and no function of
///      this contract is reserved to it.
///      `owner` is a fixed label kept for ABI compatibility: the address named at
///      creation. It gates nothing and cannot be transferred.
contract InsuranceVault is ERC4626, ReentrancyGuard, ProtocolRoleConstants {
    using SafeERC20 for IERC20;
    using Math for uint256;

    // --- Constants ---
    /// @notice Basis-points denominator (100% = 10_000).
    uint256 public constant BASIS_POINTS = 10_000;
    /// @notice Fee accrual annualization base.
    uint256 public constant SECONDS_PER_YEAR = 365 days;

    /// @notice Minimum liquidity buffer ratio: 10% of free capital must stay liquid.
    ///         Institutional floor; prevents fully-deployed vaults with zero exit liquidity.
    uint256 public constant MIN_BUFFER_RATIO_BPS = 1_000;

    /// @notice Maximum annual management fee: 10%. Upper bound for vault creators.
    uint256 public constant MAX_MANAGEMENT_FEE_BPS = 1_000;

    /// @notice Maximum performance fee: 30% of the gain above the hurdle.
    uint256 public constant MAX_PERFORMANCE_FEE_BPS = 3_000;

    /// @notice Maximum yearly hurdle: 20%.
    uint256 public constant MAX_HURDLE_BPS = 2_000;

    /// @dev Scale of the high-water mark: net assets per share, times 1e30, so that a share
    ///      worth one unit of the asset reads 1e18. A coarser scale would round the mark
    ///      below the price it was set at, and the difference would bear a fee again.
    uint256 private constant PRICE_UNIT = 1e30;

    /// @notice depositCap value meaning "no cap configured".
    uint256 public constant UNCAPPED = 0;

    /// @notice Cap on the number of portfolios CONCURRENTLY earning premium that
    ///         the vault iterates, so the unearned-premium sum can never hit the
    ///         block gas limit as the protocol scales. An ACTIVE cap, not a
    ///         lifetime one: a portfolio past its cover is pruned (swap-and-pop)
    ///         on the next state-changing call, freeing its slot.
    uint256 public constant MAX_PREMIUM_PORTFOLIOS = 64;

    // --- State ---
    /// @notice USDC reserved for approved-but-unpaid claims.
    uint256 public totalPendingClaims;
    /// @notice Liquidity buffer ratio in bps (e.g. 2000 = 20%).
    uint256 public bufferRatioBps; // 2000 = 20%, 1500 = 15%
    /// @notice Annual management fee in bps.
    uint256 public managementFeeBps; // 50 = 0.5%, 100 = 1%
    /// @notice Management fees accrued and not yet collected.
    uint256 public accumulatedFees;
    /// @notice Timestamp of the last fee accrual.
    uint256 public lastFeeTimestamp;
    /// @notice Share of the gain above the hurdle taken as performance fee, in bps. Fixed at creation.
    uint256 public immutable performanceFeeBps;
    /// @notice Yearly return the share price must exceed before any performance fee, in bps. Fixed at creation.
    uint256 public immutable hurdleBps;
    /// @notice Net assets per share left after the last performance fee (1e18 = one unit of the asset
    ///         per share): no fee is due below it.
    uint256 public highWaterMark;
    /// @notice When the high-water mark was set: the hurdle grows from this moment.
    uint256 public highWaterMarkTime;
    /// @notice Human-readable vault display name.
    string public vaultName;
    /// @notice Syndicate manager address (operational owner).
    address public vaultManager;

    // --- References ---
    /// @notice Central protocol access manager (on-chain RBAC).
    ProtocolRoles public protocolRoles;

    /// @notice Compliance registry gating nbUSDC mint/transfer/burn (ERC-3643-style mock).
    IComplianceRegistry public complianceRegistry;

    /// @notice Institutional portfolio registry (Phase 2). Source of isAllocatable().
    PortfolioRegistry public portfolioRegistry;

    /// @notice Max total assets the vault accepts (UNCAPPED = no cap). OWNER_ROLE-set.
    uint256 public depositCap;

    /// @notice USDC committed per approved/active portfolio (accounting-only commitment).
    mapping(uint256 => uint256) public portfolioAllocation;

    /// @notice True once this vault has taken on a portfolio's risk, by committing
    ///         capital to it or by receiving premium for it. STICKY: never cleared,
    ///         because `portfolioAllocation` legitimately falls back to zero (a
    ///         claim reserve absorbs it, or the allocator deallocates) while the
    ///         vault remains on risk for losses that occurred during cover.
    /// @dev This is the vault-side half of the claim binding. `ClaimManager` reads
    ///      it in `submitClaim` so a cedant cannot name a vault that never
    ///      underwrote the portfolio being claimed. Without it, the claim path
    ///      delegated vault selection entirely to off-chain committee judgement.
    ///      It holds the instant of the first line rather than a flag: a premium
    ///      for days already covered goes to who held shares on those days, and
    ///      the vault was on risk for none before this instant.
    mapping(uint256 => uint64) public underwrittenSince;

    /// @notice Total USDC committed to portfolio underwriting.
    uint256 public totalPortfolioAllocated;

    uint256[] private _allocatedPortfolioIds;
    mapping(uint256 => bool) private _portfolioTracked;

    /// @notice LP-quota premium received per portfolio via the PremiumDistributor.
    ///         Each amount is earned in a straight line from the moment it is
    ///         collected to the end of the cover (UPR accounting).
    mapping(uint256 => uint256) public portfolioPremium;

    /// @dev What a portfolio's premium had left to earn when premium was last
    ///      collected for it, and that moment. From there it is earned in a
    ///      straight line to the end of the cover.
    mapping(uint256 => uint256) private _premiumUnearned;

    /// @dev The moment of that last collection, with the cover dates of the
    ///      portfolio beside it in one slot. The registry never changes the dates
    ///      of a portfolio, so they are copied here the first time it pays premium:
    ///      valuing the vault then reads this slot instead of calling the registry
    ///      once per portfolio, on every deposit and every withdrawal.
    struct PremiumClock {
        uint64 unearnedFrom;
        uint64 inception;
        uint64 expiry;
    }

    mapping(uint256 => PremiumClock) private _premiumClock;

    uint256[] private _premiumPortfolioIds;
    mapping(uint256 => bool) private _premiumPortfolioTracked;

    /// @dev What a reserved claim consumes of the line, until the claim is paid:
    ///      the part of the line (1e18 = all that was left of it) and the amount
    ///      of the claim, which caps the premium its payment may earn.
    struct LineUse {
        uint128 part;
        uint128 claim;
    }

    mapping(uint256 => LineUse) private _lineUse;

    /// @notice Monotonic accumulator of all premium ever received. Incremental
    ///         O(1) ceiling: UPR can never exceed it.
    uint256 public totalPremiumReceived;

    /// @notice The only contract allowed to reserve, release and pay portfolio
    ///         claims (Phase 7 ClaimManager). Set by OWNER_ROLE.
    address public claimManager;

    /// @notice The address named as owner when the vault was created. A label: it
    ///         holds no power here, every permission comes from ProtocolRoles.
    address public immutable owner;

    /// @notice The only contract allowed to allocate/deallocate portfolio
    ///         exposure (Phase 9.5 hardening: the VaultAllocator strategy layer).
    ///         Set by OWNER_ROLE. Closes the direct-ALLOCATOR_ROLE bypass: every
    ///         allocation must pass through proposal lifecycle, concentration
    ///         limits and the advisory oracle guard.
    address public vaultAllocator;

    /// @notice The company this vault is dedicated to, or zero for a shared vault.
    ///         A dedicated vault writes lines only on that company's portfolios.
    ///         Set when the vault is created and never changed.
    address public immutable dedicatedCedant;

    /// @notice The ledger told of every movement of this vault's shares, so that
    ///         who held them, and for how long, can be answered later.
    IShareTimeLedger public immutable shareLedger;

    /// @notice Where the free cash of the vault earns interest while it waits: an
    ///         ERC-4626 vault on the same asset, or zero for none. Only free cash is
    ///         placed there: what backs lines, claim reserves, unearned premium and
    ///         fees owed always stays in the vault as USDC.
    IERC4626 public idleVenue;
    /// @notice Most of the free capital that may sit in the venue, in bps; the rest
    ///         stays as cash for exits. Set by OWNER_ROLE with the venue.
    uint256 public idleMaxBps;

    // --- Events ---
    /// @notice Emitted when accrued management fees are collected.
    event FeesCollected(address indexed recipient, uint256 amount);
    /// @notice Emitted when the high-water mark is set: after a performance fee, or while the vault has no shares.
    event HighWaterMarkSet(uint256 highWaterMark);
    /// @notice Emitted when accrued fees could not be sent to the treasury and stay in the vault.
    event FeeForwardFailed(address indexed treasury, uint256 amount);
    /// @notice Emitted when the deposit cap changes.
    event DepositCapUpdated(uint256 newCap);
    /// @notice Emitted the first time this vault takes on a portfolio's risk.
    ///         Sticky: it fires once and is never reversed.
    event PortfolioUnderwritten(uint256 indexed portfolioId);
    /// @notice Emitted when capital is earmarked to a portfolio.
    event PortfolioAllocated(uint256 indexed portfolioId, uint256 amount, uint256 totalForPortfolio);
    /// @notice Emitted when a portfolio earmark is released.
    event PortfolioDeallocated(uint256 indexed portfolioId, uint256 amount, uint256 totalForPortfolio);
    /// @notice Emitted when ceded premium lands for a portfolio (starts UPR).
    event PortfolioPremiumRecorded(uint256 indexed portfolioId, address indexed from, uint256 amount);
    /// @notice Emitted when the sole claim-payout path is bound.
    event ClaimManagerUpdated(address indexed claimManager);
    /// @notice Emitted when the sole allocation path is bound.
    event VaultAllocatorUpdated(address indexed vaultAllocator);

    /// @notice Emitted when an unassigned vault gains its syndicate (curator).
    /// @param syndicate The address taking curation of this vault.
    /// @param assignedBy The OWNER_ROLE holder (the timelock in phase 1).
    event SyndicateAssigned(address indexed syndicate, address indexed assignedBy);
    /// @notice Emitted when funds are reserved for an approved claim.
    event PortfolioClaimReserved(
        uint256 indexed claimId, uint256 indexed portfolioId, uint256 amount, uint256 allocationReleased
    );
    /// @notice Emitted when a claim reserve is released without payment.
    event PortfolioClaimReserveReleased(uint256 indexed claimId, uint256 indexed portfolioId, uint256 amount);
    /// @notice Emitted when a reserved claim is paid out.
    event PortfolioClaimPaid(uint256 indexed claimId, uint256 indexed portfolioId, address indexed to, uint256 amount);
    /// @notice Emitted when the payment of a claim earns the premium of the part of the line it consumed.
    event PremiumEarnedOnClaim(uint256 indexed claimId, uint256 indexed portfolioId, uint256 amount);
    /// @notice Emitted when the venue for free cash, or its limit, changes.
    event IdleVenueSet(address indexed venue, uint256 maxBps);
    /// @notice Emitted when free cash is placed in the venue.
    event IdleInvested(uint256 assets, uint256 venueShares);
    /// @notice Emitted when cash comes back from the venue.
    event IdleDivested(uint256 assets, uint256 venueShares);

    // --- Errors ---
    /// @notice Withdrawal exceeds the available liquidity buffer.
    error InsuranceVault__InsufficientBuffer(uint256 requested, uint256 available);
    /// @notice Caller not authorized for this action.
    error InsuranceVault__UnauthorizedCaller(address caller);
    /// @notice Zero address/value or otherwise malformed parameters.
    error InsuranceVault__InvalidParams();
    /// @notice No accrued fees to collect.
    error InsuranceVault__NoFeesToClaim();
    /// @notice The vault already has a syndicate; curation is never taken away
    ///         from an incumbent by a single transaction.
    error InsuranceVault__AlreadyCurated(address syndicate);
    /// @notice The candidate does not hold UNDERWRITING_CURATOR_ROLE.
    error InsuranceVault__NotACurator(address candidate);
    /// @notice Portfolio not in an allocatable status.
    error InsuranceVault__PortfolioNotAllocatable(uint256 portfolioId);
    /// @notice Allocation exceeds free underwriting capacity.
    error InsuranceVault__AllocationExceedsCapacity(uint256 requested, uint256 capacity);
    /// @notice Allocation would exceed the portfolio coverage limit.
    error InsuranceVault__AllocationExceedsCoverage(uint256 portfolioId, uint256 requested, uint256 coverageLimit);
    /// @notice Deallocation exceeds the current earmark.
    error InsuranceVault__DeallocationExceedsAllocation(uint256 portfolioId, uint256 requested, uint256 allocated);
    /// @notice Caller is not the bound ClaimManager.
    error InsuranceVault__NotClaimManager(address caller);
    /// @notice Caller is not the bound VaultAllocator.
    error InsuranceVault__NotVaultAllocator(address caller);
    /// @notice Reserve request exceeds free (unreserved) funds.
    error InsuranceVault__ClaimReserveInsufficientFunds(uint256 requested, uint256 freeFunds);
    /// @notice Release/payment exceeds the reserved amount.
    error InsuranceVault__ClaimReserveUnderflow(uint256 requested, uint256 reserved);
    /// @notice Premium portfolio tracking is at MAX_PREMIUM_PORTFOLIOS.
    error InsuranceVault__PremiumQueueFull(uint256 maxItems);
    /// @notice The vault holds no line on the portfolio, so it takes no premium for it.
    error InsuranceVault__NoLineOnPortfolio(uint256 portfolioId);
    /// @notice The vault is dedicated to one company and this portfolio is another's.
    error InsuranceVault__NotDedicatedCedant(uint256 portfolioId, address cedant);
    /// @notice The company a vault is dedicated to may not also be an Underwriting Curator.
    error InsuranceVault__CedantIsCurator(address cedant);
    /// @notice The Sentinel has paused this vault: it moves no funds.
    error InsuranceVault__Paused();
    /// @notice More than the free cash the limit allows would go to the venue.
    error InsuranceVault__IdleNotAllowed(uint256 requested, uint256 allowed);
    /// @notice The vault needs cash back from the venue and the venue cannot give it now.
    error InsuranceVault__IdleShortfall(uint256 needed, uint256 available);

    // --- Modifiers ---
    /// @dev Reverts unless msg.sender holds `role` in the central ProtocolRoles manager.
    modifier onlyProtocolRole(bytes32 role) {
        if (!protocolRoles.hasRole(role, msg.sender)) {
            revert InsuranceVault__UnauthorizedCaller(msg.sender);
        }
        _;
    }

    /// @dev Only the bound ClaimManager contract (claim solvency path).
    modifier onlyClaimManager() {
        if (msg.sender != claimManager) revert InsuranceVault__NotClaimManager(msg.sender);
        _;
    }

    /// @dev Only the bound VaultAllocator contract (allocation strategy path).
    modifier onlyVaultAllocator() {
        if (msg.sender != vaultAllocator) revert InsuranceVault__NotVaultAllocator(msg.sender);
        _;
    }

    /// @dev Drops from the premium-bearing set the portfolios whose cover has ended,
    ///      before the function runs, so the set stays bounded.
    modifier pruneExpired() {
        _prunePremiumPortfolios();
        _;
    }

    // --- Constructor ---

    /// @notice Constructor parameters packed in a struct to stay within
    ///         legacy-codegen stack limits (13 fields, 3 dynamic strings).
    struct VaultInitParams {
        IERC20 asset;
        string name;
        string symbol;
        string vaultName;
        address owner;
        address vaultManager;
        address dedicatedCedant;
        address shareLedger;
        uint256 bufferRatioBps;
        uint256 managementFeeBps;
        uint256 performanceFeeBps;
        uint256 hurdleBps;
        address protocolRoles;
        address complianceRegistry;
        address portfolioRegistry;
    }

    /// @notice Deploys the vault from packed init params (EIP-170-friendly) and wires registries, compliance and roles.
    constructor(VaultInitParams memory p) ERC4626(p.asset) ERC20(p.name, p.symbol) {
        owner = p.owner;
        dedicatedCedant = p.dedicatedCedant;
        shareLedger = IShareTimeLedger(p.shareLedger);
        if (p.protocolRoles == address(0)) revert InsuranceVault__InvalidParams();
        // Compliance and portfolio registries are mandatory: RWA shares cannot be ungated.
        // So is the ledger: a vault that told nobody who held its shares could
        // not pay a premium to who carried the risk.
        if (p.complianceRegistry == address(0) || p.portfolioRegistry == address(0) || p.shareLedger == address(0)) {
            revert InsuranceVault__InvalidParams();
        }
        // Parametric bounds, documented above (no magic numbers).
        if (p.bufferRatioBps < MIN_BUFFER_RATIO_BPS || p.bufferRatioBps > BASIS_POINTS) {
            revert InsuranceVault__InvalidParams();
        }
        if (p.managementFeeBps > MAX_MANAGEMENT_FEE_BPS) revert InsuranceVault__InvalidParams();
        if (p.performanceFeeBps > MAX_PERFORMANCE_FEE_BPS || p.hurdleBps > MAX_HURDLE_BPS) {
            revert InsuranceVault__InvalidParams();
        }

        vaultName = p.vaultName;
        vaultManager = p.vaultManager;
        bufferRatioBps = p.bufferRatioBps;
        managementFeeBps = p.managementFeeBps;
        performanceFeeBps = p.performanceFeeBps;
        hurdleBps = p.hurdleBps;
        protocolRoles = ProtocolRoles(p.protocolRoles);
        complianceRegistry = IComplianceRegistry(p.complianceRegistry);
        portfolioRegistry = PortfolioRegistry(p.portfolioRegistry);

        // Fees accrue from the vault's creation, not from the epoch.
        lastFeeTimestamp = block.timestamp;
        // The mark starts at the price of the first share: one unit of the asset per share.
        highWaterMark = PRICE_UNIT / 10 ** _decimalsOffset();
        highWaterMarkTime = block.timestamp;
    }

    // --- ERC4626 Overrides ---

    /// @notice Returns 12 to bridge USDC 6 decimals to share 18 decimals.
    ///         This provides virtual shares offset for first-deposit inflation attack protection.
    function _decimalsOffset() internal pure override returns (uint8) {
        return 12;
    }

    /// @dev Compliance gate on every share movement (mint, transfer, burn).
    ///      Mint requires an eligible receiver; transfers require an eligible
    ///      receiver and a non-blocked sender; burns require only a non-blocked
    ///      sender so de-whitelisted LPs can still exit compliantly.
    function _update(address from, address to, uint256 value) internal override {
        complianceRegistry.requireCanTransfer(from, to, value);
        super._update(from, to, value);
        // Last, once the balances are final. The ledger calls nobody back.
        shareLedger.onShareUpdate(from, to, value);
    }

    /// @notice Deposits are capped by compliance eligibility, the vault depositCap
    ///         and the per-investor compliance limit (0 = unlimited for both).
    ///         The cap is measured before claim reserves (entryAssets), so a
    ///         reserve opens no room under it. A vault whose capital is gone
    ///         while shares remain takes no deposits: new money would be priced
    ///         against nothing.
    /// @param receiver Address that would receive the shares
    /// @return Maximum USDC the receiver may deposit now
    function maxDeposit(address receiver) public view override returns (uint256) {
        if (!complianceRegistry.canReceive(receiver) || _paused()) return 0;

        uint256 assetsNow = entryAssets();
        if (assetsNow == 0 && totalSupply() != 0) return 0;

        uint256 remaining = type(uint256).max;
        if (depositCap != UNCAPPED) {
            remaining = assetsNow >= depositCap ? 0 : depositCap - assetsNow;
        }
        uint256 limit = complianceRegistry.investorLimit(receiver);
        if (limit != 0) {
            uint256 held = _convertToAssets(balanceOf(receiver), Math.Rounding.Floor);
            uint256 limitRemaining = held >= limit ? 0 : limit - held;
            remaining = Math.min(remaining, limitRemaining);
        }
        return remaining;
    }

    /// @notice Share-denominated mirror of maxDeposit.
    function maxMint(address receiver) public view override returns (uint256) {
        uint256 assets = maxDeposit(receiver);
        if (assets == type(uint256).max) return type(uint256).max;
        return previewDeposit(assets);
    }

    /// @notice Assets a deposit is priced against: totalAssets() with the claim
    ///         reserves added back.
    /// @dev Entry and exit are priced on two sides of an open claim. A deposit
    ///      pays the price of the vault as if no claim were reserved; a
    ///      redemption receives the price after the reserve. Shares minted while
    ///      a claim is open therefore take nothing when its reserve is released,
    ///      and bear their part of the loss when it is paid. With totalAssets()
    ///      as the entry price, a deposit made while the whole balance was
    ///      reserved bought nearly every share for a token amount (review N-14).
    ///      Fees are taken on the same basis as totalAssets(), so the two values
    ///      differ by the reserves alone.
    /// @return Vault assets before claim reserves, net of unearned premium and fees
    function entryAssets() public view returns (uint256) {
        return _assets(true);
    }

    /// @notice Shares minted for a deposit of `assets`, priced before claim reserves.
    /// @dev Rounds down, in favour of the vault. Same virtual-share offset as the
    ///      rest of the ERC-4626 math.
    /// @param assets USDC to deposit
    /// @return Shares the deposit mints
    function previewDeposit(uint256 assets) public view override returns (uint256) {
        return Math.mulDiv(assets, totalSupply() + 10 ** _decimalsOffset(), entryAssets() + 1, Math.Rounding.Floor);
    }

    /// @notice USDC taken to mint `shares`, priced before claim reserves.
    /// @dev Rounds up, in favour of the vault.
    /// @param shares Shares to mint
    /// @return USDC the mint takes
    function previewMint(uint256 shares) public view override returns (uint256) {
        return Math.mulDiv(shares, entryAssets() + 1, totalSupply() + 10 ** _decimalsOffset(), Math.Rounding.Ceil);
    }

    /// @notice Custom NAV formula:
    ///         totalAssets = balance - unearnedPremiums - pendingClaims - accruedFees
    ///         Floors at zero, never reverts.
    function totalAssets() public view override returns (uint256) {
        return _assets(false);
    }

    /// @dev One computation for both prices. Fees are always taken on the
    ///      assets after reserves (the pre-fee basis that breaks the circularity);
    ///      the result is given before or after the claim reserves. Floors at
    ///      zero, never reverts.
    function _assets(bool beforeReserves) internal view returns (uint256) {
        uint256 balance = _holdings();
        uint256 unearned = _totalUnearnedPremiums();
        uint256 gross = balance > unearned ? balance - unearned : 0;
        uint256 pending = totalPendingClaims;
        uint256 net = gross > pending ? gross - pending : 0;

        uint256 fees = _accruedFees(net);
        uint256 base = beforeReserves ? gross : net;
        return base > fees ? base - fees : 0;
    }

    /// @notice Cap withdrawals at available buffer. Blocked addresses are frozen.
    function maxWithdraw(address owner_) public view override returns (uint256) {
        // No capital leaves a paused vault, nor one with a claim awaiting a
        // decision: leaving then would hand the loss to those who stay (N-05).
        if (
            complianceRegistry.isBlocked(owner_) || _paused()
                || (claimManager != address(0) && IClaimHold(claimManager).exitsHeld(address(this)))
        ) return 0;
        uint256 userAssets = _convertToAssets(balanceOf(owner_), Math.Rounding.Floor);
        uint256 available = _availableBuffer();
        // Who gave notice is served first: the part of the buffer the queued
        // shares are worth is kept for the redemption queue (review N-04).
        address queue = complianceRegistry.exitQueue(address(this));
        if (owner_ != queue) {
            uint256 kept = _convertToAssets(balanceOf(queue), Math.Rounding.Ceil);
            available = available > kept ? available - kept : 0;
        }
        // What the venue cannot pay back now cannot leave now either.
        uint256 cash = _cash();
        uint256 locked = _lockedCash();
        uint256 liquid = (cash > locked ? cash - locked : 0)
            + (address(idleVenue) == address(0) ? 0 : idleVenue.maxWithdraw(address(this)));
        return Math.min(userAssets, Math.min(available, liquid));
    }

    /// @notice True once this vault has written a line on `portfolioId`. Never cleared.
    /// @param portfolioId Portfolio id in the PortfolioRegistry
    /// @return True when the vault underwrote it
    function underwrites(uint256 portfolioId) external view returns (bool) {
        return underwrittenSince[portfolioId] != 0;
    }

    /// @notice Cap redemptions at available buffer (in shares).
    function maxRedeem(address owner_) public view override returns (uint256) {
        uint256 maxAssets = maxWithdraw(owner_);
        return _convertToShares(maxAssets, Math.Rounding.Floor);
    }

    /// @dev Override deposit to accrue fees. A deposit commits nothing by itself:
    ///      capital is committed exclusively through allocateToPortfolio(), where
    ///      the buffer ratio is enforced (underwritingCapacity). Deposited but
    ///      unallocated capital remains withdrawable.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override pruneExpired {
        // Money enters only from a screened address. maxDeposit screens the
        // receiver; a payer who is somebody else is screened here (review N-03).
        if (caller != receiver) complianceRegistry.requireCanReceive(caller);

        _accrueFeesInternal();

        super._deposit(caller, receiver, assets, shares);
    }

    /// @dev Override withdraw to accrue fees, validate buffer, and update accounting.
    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
        pruneExpired
    {
        // Proceeds go to the holder or to a screened address, never to one that
        // was not screened or that the Sentinel has blocked (review N-03).
        if (receiver != owner_) complianceRegistry.requireCanReceive(receiver);

        _accrueFeesInternal();

        uint256 available = _availableBuffer();
        if (assets > available) {
            revert InsuranceVault__InsufficientBuffer(assets, available);
        }
        _keepCash(_lockedCash() + assets);

        super._withdraw(caller, receiver, owner_, assets, shares);
    }

    // --- Portfolio Allocation (Phase 3) ---

    /// @notice Underwriting capacity still available for portfolio allocation.
    ///         capacity = (balance - UPR - pendingClaims) * (1 - bufferRatio) - committed.
    ///         Keeps bufferRatioBps of free capital liquid at all times; UPR and
    ///         claim reserves are liabilities and never count as allocatable capital.
    function underwritingCapacity() public view returns (uint256) {
        uint256 balance = _holdings();
        uint256 liabilities = _totalUnearnedPremiums() + totalPendingClaims;
        if (balance <= liabilities) return 0;
        // The fee owed is not capital: it leaves for the treasury at the next
        // operation, so it is not counted as something that can be committed.
        uint256 net = balance - liabilities;
        uint256 fees = _accruedFees(net);
        if (net <= fees) return 0;
        uint256 free = net - fees;
        uint256 investable = free * (BASIS_POINTS - bufferRatioBps) / BASIS_POINTS;
        uint256 committed = totalPortfolioAllocated;
        return investable > committed ? investable - committed : 0;
    }

    /// @notice Commit vault capital to an APPROVED/ACTIVE portfolio.
    ///         Only the bound VaultAllocator contract (Phase 9.5).
    ///         Accounting-only commitment: USDC stays in the vault but is excluded
    ///         from the withdrawal buffer until deallocated.
    /// @param portfolioId Portfolio id in the PortfolioRegistry
    /// @param amount USDC amount to commit (6 decimals)
    function allocateToPortfolio(uint256 portfolioId, uint256 amount)
        external
        onlyVaultAllocator
        nonReentrant
        pruneExpired
    {
        _notPaused();
        if (amount == 0) revert InsuranceVault__InvalidParams();
        if (!portfolioRegistry.isAllocatable(portfolioId)) {
            revert InsuranceVault__PortfolioNotAllocatable(portfolioId);
        }

        (, uint256 reserved) = _accrueFees();

        uint256 capacity = underwritingCapacity();
        if (amount > capacity) revert InsuranceVault__AllocationExceedsCapacity(amount, capacity);

        PortfolioRegistry.Portfolio memory pf = portfolioRegistry.getPortfolio(portfolioId);
        uint256 newAllocation = portfolioAllocation[portfolioId] + amount;
        if (newAllocation > pf.coverageLimit) {
            revert InsuranceVault__AllocationExceedsCoverage(portfolioId, newAllocation, pf.coverageLimit);
        }
        // A dedicated vault backs one company only, and that company never
        // holds the role that approves portfolios: it would approve its own.
        if (dedicatedCedant != address(0)) {
            if (pf.cedant != dedicatedCedant) revert InsuranceVault__NotDedicatedCedant(portfolioId, pf.cedant);
            if (protocolRoles.hasRole(UNDERWRITING_CURATOR_ROLE, dedicatedCedant)) {
                revert InsuranceVault__CedantIsCurator(dedicatedCedant);
            }
        }

        portfolioAllocation[portfolioId] = newAllocation;
        totalPortfolioAllocated += amount;
        if (!_portfolioTracked[portfolioId]) {
            _portfolioTracked[portfolioId] = true;
            _allocatedPortfolioIds.push(portfolioId);
        }
        // Committing capital puts this vault on risk for the portfolio, and keeps
        // it on risk for losses during cover even after the allocation unwinds.
        if (underwrittenSince[portfolioId] == 0) {
            underwrittenSince[portfolioId] = uint64(block.timestamp);
            emit PortfolioUnderwritten(portfolioId);
        }

        emit PortfolioAllocated(portfolioId, amount, newAllocation);

        // A line is backed by cash in hand: what the venue holds comes back first.
        _keepCash(reserved + amount);

        // The fee leaves last, once the line is written. The capacity above left
        // it out, so the cash to pay it is still free after this commitment.
        _forwardFees(reserved + amount);
    }

    /// @notice Release committed capital from a portfolio.
    ///         Only the bound VaultAllocator contract (Phase 9.5).
    ///         No isAllocatable() check: deallocation is a risk-reduction action and
    ///         must remain possible for PAUSED/EXPIRED portfolios.
    function deallocateFromPortfolio(uint256 portfolioId, uint256 amount) external onlyVaultAllocator pruneExpired {
        if (amount == 0) revert InsuranceVault__InvalidParams();
        uint256 allocated = portfolioAllocation[portfolioId];
        if (amount > allocated) {
            revert InsuranceVault__DeallocationExceedsAllocation(portfolioId, amount, allocated);
        }

        (, uint256 reserved) = _accrueFees();

        uint256 newAllocation = allocated - amount;
        portfolioAllocation[portfolioId] = newAllocation;
        totalPortfolioAllocated -= amount;

        emit PortfolioDeallocated(portfolioId, amount, newAllocation);

        // The fee leaves last: the cash this release frees can pay it at once.
        _forwardFees(reserved - amount);
    }

    /// @notice Record an LP-quota premium for a portfolio and pull the USDC in.
    ///         Only PREMIUM_DEPOSITOR_ROLE -- in production this role is granted to
    ///         the PremiumDistributor contract, which forwards the post-split LP quota.
    ///         The amount enters UPR and is earned linearly over the portfolio
    ///         coverage window [inceptionTime, expiryTime], on the time of the chain.
    /// @param portfolioId Portfolio id in the PortfolioRegistry
    /// @param amount LP-quota premium in USDC (6 decimals)
    function recordPortfolioPremium(uint256 portfolioId, uint256 amount)
        external
        onlyProtocolRole(PREMIUM_DEPOSITOR_ROLE)
        pruneExpired
    {
        if (amount == 0) revert InsuranceVault__InvalidParams();
        if (!portfolioRegistry.isAllocatable(portfolioId)) {
            revert InsuranceVault__PortfolioNotAllocatable(portfolioId);
        }
        // A vault covers only the line it allocated, so it takes premium only
        // where it holds one: premium with no line would buy no cover.
        if (portfolioAllocation[portfolioId] == 0) revert InsuranceVault__NoLineOnPortfolio(portfolioId);
        _notPaused();

        (, uint256 reserved) = _accrueFees();

        // The premium is earned from now to the end of the cover, not from its
        // start. Earned from the start, a premium collected mid-cover was partly
        // earned at once: the share price jumped in this transaction, and whoever
        // had deposited a moment before took part of it (review N-08).
        _premiumUnearned[portfolioId] = _portfolioUnearned(portfolioId) + amount;
        PremiumClock storage clock = _premiumClock[portfolioId];
        clock.unearnedFrom = uint64(block.timestamp);
        if (clock.expiry == 0) {
            PortfolioRegistry.Portfolio memory pf = portfolioRegistry.getPortfolio(portfolioId);
            clock.inception = pf.inceptionTime;
            clock.expiry = pf.expiryTime;
        }

        portfolioPremium[portfolioId] += amount;
        if (!_premiumPortfolioTracked[portfolioId]) {
            if (_premiumPortfolioIds.length >= MAX_PREMIUM_PORTFOLIOS) {
                revert InsuranceVault__PremiumQueueFull(MAX_PREMIUM_PORTFOLIOS);
            }
            _premiumPortfolioTracked[portfolioId] = true;
            _premiumPortfolioIds.push(portfolioId);
        }
        totalPremiumReceived += amount;

        // The fee is sent out of the cash that was free before this premium. The
        // premium frees none: it adds as much to what is reserved as to the
        // balance. After this, only pulling it in remains.
        _forwardFees(reserved);

        IERC20(asset()).safeTransferFrom(msg.sender, address(this), amount);

        emit PortfolioPremiumRecorded(portfolioId, msg.sender, amount);
    }

    // --- Portfolio Claim Path (Phase 7; callable only by the bound ClaimManager) ---

    /// @notice Bind the ClaimManager contract.
    /// @dev OWNER_ROLE may set or rebind at any time. VAULT_FACTORY_ROLE may bind
    ///      ONLY while unset, which is how the factory wires a vault it just
    ///      deployed. Before this, `_create` deployed the vault and stopped: the
    ///      new vault's `claimManager` stayed at address(0), `onlyClaimManager`
    ///      admitted nobody (`msg.sender` is never the zero address), and the
    ///      vault still took LP deposits against cover it could not pay. Repair
    ///      needed the global OWNER_ROLE, which the creating curator does not
    ///      hold — so the gap was silent and outlived the transaction that
    ///      created it. Bind-once keeps the factory unable to displace a manager
    ///      that governance has already chosen.
    function setClaimManager(address claimManager_) external {
        bool isOwner = protocolRoles.hasRole(OWNER_ROLE, msg.sender);
        bool isFactoryBootstrap = claimManager == address(0) && protocolRoles.hasRole(VAULT_FACTORY_ROLE, msg.sender);
        if (!isOwner && !isFactoryBootstrap) revert InsuranceVault__UnauthorizedCaller(msg.sender);

        claimManager = claimManager_;
        emit ClaimManagerUpdated(claimManager_);
    }

    /// @notice Assign a syndicate (curator) to a vault that has none.
    /// @dev Deliberately ONE-WAY: it only writes when `vaultManager` is unset,
    ///      so an incumbent syndicate can never be displaced by a single call.
    ///      Reassigning a curated vault is a governance decision that must be
    ///      designed with its own migration path, not smuggled in through this
    ///      setter. Gated on OWNER_ROLE, which the timelock holds in phase 1 —
    ///      so assignment goes through schedule -> delay -> execute like every
    ///      other risk-relevant action. Touches no accounting: shares, buffer,
    ///      reserves and every compliance gate are unaffected.
    /// @param syndicate The candidate curator; must already hold
    ///        UNDERWRITING_CURATOR_ROLE in ProtocolRoles.
    function assignSyndicate(address syndicate) external onlyProtocolRole(OWNER_ROLE) {
        if (vaultManager != address(0)) revert InsuranceVault__AlreadyCurated(vaultManager);
        if (syndicate == address(0)) revert InsuranceVault__InvalidParams();
        // The company a vault is dedicated to never curates it: the underwriting
        // fee on its own premium would come straight back to it.
        if (syndicate == dedicatedCedant) revert InsuranceVault__CedantIsCurator(syndicate);
        if (!protocolRoles.hasRole(UNDERWRITING_CURATOR_ROLE, syndicate)) {
            revert InsuranceVault__NotACurator(syndicate);
        }
        vaultManager = syndicate;
        emit SyndicateAssigned(syndicate, msg.sender);
    }

    /// @notice True when no syndicate curates this vault yet.
    function isAwaitingCuration() external view returns (bool) {
        return vaultManager == address(0);
    }

    /// @notice Bind the VaultAllocator contract. Only OWNER_ROLE.
    function setVaultAllocator(address vaultAllocator_) external onlyProtocolRole(OWNER_ROLE) {
        vaultAllocator = vaultAllocator_;
        emit VaultAllocatorUpdated(vaultAllocator_);
    }

    /// @notice Reserve USDC for an approved portfolio claim. Only ClaimManager.
    ///         INSOLVENCY GUARD: the reserve must be fully backed by vault cash
    ///         net of UPR (a liability) and existing claim reserves. The portion
    ///         of the portfolio's committed allocation absorbed by the claim is
    ///         released (capital converts from underwriting commitment to reserve).
    function reservePortfolioClaim(uint256 claimId, uint256 portfolioId, uint256 amount)
        external
        onlyClaimManager
        nonReentrant
    {
        if (amount == 0) revert InsuranceVault__InvalidParams();
        _notPaused();

        // The fee is booked here and not sent. A claim comes before a fee that
        // has not left the vault, and may be reserved out of the cash that fee
        // would have been paid with.
        (uint256 balance, uint256 reserved) = _accrueFees();
        uint256 liabilities = reserved - totalPortfolioAllocated;
        uint256 freeFunds = balance > liabilities ? balance - liabilities : 0;
        if (amount > freeFunds) {
            revert InsuranceVault__ClaimReserveInsufficientFunds(amount, freeFunds);
        }

        // Convert committed underwriting capital into claim reserve (up to the claim).
        uint256 allocationReleased = portfolioAllocation[portfolioId];
        if (allocationReleased > amount) allocationReleased = amount;
        if (allocationReleased > 0) {
            // Kept until the claim is paid or released. Both fit: the part is at
            // most 1e18, the claim at most the USDC held by the vault.
            _lineUse[claimId] = LineUse({
                part: uint128(allocationReleased * 1e18 / portfolioAllocation[portfolioId]), claim: uint128(amount)
            });
            portfolioAllocation[portfolioId] -= allocationReleased;
            totalPortfolioAllocated -= allocationReleased;
        }

        totalPendingClaims += amount;

        // A claim reserve is held in cash: what the venue holds comes back first.
        _keepCash(liabilities + amount);

        emit PortfolioClaimReserved(claimId, portfolioId, amount, allocationReleased);
    }

    /// @notice Release a claim reserve (claim rejected after approval). Only ClaimManager.
    ///         The released amount returns to the liquid buffer; the previously
    ///         absorbed allocation is NOT restored (conservative: re-allocation
    ///         must go through the allocator strategy again).
    function releasePortfolioClaimReserve(uint256 claimId, uint256 portfolioId, uint256 amount)
        external
        onlyClaimManager
    {
        if (amount == 0) revert InsuranceVault__InvalidParams();
        if (amount > totalPendingClaims) {
            revert InsuranceVault__ClaimReserveUnderflow(amount, totalPendingClaims);
        }
        totalPendingClaims -= amount;
        delete _lineUse[claimId];
        emit PortfolioClaimReserveReleased(claimId, portfolioId, amount);
    }

    /// @notice Pay a reserved portfolio claim. Only ClaimManager. CEI + reentrancy
    ///         guard; the payout can never exceed the standing claim reserve.
    function payPortfolioClaim(uint256 claimId, uint256 portfolioId, address to, uint256 amount)
        external
        onlyClaimManager
        nonReentrant
    {
        if (to == address(0) || amount == 0) revert InsuranceVault__InvalidParams();
        if (amount > totalPendingClaims) {
            revert InsuranceVault__ClaimReserveUnderflow(amount, totalPendingClaims);
        }
        _notPaused();

        // Booked, not sent: paying a claim frees no cash for a fee.
        _accrueFees();

        // SECURITY: state changes BEFORE any external call (CEI).
        totalPendingClaims -= amount;
        _earnOnClaim(claimId, portfolioId);

        // This payment and every other claim reserve are in cash before anything leaves.
        _keepCash(totalPendingClaims + amount);
        IERC20(asset()).safeTransfer(to, amount);

        emit PortfolioClaimPaid(claimId, portfolioId, to, amount);
    }

    // --- Free cash at work ---

    /// @notice Names the venue where free cash earns interest, and the most of the
    ///         free capital that may sit there. Only OWNER_ROLE. Zero removes it.
    ///         The old venue must hold nothing of the vault's when it is changed.
    /// @param venue ERC-4626 vault on the same asset, or zero
    /// @param maxBps Most of the free capital that may be placed, in bps
    function setIdleVenue(address venue, uint256 maxBps) external onlyProtocolRole(OWNER_ROLE) {
        if (maxBps > BASIS_POINTS) revert InsuranceVault__InvalidParams();
        IERC4626 old = idleVenue;
        // The old venue must hold nothing of the vault's; the new one, the same asset.
        if (
            (venue != address(old) && address(old) != address(0) && old.balanceOf(address(this)) != 0)
                || (venue != address(0) && IERC4626(venue).asset() != asset())
        ) revert InsuranceVault__InvalidParams();
        idleVenue = IERC4626(venue);
        idleMaxBps = venue == address(0) ? 0 : maxBps;
        emit IdleVenueSet(venue, idleMaxBps);
    }

    /// @notice Places `assets` of free cash in the venue. Only ALLOCATOR_ROLE.
    /// @param assets USDC to place (6 decimals), at most `idleRoom()`
    function investIdle(uint256 assets) external onlyProtocolRole(ALLOCATOR_ROLE) nonReentrant pruneExpired {
        _notPaused();
        if (assets == 0) revert InsuranceVault__InvalidParams();
        _accrueFeesInternal();
        uint256 allowed = idleRoom();
        if (assets > allowed) revert InsuranceVault__IdleNotAllowed(assets, allowed);
        IERC4626 venue = idleVenue;
        IERC20(asset()).forceApprove(address(venue), assets);
        uint256 shares = venue.deposit(assets, address(this));
        emit IdleInvested(assets, shares);
    }

    /// @notice Brings `assets` back from the venue; `type(uint256).max` brings all
    ///         it can pay now. The venue refuses more than it can pay. ALLOCATOR_ROLE or SENTINEL_ROLE, also while paused:
    ///         it only reduces risk.
    /// @param assets USDC to bring back (6 decimals)
    function divestIdle(uint256 assets) external nonReentrant {
        if (!protocolRoles.hasRole(ALLOCATOR_ROLE, msg.sender) && !protocolRoles.hasRole(SENTINEL_ROLE, msg.sender)) {
            revert InsuranceVault__UnauthorizedCaller(msg.sender);
        }
        IERC4626 venue = idleVenue;
        uint256 shares;
        // All of it goes by shares: by amount, the interest booked on the way would
        // leave some behind, and a venue that holds any can never be replaced.
        if (assets == type(uint256).max) {
            shares = venue.maxRedeem(address(this));
            assets = venue.redeem(shares, address(this), address(this));
        } else {
            // The venue refuses more than it can pay; a missing venue fails the call.
            shares = venue.withdraw(assets, address(this), address(this));
        }
        emit IdleDivested(assets, shares);
    }

    /// @notice What the venue would pay now for the vault's position; zero when it
    ///         cannot be read.
    /// @return USDC (6 decimals)
    function idleInvested() public view returns (uint256) {
        IERC4626 venue = idleVenue;
        if (address(venue) == address(0)) return 0;
        try venue.previewRedeem(venue.balanceOf(address(this))) returns (uint256 assets) {
            return assets;
        } catch {
            return 0;
        }
    }

    /// @notice How much more free cash may be placed in the venue now: within the
    ///         limit on the free capital and out of cash that backs nothing.
    /// @return USDC (6 decimals)
    function idleRoom() public view returns (uint256) {
        IERC4626 venue = idleVenue;
        if (address(venue) == address(0) || _paused()) return 0;
        uint256 cash = _cash();
        uint256 locked = _lockedCash();
        if (cash <= locked) return 0;
        uint256 freeCash = cash - locked;
        uint256 invested = idleInvested();
        uint256 cap = (freeCash + invested) * idleMaxBps / BASIS_POINTS;
        // Never above the free cash: the cap is at most free cash plus what is already
        // lent, since idleMaxBps is at most 100%. What the venue does not accept, its
        // deposit refuses.
        return cap > invested ? cap - invested : 0;
    }

    /// @notice Set the vault deposit cap (UNCAPPED = 0 disables). Only OWNER_ROLE.
    function setDepositCap(uint256 newCap) external onlyProtocolRole(OWNER_ROLE) {
        depositCap = newCap;
        emit DepositCapUpdated(newCap);
    }

    // --- Fee Management ---

    /// @notice Withdraw the fees held in the vault to a recipient. Only OWNER_ROLE.
    /// @dev Fees are sent to the protocol treasury by themselves, at every
    ///      operation of the vault. What is held here is what was not: no
    ///      treasury was named, it could not receive, or the vault was paused.
    ///      Collected under the same limit they are sent under: out of cash that
    ///      is neither reserved nor committed. What exceeds it stays accrued.
    /// @param recipient Address to receive the fees
    function claimFees(address recipient) external onlyProtocolRole(OWNER_ROLE) {
        _notPaused();
        (, uint256 reserved) = _accrueFees();

        uint256 fees = accumulatedFees;
        uint256 amount = _payableFees(fees, _cash(), reserved);
        if (amount == 0) revert InsuranceVault__NoFeesToClaim();

        accumulatedFees = fees - amount;

        IERC20(asset()).safeTransfer(recipient, amount);

        emit FeesCollected(recipient, amount);
    }

    // --- Frontend View Helpers ---

    /// @notice Aggregated vault info for frontend (reduces RPC calls).
    /// @dev The tuple keeps the shape it has always had. Its last two slots now carry
    ///      the figures of the portfolio path: the capital committed to lines, and
    ///      the number of portfolios the vault has written a line on.
    function getVaultInfo()
        external
        view
        returns (
            string memory name,
            address manager,
            uint256 assets,
            uint256 shares,
            uint256 sharePrice,
            uint256 bufferBps,
            uint256 feeBps,
            uint256 availableBuffer,
            uint256 deployedCapital,
            uint256 portfolioCount
        )
    {
        uint256 totalShares = totalSupply();
        uint256 totalAssetsVal = totalAssets();

        // sharePrice in USDC decimals (6 decimals precision)
        // If no shares, price is 1:1 (1e6 = $1.00)
        uint256 price = totalShares > 0 ? (totalAssetsVal * 1e18) / totalShares : 1e6;

        return (
            vaultName,
            vaultManager,
            totalAssetsVal,
            totalShares,
            price,
            bufferRatioBps,
            managementFeeBps,
            _availableBuffer(),
            totalPortfolioAllocated,
            _allocatedPortfolioIds.length
        );
    }

    /// @notice Portfolio ids that have (or had) capital committed.
    function getAllocatedPortfolios() external view returns (uint256[] memory) {
        return _allocatedPortfolioIds;
    }

    /// @notice Aggregated hardening accounting for frontend/indexer.
    /// @dev The fourth slot measured the per-policy path, which was removed: it is
    ///      always zero, and is kept so the tuple and the lens keep their shape.
    ///      The capital committed to underwriting is `portfolioAllocated`.
    function getVaultAccounting()
        external
        view
        returns (
            uint256 balance,
            uint256 unearnedPremiums,
            uint256 pendingClaims,
            uint256 deployedCapital,
            uint256 portfolioAllocated,
            uint256 availableBuffer,
            uint256 capacity,
            uint256 cap
        )
    {
        return (
            IERC20(asset()).balanceOf(address(this)),
            _totalUnearnedPremiums(),
            totalPendingClaims,
            0,
            totalPortfolioAllocated,
            _availableBuffer(),
            underwritingCapacity(),
            depositCap
        );
    }

    // --- Internal Helpers ---

    /// @dev Total unearned premium: the sum over the portfolios still earning.
    ///      Bounded by MAX_PREMIUM_PORTFOLIOS; a portfolio past its cover contributes
    ///      zero and is pruned on the next state change. Reads storage only: no
    ///      call leaves the vault, so the cost per portfolio is two slots.
    function _totalUnearnedPremiums() internal view returns (uint256 total) {
        for (uint256 i = 0; i < _premiumPortfolioIds.length; i++) {
            total += _portfolioUnearned(_premiumPortfolioIds[i]);
        }
    }

    /// @dev Unearned portion of a portfolio's LP-quota premium. Liability: rounds UP.
    ///      What was left to earn at the last collection is earned in a straight
    ///      line from then (or from the start of the cover, if it was collected
    ///      before) to the end of the cover. Uses real block.timestamp
    ///      (PortfolioRegistry convention) and the cover dates copied from the
    ///      registry when the portfolio first paid premium.
    function _portfolioUnearned(uint256 portfolioId) internal view returns (uint256) {
        uint256 amt = _premiumUnearned[portfolioId];
        if (amt == 0) return 0;

        PremiumClock memory clock = _premiumClock[portfolioId];
        uint64 nowTs = uint64(block.timestamp);
        if (nowTs >= clock.expiry) return 0;
        uint64 from = clock.unearnedFrom;
        if (from < clock.inception) from = clock.inception;
        if (nowTs <= from) return amt;
        return Math.mulDiv(amt, clock.expiry - nowTs, clock.expiry - from, Math.Rounding.Ceil);
    }

    /// @dev Earns the premium of the part of the line a paid claim has consumed.
    ///      That cover is used up: there is no risk left to earn its premium
    ///      against. Never more than the claim, so paying one cannot raise the
    ///      price above what it was before the loss. Once per claim, however many
    ///      transfers its payment takes.
    function _earnOnClaim(uint256 claimId, uint256 portfolioId) internal {
        LineUse memory use = _lineUse[claimId];
        if (use.part == 0) return;
        delete _lineUse[claimId];

        uint256 unearned = _portfolioUnearned(portfolioId);
        uint256 earned = Math.min(Math.mulDiv(unearned, use.part, 1e18), use.claim);
        if (earned == 0) return;

        // What is left goes on being earned from now to the end of the cover.
        _premiumUnearned[portfolioId] = unearned - earned;
        _premiumClock[portfolioId].unearnedFrom = uint64(block.timestamp);
        emit PremiumEarnedOnClaim(claimId, portfolioId, earned);
    }

    /// @dev Reverts while the Sentinel holds this vault paused (review N-06). The
    ///      switch lives in the ComplianceRegistry, with the Sentinel's controls.
    function _notPaused() internal view {
        if (_paused()) revert InsuranceVault__Paused();
    }

    /// @dev True while the Sentinel holds this vault paused.
    function _paused() internal view returns (bool) {
        return complianceRegistry.vaultPaused(address(this));
    }

    /// @dev Calculate accrued fees using pre-fee basis to break circularity.
    /// @param preFeeAssets Pre-fee asset value (balance - unearned - pending)
    /// @return Total accrued fees (accumulated + newly accrued)
    function _accruedFees(uint256 preFeeAssets) internal view returns (uint256) {
        (uint256 fees,) = _feesDue(preFeeAssets);
        return accumulatedFees + fees;
    }

    /// @dev The fee accrued since the last accrual. It is charged on what the
    ///      providers own: a fee already accrued and still in the vault is the
    ///      protocol's, and bears no fee of its own. Charged on the whole cash,
    ///      a fee that could not be sent grew on itself, and the growth came
    ///      out of the providers.
    ///
    ///      The performance fee comes after the management fee, on what is then
    ///      left to the providers. It is a share of the gain above the mark grown
    ///      at the hurdle since the mark was set: nothing is due while the price
    ///      of a share is below that level, so a loss must be recovered, and the
    ///      hurdle earned on top, before a fee is taken again. Both fees are in
    ///      every price the vault quotes, so a share never changes price when the
    ///      fee is booked.
    /// @param preFeeAssets Pre-fee asset value (balance - unearned - pending)
    /// @return fees Management and performance fee accrued since the last accrual
    /// @return mark The high-water mark to set, or zero to leave it as it is
    function _feesDue(uint256 preFeeAssets) internal view returns (uint256 fees, uint256 mark) {
        uint256 owed = accumulatedFees;
        uint256 basis = preFeeAssets > owed ? preFeeAssets - owed : 0;
        fees = basis * managementFeeBps * (block.timestamp - lastFeeTimestamp) / (BASIS_POINTS * SECONDS_PER_YEAR);
        if (performanceFeeBps == 0) return (fees, 0);

        uint256 supply = totalSupply();
        // A vault with no shares has no price to defend: the mark starts again.
        if (supply == 0) return (fees, PRICE_UNIT / 10 ** _decimalsOffset());

        // The price is the one shares are issued and redeemed at: net assets plus one over
        // shares plus the virtual ones. Without them the few shares left when everybody
        // has gone would read as an enormous price, and leave a mark nobody could reach.
        uint256 nav = (basis > fees ? basis - fees : 0) + 1;
        supply += 10 ** _decimalsOffset();
        uint256 price = Math.mulDiv(nav, PRICE_UNIT, supply);
        // The price a share must exceed before a fee is due: the mark, grown at the hurdle.
        // Rounded up: the level is a liability of the fee, not of the providers.
        uint256 year = BASIS_POINTS * SECONDS_PER_YEAR;
        uint256 level = Math.mulDiv(
            highWaterMark, year + hurdleBps * (block.timestamp - highWaterMarkTime), year, Math.Rounding.Ceil
        );
        if (price <= level) return (fees, 0);
        // Compared as prices, not as amounts, so that the mark follows every rise above the
        // level, also one worth less than a unit of the asset or too small to bear a fee.
        // Left behind, the mark would be below the price the next provider enters at, and
        // that provider's capital would be charged for a rise it never had. The fee is
        // rounded down: at most one unit per booking stays with the providers.
        uint256 performance = Math.mulDiv(price - level, supply * performanceFeeBps, PRICE_UNIT * BASIS_POINTS);
        fees += performance;
        mark = Math.mulDiv(nav - performance, PRICE_UNIT, supply);
        // The division above rounds down: the mark never goes back.
        if (mark < highWaterMark) mark = highWaterMark;
    }

    /// @dev Accrue fees to storage, then send them to the protocol treasury. Used
    ///      by deposits and withdrawals, which change nothing of the vault's own
    ///      before handing over to the share accounting. The operations that do
    ///      write state book the fee first and send it after their own effects;
    ///      the claim path books it and sends nothing. Either way a fee does not
    ///      sit in the vault longer than the time between two operations.
    function _accrueFeesInternal() internal {
        (, uint256 reserved) = _accrueFees();
        _forwardFees(reserved);
    }

    /// @dev Accrue fees to storage.
    /// @return balance The vault's USDC, as read here
    /// @return reserved What of it is not free: unearned premium, claim reserves
    ///         and capital committed to lines
    function _accrueFees() internal returns (uint256 balance, uint256 reserved) {
        balance = _holdings();
        uint256 unearned = _totalUnearnedPremiums();
        uint256 pending = totalPendingClaims;
        uint256 preFeeAssets = balance > unearned + pending ? balance - unearned - pending : 0;

        (uint256 fees, uint256 mark) = _feesDue(preFeeAssets);
        accumulatedFees += fees;
        lastFeeTimestamp = block.timestamp;
        if (mark != 0) {
            highWaterMarkTime = block.timestamp;
            if (mark != highWaterMark) {
                highWaterMark = mark;
                emit HighWaterMarkSet(mark);
            }
        }

        reserved = unearned + pending + totalPortfolioAllocated;
    }

    /// @dev What of the fees owed can be paid now: no more than the cash that is
    ///      neither reserved nor committed.
    function _payableFees(uint256 fees, uint256 balance, uint256 reserved) internal pure returns (uint256) {
        uint256 free = balance > reserved ? balance - reserved : 0;
        return fees < free ? fees : free;
    }

    /// @dev Sends the accrued fees to the protocol treasury. Paid only out of cash
    ///      that is neither reserved nor committed, so a fee never takes what
    ///      backs a claim, an unearned premium or a line; what cannot be paid
    ///      stays accrued and is tried again at the next operation. Nothing is
    ///      sent while no treasury is named or the vault is paused. A treasury
    ///      that cannot receive must not stop a provider from leaving, so the
    ///      transfer reports failure instead of reverting.
    /// @param reserved What of the vault's USDC is reserved or committed once the operation is done
    function _forwardFees(uint256 reserved) internal {
        uint256 fees = accumulatedFees;
        if (fees == 0) return;
        address treasury = protocolRoles.treasury();
        if (treasury == address(0) || _paused()) return;

        // Paid from cash in hand only: the venue is not drawn to pay a fee.
        uint256 amount = _payableFees(fees, _cash(), reserved);
        if (amount == 0) return;

        // Effect first: the amount comes off what is owed before it is sent.
        accumulatedFees = fees - amount;

        // The call is to the settlement asset of the vault, fixed at construction.
        // Its outcome is read, and decides whether the amount goes back to what is owed.
        // slither-disable-next-line low-level-calls
        (bool ok, bytes memory ret) = asset().call(abi.encodeCall(IERC20.transfer, (treasury, amount)));
        if (ok && (ret.length == 0 || (ret.length == 32 && abi.decode(ret, (bool))))) {
            emit FeesCollected(treasury, amount);
        } else {
            // Written after the call because it depends on it: a transfer that must
            // not revert can be accounted for only once its outcome is known. What
            // is put back is the amount taken off above and nothing else, whatever
            // happened in between.
            // slither-disable-next-line reentrancy-no-eth
            accumulatedFees += amount;
            emit FeeForwardFailed(treasury, amount);
        }
    }

    /// @dev Calculate available buffer for withdrawals.
    ///      buffer = balance - pendingClaims - portfolioAllocated - UPR - fees owed.
    ///      UPR is a liability (unearned premium cash) and committed underwriting
    ///      capital is locked: neither may ever be consumed by LP withdrawals.
    ///      The fee owed is not the providers' either: it is sent to the treasury
    ///      at the next operation, and what a view promises must still be there
    ///      once that has happened.
    function _availableBuffer() internal view returns (uint256) {
        uint256 balance = _holdings();
        uint256 reserved = _lockedCash();
        if (balance <= reserved) return 0;
        return balance - reserved;
    }

    /// @dev What must stay in the vault as USDC: unearned premium, claim reserves,
    ///      capital committed to lines and fees owed. Never placed in the venue.
    function _lockedCash() internal view returns (uint256) {
        uint256 unearned = _totalUnearnedPremiums();
        uint256 pending = totalPendingClaims;
        uint256 balance = _holdings();
        uint256 net = balance > unearned + pending ? balance - unearned - pending : 0;
        return pending + totalPortfolioAllocated + unearned + _accruedFees(net);
    }

    /// @dev The vault's USDC in hand.
    function _cash() internal view returns (uint256) {
        return IERC20(asset()).balanceOf(address(this));
    }

    /// @dev Cash in hand plus what the venue would pay for the vault's position.
    function _holdings() internal view returns (uint256) {
        return _cash() + idleInvested();
    }

    /// @dev Brings cash back from the venue until the vault holds `needed` USDC.
    ///      Reverts when the venue cannot pay it now: nothing that must be paid in
    ///      cash is ever left without it.
    function _keepCash(uint256 needed) internal {
        uint256 cash = _cash();
        if (cash >= needed) return;
        uint256 short = needed - cash;
        IERC4626 venue = idleVenue;
        uint256 available = address(venue) == address(0) ? 0 : venue.maxWithdraw(address(this));
        if (short > available) revert InsuranceVault__IdleShortfall(short, available);
        uint256 shares = venue.withdraw(short, address(this), address(this));
        emit IdleDivested(short, shares);
    }

    /// @dev Drop portfolios whose coverage window has fully elapsed (UPR == 0)
    ///      from the bounded premium-bearing set. Swap-and-pop, iterate by index.
    function _prunePremiumPortfolios() internal {
        uint256 i = 0;
        while (i < _premiumPortfolioIds.length) {
            uint256 portfolioId = _premiumPortfolioIds[i];
            if (uint64(block.timestamp) >= _premiumClock[portfolioId].expiry) {
                _premiumPortfolioTracked[portfolioId] = false;
                uint256 last = _premiumPortfolioIds.length - 1;
                _premiumPortfolioIds[i] = _premiumPortfolioIds[last];
                _premiumPortfolioIds.pop();
                // do not advance i: the swapped-in element must be checked
            } else {
                i++;
            }
        }
    }
}

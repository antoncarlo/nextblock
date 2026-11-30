// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {PolicyRegistry} from "./PolicyRegistry.sol";
import {ClaimReceipt} from "./ClaimReceipt.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "./ProtocolRoles.sol";
import {IComplianceRegistry} from "./ComplianceRegistry.sol";
import {PortfolioRegistry} from "./PortfolioRegistry.sol";

/// @notice What the vault asks its claim manager before letting capital out.
interface IClaimHold {
    /// @notice True while a claim against `vault` awaits a decision.
    function exitsHeld(address vault) external view returns (bool);
}

/// @title InsuranceVault
/// @notice ERC-4626 vault holding investor deposits + insurer premiums.
///         Tracks NAV via totalAssets(). SECURITY (Phase 9.5): the legacy demo
///         claim paths (checkClaim/reportEvent/submitClaim/exerciseClaim) were
///         REMOVED — the ONLY claim flow is the institutional ClaimManager path
///         (reservePortfolioClaim / payPortfolioClaim, bound address), which is
///         committee-gated with a mandatory dispute window upstream.
/// @dev totalAssets() = USDC.balanceOf(vault) - unearnedPremiums - pendingClaims - accruedFees
///      Uses virtual shares offset (_decimalsOffset = 12) to prevent first-deposit inflation attack.
///      Access control: every permissioned function is gated on-chain through the
///      central ProtocolRoles manager. Per-vault identity bindings (vaultManager,
///      insurerAdmin, oracleReporter) are preserved on top of the global roles.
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

    /// @notice depositCap value meaning "no cap configured".
    uint256 public constant UNCAPPED = 0;

    /// @notice Morpho-style queue caps on the number of CONCURRENTLY ACTIVE
    ///         positions a vault iterates, so UPR accounting and the expiry
    ///         sweep can never hit the block gas limit as the protocol scales.
    ///         These are ACTIVE caps, NOT lifetime caps: matured positions are
    ///         pruned (swap-and-pop) on the next state-changing call, freeing a
    ///         slot, so a long-lived vault can roll over far more than 64
    ///         policies/portfolios over its lifetime.
    uint256 public constant MAX_ACTIVE_POLICIES = 64;
    /// @notice Bound on tracked premium portfolios (keeps loops gas-bounded).
    uint256 public constant MAX_PREMIUM_PORTFOLIOS = 64;

    // --- Structs ---
    struct VaultPolicy {
        uint256 policyId;
        uint256 allocationWeight; // Basis points (sum should = 10000)
        uint256 premiumDeposited; // Actual USDC deposited for this policy
        uint256 coverageAmount; // This vault's coverage for this policy
        bool claimed; // Per-vault claim status
        uint256 claimAmount; // Amount claimed (0 if not claimed)
    }

    // --- State ---
    /// @notice Legacy demo: policy ids held by the vault.
    uint256[] public policyIds;
    /// @notice Legacy demo: per-policy data.
    mapping(uint256 => VaultPolicy) public vaultPolicies;
    /// @notice Legacy demo: policy membership flag.
    mapping(uint256 => bool) public policyAdded;

    /// @notice Legacy demo: sum of policy allocation weights.
    uint256 public totalAllocationWeight;
    /// @notice USDC reserved for approved-but-unpaid claims.
    uint256 public totalPendingClaims;
    /// @notice USDC earmarked to active portfolio allocations.
    uint256 public totalDeployedCapital;
    /// @notice Liquidity buffer ratio in bps (e.g. 2000 = 20%).
    uint256 public bufferRatioBps; // 2000 = 20%, 1500 = 15%
    /// @notice Annual management fee in bps.
    uint256 public managementFeeBps; // 50 = 0.5%, 100 = 1%
    /// @notice Management fees accrued and not yet collected.
    uint256 public accumulatedFees;
    /// @notice Timestamp of the last fee accrual.
    uint256 public lastFeeTimestamp;
    /// @notice Human-readable vault display name.
    string public vaultName;
    /// @notice Syndicate manager address (operational owner).
    address public vaultManager;

    // --- References ---
    /// @notice Policy registry + protocol clock source.
    PolicyRegistry public registry;
    /// @notice Soulbound receipt NFT used on the claim payout path.
    ClaimReceipt public claimReceipt;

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
    mapping(uint256 => bool) public underwrites;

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
    mapping(uint256 => uint64) private _premiumUnearnedFrom;

    uint256[] private _premiumPortfolioIds;
    mapping(uint256 => bool) private _premiumPortfolioTracked;

    /// @notice Policies CURRENTLY active in the vault (added, not yet expired).
    ///         MAX_ACTIVE_POLICIES caps the size of THIS set, not the lifetime
    ///         count: expired policies are pruned (swap-and-pop) on the next
    ///         state-changing call, freeing capacity for new ones. The expiry
    ///         sweep iterates this set, so it is strictly bounded regardless of
    ///         how many policies the vault has handled over its lifetime.
    ///         `policyIds` remains the append-only historical/public record.
    uint256[] private _activePolicyIds;
    mapping(uint256 => bool) private _activePolicyTracked;

    /// @notice Premium-bearing subset of the active policies, still accruing
    ///         UPR. The UPR calculation iterates THIS set (a subset of
    ///         _activePolicyIds, hence also bounded), pruned on expiry.
    uint256[] private _premiumPolicyIds;
    mapping(uint256 => bool) private _premiumPolicyTracked;

    /// @notice Monotonic accumulator of all premium ever received (policy +
    ///         portfolio). Incremental O(1) ceiling: UPR can never exceed it.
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

    // --- Events ---
    /// @notice Legacy demo: policy added to the vault.
    event PolicyAdded(uint256 indexed policyId, uint256 allocationWeight);
    /// @notice Legacy demo: premium credited for a policy.
    event PremiumDeposited(uint256 indexed policyId, uint256 amount);
    /// @notice Legacy demo: policy expired.
    event PolicyExpired(uint256 indexed policyId);
    /// @notice Emitted when accrued management fees are collected.
    event FeesCollected(address indexed recipient, uint256 amount);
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

    // --- Errors ---
    /// @notice Legacy demo: policy is not ACTIVE.
    error InsuranceVault__PolicyNotActive(uint256 policyId);
    /// @notice Legacy demo: policy already in the vault.
    error InsuranceVault__PolicyAlreadyAdded(uint256 policyId);
    /// @notice Legacy demo: policy not held by the vault.
    error InsuranceVault__PolicyNotInVault(uint256 policyId);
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
    /// @notice The Sentinel has paused this vault: it moves no funds.
    error InsuranceVault__Paused();

    // --- Modifiers ---
    /// @dev Reverts unless msg.sender holds `role` in the central ProtocolRoles manager.
    modifier onlyProtocolRole(bytes32 role) {
        if (!protocolRoles.hasRole(role, msg.sender)) {
            revert InsuranceVault__UnauthorizedCaller(msg.sender);
        }
        _;
    }

    /// @dev Per-vault manager identity AND global Underwriting Curator role.
    modifier onlyVaultManager() {
        if (msg.sender != vaultManager) revert InsuranceVault__UnauthorizedCaller(msg.sender);
        if (!protocolRoles.hasRole(UNDERWRITING_CURATOR_ROLE, msg.sender)) {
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

    modifier checkExpiredPolicies() {
        _checkExpiredPolicies();
        _;
    }

    // --- Constructor ---

    /// @notice Constructor parameters packed in a struct to stay within
    ///         legacy-codegen stack limits (12 fields, 4 dynamic strings).
    struct VaultInitParams {
        IERC20 asset;
        string name;
        string symbol;
        string vaultName;
        address owner;
        address vaultManager;
        uint256 bufferRatioBps;
        uint256 managementFeeBps;
        address registry;
        address claimReceipt;
        address protocolRoles;
        address complianceRegistry;
        address portfolioRegistry;
    }

    /// @notice Deploys the vault from packed init params (EIP-170-friendly) and wires registries, compliance and roles.
    constructor(VaultInitParams memory p) ERC4626(p.asset) ERC20(p.name, p.symbol) {
        owner = p.owner;
        if (p.protocolRoles == address(0)) revert InsuranceVault__InvalidParams();
        // Compliance and portfolio registries are mandatory: RWA shares cannot be ungated.
        if (p.complianceRegistry == address(0) || p.portfolioRegistry == address(0)) {
            revert InsuranceVault__InvalidParams();
        }
        // Parametric bounds, documented above (no magic numbers).
        if (p.bufferRatioBps < MIN_BUFFER_RATIO_BPS || p.bufferRatioBps > BASIS_POINTS) {
            revert InsuranceVault__InvalidParams();
        }
        if (p.managementFeeBps > MAX_MANAGEMENT_FEE_BPS) revert InsuranceVault__InvalidParams();

        vaultName = p.vaultName;
        vaultManager = p.vaultManager;
        bufferRatioBps = p.bufferRatioBps;
        managementFeeBps = p.managementFeeBps;
        registry = PolicyRegistry(p.registry);
        claimReceipt = ClaimReceipt(p.claimReceipt);
        protocolRoles = ProtocolRoles(p.protocolRoles);
        complianceRegistry = IComplianceRegistry(p.complianceRegistry);
        portfolioRegistry = PortfolioRegistry(p.portfolioRegistry);

        // IMPORTANT: Initialize lastFeeTimestamp to currentTime() to prevent
        // fee accrual from block.timestamp = 0.
        lastFeeTimestamp = registry.currentTime();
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
        uint256 balance = IERC20(asset()).balanceOf(address(this));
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
        return Math.min(userAssets, available);
    }

    /// @notice Cap redemptions at available buffer (in shares).
    function maxRedeem(address owner_) public view override returns (uint256) {
        uint256 maxAssets = maxWithdraw(owner_);
        return _convertToShares(maxAssets, Math.Rounding.Floor);
    }

    /// @dev Override deposit to accrue fees.
    ///      NOTE (Phase 3): the legacy demo behavior that auto-marked
    ///      (100% - bufferRatio) of every deposit as "deployed" has been removed.
    ///      Capital is committed exclusively through allocateToPortfolio(), where
    ///      the buffer ratio is enforced (underwritingCapacity). Deposited but
    ///      unallocated capital remains withdrawable.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares)
        internal
        override
        checkExpiredPolicies
    {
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
        checkExpiredPolicies
    {
        // Proceeds go to the holder or to a screened address, never to one that
        // was not screened or that the Sentinel has blocked (review N-03).
        if (receiver != owner_) complianceRegistry.requireCanReceive(receiver);

        _accrueFeesInternal();

        uint256 available = _availableBuffer();
        if (assets > available) {
            revert InsuranceVault__InsufficientBuffer(assets, available);
        }

        super._withdraw(caller, receiver, owner_, assets, shares);
    }

    // --- Policy Management ---

    /// @notice Add a policy from the registry to this vault. Only vault manager.
    /// @param policyId The policy ID in the registry
    /// @param weightBps Allocation weight in basis points
    function addPolicy(uint256 policyId, uint256 weightBps) external onlyVaultManager checkExpiredPolicies {
        if (weightBps == 0) revert InsuranceVault__InvalidParams();
        if (policyAdded[policyId]) revert InsuranceVault__PolicyAlreadyAdded(policyId);
        // ACTIVE cap (the modifier already pruned expired policies above), not a
        // lifetime cap: capacity frees as policies expire.
        if (_activePolicyIds.length >= MAX_ACTIVE_POLICIES) {
            revert InsuranceVault__PremiumQueueFull(MAX_ACTIVE_POLICIES);
        }

        // Verify policy exists and is active
        PolicyRegistry.Policy memory policy = registry.getPolicy(policyId);
        if (policy.status != PolicyRegistry.PolicyStatus.ACTIVE) {
            revert InsuranceVault__PolicyNotActive(policyId);
        }

        policyAdded[policyId] = true;
        policyIds.push(policyId); // append-only historical/public record
        _activePolicyTracked[policyId] = true;
        _activePolicyIds.push(policyId); // bounded, reusable active set
        totalAllocationWeight += weightBps;

        vaultPolicies[policyId] = VaultPolicy({
            policyId: policyId,
            allocationWeight: weightBps,
            premiumDeposited: 0,
            coverageAmount: policy.coverageAmount,
            claimed: false,
            claimAmount: 0
        });

        emit PolicyAdded(policyId, weightBps);
    }

    /// @notice Deposit premium USDC for a policy already added to the vault.
    ///         Only PREMIUM_DEPOSITOR_ROLE (on-chain gate via ProtocolRoles).
    /// @param policyId The policy to fund
    /// @param amount Premium amount in USDC (6 decimals)
    function depositPremium(uint256 policyId, uint256 amount)
        external
        onlyProtocolRole(PREMIUM_DEPOSITOR_ROLE)
        checkExpiredPolicies
    {
        if (!policyAdded[policyId]) {
            revert InsuranceVault__PolicyNotInVault(policyId);
        }
        if (amount == 0) revert InsuranceVault__InvalidParams();
        _notPaused();

        _accrueFeesInternal();

        vaultPolicies[policyId].premiumDeposited += amount;

        // Register into the bounded premium-bearing set on first funding so the
        // UPR loop only ever spans active, funded policies.
        if (!_premiumPolicyTracked[policyId]) {
            if (_premiumPolicyIds.length >= MAX_ACTIVE_POLICIES) {
                revert InsuranceVault__PremiumQueueFull(MAX_ACTIVE_POLICIES);
            }
            _premiumPolicyTracked[policyId] = true;
            _premiumPolicyIds.push(policyId);
        }
        totalPremiumReceived += amount;

        // Transfer USDC from caller to vault
        IERC20(asset()).safeTransferFrom(msg.sender, address(this), amount);

        emit PremiumDeposited(policyId, amount);
    }

    // --- Portfolio Allocation (Phase 3) ---

    /// @notice Underwriting capacity still available for portfolio allocation.
    ///         capacity = (balance - UPR - pendingClaims) * (1 - bufferRatio) - committed.
    ///         Keeps bufferRatioBps of free capital liquid at all times; UPR and
    ///         claim reserves are liabilities and never count as allocatable capital.
    function underwritingCapacity() public view returns (uint256) {
        uint256 balance = IERC20(asset()).balanceOf(address(this));
        uint256 liabilities = _totalUnearnedPremiums() + totalPendingClaims;
        if (balance <= liabilities) return 0;
        uint256 free = balance - liabilities;
        uint256 investable = free * (BASIS_POINTS - bufferRatioBps) / BASIS_POINTS;
        uint256 committed = totalDeployedCapital + totalPortfolioAllocated;
        return investable > committed ? investable - committed : 0;
    }

    /// @notice Commit vault capital to an APPROVED/ACTIVE portfolio.
    ///         Only the bound VaultAllocator contract (Phase 9.5).
    ///         Accounting-only commitment: USDC stays in the vault but is excluded
    ///         from the withdrawal buffer until deallocated.
    /// @param portfolioId Portfolio id in the PortfolioRegistry
    /// @param amount USDC amount to commit (6 decimals)
    function allocateToPortfolio(uint256 portfolioId, uint256 amount) external onlyVaultAllocator checkExpiredPolicies {
        _notPaused();
        if (amount == 0) revert InsuranceVault__InvalidParams();
        if (!portfolioRegistry.isAllocatable(portfolioId)) {
            revert InsuranceVault__PortfolioNotAllocatable(portfolioId);
        }

        _accrueFeesInternal();

        uint256 capacity = underwritingCapacity();
        if (amount > capacity) revert InsuranceVault__AllocationExceedsCapacity(amount, capacity);

        PortfolioRegistry.Portfolio memory pf = portfolioRegistry.getPortfolio(portfolioId);
        uint256 newAllocation = portfolioAllocation[portfolioId] + amount;
        if (newAllocation > pf.coverageLimit) {
            revert InsuranceVault__AllocationExceedsCoverage(portfolioId, newAllocation, pf.coverageLimit);
        }

        portfolioAllocation[portfolioId] = newAllocation;
        totalPortfolioAllocated += amount;
        if (!_portfolioTracked[portfolioId]) {
            _portfolioTracked[portfolioId] = true;
            _allocatedPortfolioIds.push(portfolioId);
        }
        // Committing capital puts this vault on risk for the portfolio, and keeps
        // it on risk for losses during cover even after the allocation unwinds.
        if (!underwrites[portfolioId]) {
            underwrites[portfolioId] = true;
            emit PortfolioUnderwritten(portfolioId);
        }

        emit PortfolioAllocated(portfolioId, amount, newAllocation);
    }

    /// @notice Release committed capital from a portfolio.
    ///         Only the bound VaultAllocator contract (Phase 9.5).
    ///         No isAllocatable() check: deallocation is a risk-reduction action and
    ///         must remain possible for PAUSED/EXPIRED portfolios.
    function deallocateFromPortfolio(uint256 portfolioId, uint256 amount)
        external
        onlyVaultAllocator
        checkExpiredPolicies
    {
        if (amount == 0) revert InsuranceVault__InvalidParams();
        uint256 allocated = portfolioAllocation[portfolioId];
        if (amount > allocated) {
            revert InsuranceVault__DeallocationExceedsAllocation(portfolioId, amount, allocated);
        }

        _accrueFeesInternal();

        uint256 newAllocation = allocated - amount;
        portfolioAllocation[portfolioId] = newAllocation;
        totalPortfolioAllocated -= amount;

        emit PortfolioDeallocated(portfolioId, amount, newAllocation);
    }

    /// @notice Record an LP-quota premium for a portfolio and pull the USDC in.
    ///         Only PREMIUM_DEPOSITOR_ROLE -- in production this role is granted to
    ///         the PremiumDistributor contract, which forwards the post-split LP quota.
    ///         The amount enters UPR and is earned linearly over the portfolio
    ///         coverage window [inceptionTime, expiryTime] (real time, consistent
    ///         with PortfolioRegistry; the legacy demo virtual clock is not used here).
    /// @param portfolioId Portfolio id in the PortfolioRegistry
    /// @param amount LP-quota premium in USDC (6 decimals)
    function recordPortfolioPremium(uint256 portfolioId, uint256 amount)
        external
        onlyProtocolRole(PREMIUM_DEPOSITOR_ROLE)
        checkExpiredPolicies
    {
        if (amount == 0) revert InsuranceVault__InvalidParams();
        if (!portfolioRegistry.isAllocatable(portfolioId)) {
            revert InsuranceVault__PortfolioNotAllocatable(portfolioId);
        }
        // A vault covers only the line it allocated, so it takes premium only
        // where it holds one: premium with no line would buy no cover.
        if (portfolioAllocation[portfolioId] == 0) revert InsuranceVault__NoLineOnPortfolio(portfolioId);
        _notPaused();

        _accrueFeesInternal();

        // The premium is earned from now to the end of the cover, not from its
        // start. Earned from the start, a premium collected mid-cover was partly
        // earned at once: the share price jumped in this transaction, and whoever
        // had deposited a moment before took part of it (review N-08).
        _premiumUnearned[portfolioId] = _portfolioUnearned(portfolioId) + amount;
        _premiumUnearnedFrom[portfolioId] = uint64(block.timestamp);

        portfolioPremium[portfolioId] += amount;
        if (!_premiumPortfolioTracked[portfolioId]) {
            if (_premiumPortfolioIds.length >= MAX_PREMIUM_PORTFOLIOS) {
                revert InsuranceVault__PremiumQueueFull(MAX_PREMIUM_PORTFOLIOS);
            }
            _premiumPortfolioTracked[portfolioId] = true;
            _premiumPortfolioIds.push(portfolioId);
        }
        totalPremiumReceived += amount;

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
    function reservePortfolioClaim(uint256 claimId, uint256 portfolioId, uint256 amount) external onlyClaimManager {
        if (amount == 0) revert InsuranceVault__InvalidParams();
        _notPaused();

        _accrueFeesInternal();

        uint256 balance = IERC20(asset()).balanceOf(address(this));
        uint256 liabilities = _totalUnearnedPremiums() + totalPendingClaims;
        uint256 freeFunds = balance > liabilities ? balance - liabilities : 0;
        if (amount > freeFunds) {
            revert InsuranceVault__ClaimReserveInsufficientFunds(amount, freeFunds);
        }

        // Convert committed underwriting capital into claim reserve (up to the claim).
        uint256 allocationReleased = portfolioAllocation[portfolioId];
        if (allocationReleased > amount) allocationReleased = amount;
        if (allocationReleased > 0) {
            portfolioAllocation[portfolioId] -= allocationReleased;
            totalPortfolioAllocated -= allocationReleased;
        }

        totalPendingClaims += amount;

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

        _accrueFeesInternal();

        // SECURITY: state changes BEFORE the external transfer (CEI).
        totalPendingClaims -= amount;

        IERC20(asset()).safeTransfer(to, amount);

        emit PortfolioClaimPaid(claimId, portfolioId, to, amount);
    }

    /// @notice Set the vault deposit cap (UNCAPPED = 0 disables). Only OWNER_ROLE.
    function setDepositCap(uint256 newCap) external onlyProtocolRole(OWNER_ROLE) {
        depositCap = newCap;
        emit DepositCapUpdated(newCap);
    }

    // --- Fee Management ---

    /// @notice Withdraw accumulated fees to a recipient. Only OWNER_ROLE.
    /// @param recipient Address to receive the fees
    function claimFees(address recipient) external onlyProtocolRole(OWNER_ROLE) {
        _notPaused();
        _accrueFeesInternal();

        uint256 fees = accumulatedFees;
        if (fees == 0) revert InsuranceVault__NoFeesToClaim();

        accumulatedFees = 0;

        IERC20(asset()).safeTransfer(recipient, fees);

        emit FeesCollected(recipient, fees);
    }

    // --- Frontend View Helpers ---

    /// @notice Aggregated vault info for frontend (reduces RPC calls).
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
            uint256 policyCount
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
            totalDeployedCapital,
            policyIds.length
        );
    }

    /// @notice Get vault policy info for frontend.
    /// @param policyId The policy to query
    function getVaultPolicy(uint256 policyId)
        external
        view
        returns (
            uint256 allocationWeight,
            uint256 premium,
            uint256 earnedPremium,
            uint256 coverage,
            uint256 duration,
            uint256 startTime,
            uint256 timeRemaining,
            bool claimed,
            bool expired
        )
    {
        // Assign directly to named return variables to minimize stack depth
        {
            VaultPolicy storage vp = vaultPolicies[policyId];
            allocationWeight = vp.allocationWeight;
            premium = vp.premiumDeposited;
            coverage = vp.coverageAmount;
            claimed = vp.claimed;
        }

        {
            PolicyRegistry.Policy memory policy = registry.getPolicy(policyId);
            duration = policy.duration;
            startTime = policy.startTime;
        }

        earnedPremium = _earnedPremiumFor(policyId, vaultPolicies[policyId]);
        timeRemaining = registry.getRemainingDuration(policyId);
        expired = registry.isPolicyExpired(policyId);
    }

    /// @dev Calculate earned premium for a single vault policy.
    function _earnedPremiumFor(uint256 policyId, VaultPolicy memory vp) internal view returns (uint256) {
        if (vp.claimed) return vp.premiumDeposited;
        if (vp.premiumDeposited == 0) return 0;

        PolicyRegistry.Policy memory policy = registry.getPolicy(policyId);
        if (policy.startTime == 0) return 0;

        uint256 now_ = registry.currentTime();
        uint256 elapsed = now_ > policy.startTime ? now_ - policy.startTime : 0;
        if (elapsed >= policy.duration) return vp.premiumDeposited;
        return vp.premiumDeposited * elapsed / policy.duration;
    }

    /// @notice Get all policy IDs in this vault.
    function getPolicyIds() external view returns (uint256[] memory) {
        return policyIds;
    }

    /// @notice Portfolio ids that have (or had) capital committed.
    function getAllocatedPortfolios() external view returns (uint256[] memory) {
        return _allocatedPortfolioIds;
    }

    /// @notice Aggregated hardening accounting for frontend/indexer (additive view;
    ///         getVaultInfo() is preserved unchanged for ABI stability).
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
            totalDeployedCapital,
            totalPortfolioAllocated,
            _availableBuffer(),
            underwritingCapacity(),
            depositCap
        );
    }

    // --- Internal Helpers ---

    /// @dev Calculate total unearned premiums across all policies.
    ///      Claimed policies contribute 0 (premium accrual stops on claim).
    ///      Expired policies contribute 0 (fully earned).
    function _totalUnearnedPremiums() internal view returns (uint256) {
        uint256 total = 0;
        uint256 now_ = registry.currentTime();

        // Bounded by MAX_ACTIVE_POLICIES: only premium-bearing, active policies
        // are in this set (expired ones are pruned on the next state change).
        for (uint256 i = 0; i < _premiumPolicyIds.length; i++) {
            uint256 pid = _premiumPolicyIds[i];
            VaultPolicy memory vp = vaultPolicies[pid];

            // Claimed policies: premium accrual stops, unearned = 0
            if (vp.claimed) continue;

            // No premium deposited: nothing to accrue
            if (vp.premiumDeposited == 0) continue;

            // Read policy data for timing
            PolicyRegistry.Policy memory policy = registry.getPolicy(pid);

            // Not yet active: full premium is unearned
            if (policy.startTime == 0) {
                total += vp.premiumDeposited;
                continue;
            }

            uint256 elapsed = now_ > policy.startTime ? now_ - policy.startTime : 0;

            // Expired: fully earned, unearned = 0
            if (elapsed >= policy.duration) continue;

            // Active: linear accrual
            uint256 unearned = vp.premiumDeposited * (policy.duration - elapsed) / policy.duration;
            total += unearned;
        }

        // Portfolio premiums (Phase 4): linear UPR over the coverage window.
        for (uint256 i = 0; i < _premiumPortfolioIds.length; i++) {
            total += _portfolioUnearned(_premiumPortfolioIds[i]);
        }

        return total;
    }

    /// @dev Unearned portion of a portfolio's LP-quota premium. Liability: rounds UP.
    ///      What was left to earn at the last collection is earned in a straight
    ///      line from then (or from the start of the cover, if it was collected
    ///      before) to the end of the cover. Uses real block.timestamp
    ///      (PortfolioRegistry convention).
    function _portfolioUnearned(uint256 portfolioId) internal view returns (uint256) {
        uint256 amt = _premiumUnearned[portfolioId];
        if (amt == 0) return 0;

        PortfolioRegistry.Portfolio memory pf = portfolioRegistry.getPortfolio(portfolioId);
        uint64 nowTs = uint64(block.timestamp);
        if (nowTs >= pf.expiryTime) return 0;
        uint64 from = _premiumUnearnedFrom[portfolioId];
        if (from < pf.inceptionTime) from = pf.inceptionTime;
        if (nowTs <= from) return amt;
        return Math.mulDiv(amt, pf.expiryTime - nowTs, pf.expiryTime - from, Math.Rounding.Ceil);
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
        uint256 elapsed = registry.currentTime() - lastFeeTimestamp;
        uint256 newFees = preFeeAssets * managementFeeBps * elapsed / (BASIS_POINTS * SECONDS_PER_YEAR);
        return accumulatedFees + newFees;
    }

    /// @dev Accrue fees to storage. Called on every state-changing operation.
    function _accrueFeesInternal() internal {
        uint256 balance = IERC20(asset()).balanceOf(address(this));
        uint256 unearned = _totalUnearnedPremiums();
        uint256 pending = totalPendingClaims;
        uint256 preFeeAssets = balance > unearned + pending ? balance - unearned - pending : 0;

        uint256 now_ = registry.currentTime();
        uint256 elapsed = now_ - lastFeeTimestamp;
        accumulatedFees += preFeeAssets * managementFeeBps * elapsed / (BASIS_POINTS * SECONDS_PER_YEAR);
        lastFeeTimestamp = now_;
    }

    /// @dev Calculate available buffer for withdrawals.
    ///      buffer = balance - deployed - pendingClaims - portfolioAllocated - UPR.
    ///      UPR is a liability (unearned premium cash) and committed underwriting
    ///      capital is locked: neither may ever be consumed by LP withdrawals.
    function _availableBuffer() internal view returns (uint256) {
        uint256 balance = IERC20(asset()).balanceOf(address(this));
        uint256 reserved =
            totalDeployedCapital + totalPendingClaims + totalPortfolioAllocated + _totalUnearnedPremiums();
        if (balance <= reserved) return 0;
        return balance - reserved;
    }

    /// @dev Lazily check and mark expired policies.
    ///      Called via modifier on state-changing functions ONLY (not view functions).
    function _checkExpiredPolicies() internal {
        // Iterate the bounded ACTIVE set (<= MAX_ACTIVE_POLICIES), not the
        // append-only history. Expired policies are removed (swap-and-pop) so
        // each is processed exactly once and its slot is freed for a new one.
        uint256 i = 0;
        while (i < _activePolicyIds.length) {
            uint256 pid = _activePolicyIds[i];
            if (registry.isPolicyExpired(pid)) {
                // Return deployed capital to buffer (accounting-only)
                uint256 policyDeployed = vaultPolicies[pid].coverageAmount;
                if (policyDeployed > totalDeployedCapital) {
                    totalDeployedCapital = 0;
                } else {
                    totalDeployedCapital -= policyDeployed;
                }

                _activePolicyTracked[pid] = false;
                uint256 last = _activePolicyIds.length - 1;
                _activePolicyIds[i] = _activePolicyIds[last];
                _activePolicyIds.pop();
                _removePremiumPolicy(pid); // fully earned: drop from the UPR set
                emit PolicyExpired(pid);
                // do not advance i: the swapped-in element must be checked
            } else {
                i++;
            }
        }

        // Prune portfolios past their coverage window from the premium-bearing
        // set: their UPR is already zero, so removing them only bounds growth.
        _prunePremiumPortfolios();
    }

    /// @dev Swap-and-pop a policy out of the bounded premium-bearing set.
    function _removePremiumPolicy(uint256 policyId) internal {
        if (!_premiumPolicyTracked[policyId]) return;
        _premiumPolicyTracked[policyId] = false;
        uint256 len = _premiumPolicyIds.length;
        for (uint256 i = 0; i < len; i++) {
            if (_premiumPolicyIds[i] == policyId) {
                _premiumPolicyIds[i] = _premiumPolicyIds[len - 1];
                _premiumPolicyIds.pop();
                return;
            }
        }
    }

    /// @dev Drop portfolios whose coverage window has fully elapsed (UPR == 0)
    ///      from the bounded premium-bearing set. Swap-and-pop, iterate by index.
    function _prunePremiumPortfolios() internal {
        uint256 i = 0;
        while (i < _premiumPortfolioIds.length) {
            uint256 portfolioId = _premiumPortfolioIds[i];
            PortfolioRegistry.Portfolio memory pf = portfolioRegistry.getPortfolio(portfolioId);
            if (uint64(block.timestamp) >= pf.expiryTime) {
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

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IComplianceRegistry} from "../ComplianceRegistry.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../ProtocolRoles.sol";
import {ICapitalTerms} from "../treaty/ICapitalTerms.sol";
import {ITreatyDesk} from "../treaty/ITreatyDesk.sol";

/// @title IStrategyLedger
/// @notice The protocol ShareTimeLedger, told of every nbST movement as for any vault.
interface IStrategyLedger {
    /// @notice `value` shares of the calling vault moved from `from` to `to`.
    function onShareUpdate(address from, address to, uint256 value) external;
}

/// @title IStrategyTargetVault
/// @notice What the strategy reads from a NextBlock InsuranceVault it holds.
interface IStrategyTargetVault {
    /// @notice The registry that screens the vault's holders and names its exit queue.
    function complianceRegistry() external view returns (address);
}

/// @title IStrategyExitQueue
/// @notice The RedemptionQueue surface the strategy uses to reduce a position.
interface IStrategyExitQueue {
    /// @notice Lodge `shares` for redemption in the current epoch.
    function requestRedemption(uint256 shares) external returns (uint256 epochId);
    /// @notice Claim a settled epoch: USDC paid and unsettled shares returned.
    function claim(uint256 epochId) external returns (uint256 assetsPaid, uint256 sharesReturned);
    /// @notice Shares lodged by `lp` in `epochId`.
    function sharesRequested(uint256 epochId, address lp) external view returns (uint256);
    /// @notice Settlement data of an epoch.
    function epochs(uint256 epochId)
        external
        view
        returns (
            uint256 totalSharesRequested,
            uint256 settledShares,
            uint256 settledAssets,
            uint64 settledAt,
            bool settled
        );
    /// @notice Pro-rata outcome of a settled epoch for `lp`.
    function previewClaim(uint256 epochId, address lp)
        external
        view
        returns (uint256 assetsPaid, uint256 sharesReturned);
    /// @notice The vault the queue serves.
    function vault() external view returns (address);
}

/// @title IStrategyExitHold
/// @notice What the strategy asks a vault's claim manager.
interface IStrategyExitHold {
    /// @notice True while a claim against `vault` awaits a decision.
    function exitsHeld(address vault) external view returns (bool);
}

/// @title IStrategyClaimManaged
/// @notice The claim manager a NextBlock vault names.
interface IStrategyClaimManaged {
    /// @notice The vault's claim manager (zero when none).
    function claimManager() external view returns (address);
}

/// @title IStrategyVaultRegistry
/// @notice The VaultFactory question: is this address a NextBlock vault.
interface IStrategyVaultRegistry {
    /// @notice True when `vault` was deployed by the protocol VaultFactory.
    function isVault(address vault) external view returns (bool);
}

/// @title StrategyVault
/// @author Anton Carlo Santoro
/// @custom:security-contact info@nextblock.finance
/// @notice A syndicate strategy: a portfolio of NextBlock vaults, subscribed with
///         USDC and represented by restricted nbST shares. The syndicate buys
///         nbRV shares of the cedants' InsuranceVaults inside a mandate written at
///         creation and never changed afterwards (maximum weight per vault, cash
///         buffer floor, number of vaults, fees, strategy sheet hash).
///
///         LIFECYCLE: Draft -> Funding -> Live, or Funding -> Refunding when the
///         soft cap is not reached by the funding deadline. A Draft becomes
///         Funding only through the StrategyFactory, after the simulation of the
///         strategy has been attested on-chain (Wavenure).
///
///         ORDERS: Increase = deposit into the vault's open capacity, no timelock,
///         within the mandate. Reduce/Exit = redemption request in the vault's own
///         pro-rata queue, with the vault's timing: the syndicate is an investor
///         of the vault like any other and sells nothing to third parties.
///
///         EXITS: nbST holders leave instantly within the idle cash, otherwise
///         through the strategy's own RedemptionQueue, bound in the registry like
///         a vault's. In Funding and Refunding all capital is idle.
/// @dev ONE PRICE ONLY (lesson of the Hylo exploit, 11 Dec 2026, where a stored
///      rate and a live rate of the same asset diverged and were traded across):
///      - nbRV are valued only with the vault's own convertToAssets, the same
///        function the vault uses to issue and redeem them;
///      - the strategy's cash is its own book (_idleAccounted), never balanceOf:
///        USDC that arrives from outside (late premium, a donation) is not in the
///        price until harvest() locks it and then releases it linearly over
///        PROFIT_UNLOCK_PERIOD, so nobody can enter just before a jump and leave
///        just after it;
///      - while a held vault has a claim awaiting a decision, or a claim
///        approved and not yet paid, the strategy lets no capital out and buys
///        nothing in that vault, but keeps taking money: requestDeposit takes
///        the USDC and keeps it apart, outside the price and not invested, and
///        the nbST are issued by settleDeposit once the claim is decided, at
///        the price of that moment. Whoever comes in during a claim takes no
///        part of it, neither the loss nor a reserve that comes back, and those
///        already in keep theirs whole. Until then the depositor may take the
///        USDC back with cancelDeposit;
///        nbST are therefore only ever issued with no claim open and no reserve
///        booked on a held vault, when a vault's entry and exit prices are one;
///      - while a held vault or the strategy itself is paused (an emergency of
///        the Sentinel), nothing enters or leaves.
///      The strategy holds nbRV as a whitelisted holder (KYC'd syndicate entity),
///      not as an approved venue, so the premium paid late on its shares
///      (PastPremiumPool) is owed to it and enters its cash.
contract StrategyVault is ERC4626, ReentrancyGuard, ProtocolRoleConstants {
    using SafeERC20 for IERC20;

    // --- Types ---

    /// @notice Where the strategy is in its life.
    enum Status {
        Draft,
        Funding,
        Live,
        Refunding
    }

    /// @notice The mandate: written at creation, immutable.
    struct Mandate {
        uint16 maxWeightBps; // max share of NAV in a single vault
        uint16 bufferFloorBps; // min share of NAV kept as idle USDC once Live
        uint8 maxVaults; // max vaults held at once (<= MAX_HELD_VAULTS)
        uint16 managementFeeBps; // yearly, on NAV, minted as nbST
        uint16 performanceFeeBps; // on gains above the high-water mark, minted as nbST
        uint64 fundingPeriod; // seconds from publication to the funding deadline
        uint256 softCap; // USDC needed to go Live
        uint256 hardCap; // USDC capacity of the strategy
        bytes32 sheetHash; // digest of the published strategy sheet
    }

    /// @notice A vault the strategy holds, with its open redemption request.
    struct Position {
        bool held;
        address queue; // the vault's exit queue used for the open request
        uint256 epochId; // epoch of the open request
        bool requestOpen;
    }

    // --- Constants ---

    /// @notice Basis-points denominator.
    uint256 public constant BPS = 10_000;
    /// @notice Hard bound on the vaults held at once, so every loop is bounded.
    uint256 public constant MAX_HELD_VAULTS = 10;
    /// @notice Ceiling of the management fee (2% a year).
    uint256 public constant MAX_MANAGEMENT_FEE_BPS = 200;
    /// @notice Ceiling of the performance fee (20%).
    uint256 public constant MAX_PERFORMANCE_FEE_BPS = 2_000;
    /// @notice Seconds in a year for fee accrual.
    uint256 public constant YEAR = 365 days;
    /// @notice Period over which USDC arriving from outside enters the price.
    uint256 public constant PROFIT_UNLOCK_PERIOD = 7 days;

    // --- Immutables ---

    /// @notice Central protocol access manager.
    ProtocolRoles public immutable protocolRoles;
    /// @notice Registry screening nbST holders; also carries the pause and exit queue.
    IComplianceRegistry public immutable registry;
    /// @notice Protocol ShareTimeLedger.
    address public immutable shareLedger;
    /// @notice The VaultFactory whose vaults the strategy may hold.
    IStrategyVaultRegistry public immutable vaultFactory;
    /// @notice The StrategyFactory that created this strategy and publishes it.
    address public immutable factory;
    /// @notice The managing agent that operates the strategy.
    address public immutable syndicate;
    /// @notice Receiver of the fees, minted as nbST.
    address public immutable feeRecipient;

    // --- Mandate (immutable after construction: no setter exists) ---

    Mandate internal _mandate;

    // --- State ---

    /// @notice Current lifecycle status.
    Status public status;
    /// @notice Funding deadline, set at publication.
    uint64 public fundingDeadline;
    /// @notice Digest of the attested simulation report the strategy was published with.
    bytes32 public simulationReportHash;
    /// @notice Last time fees were accrued.
    uint64 public lastFeeAccrual;
    /// @notice High-water mark: assets per 1e18 nbST.
    uint256 public highWaterMark;

    /// @notice Cash the strategy has booked: deposits, withdrawals, orders and
    ///         released profit. The price never reads the token balance.
    uint256 internal _idleAccounted;
    /// @notice USDC taken by requestDeposit while a claim is undecided, per receiver.
    mapping(address => uint256) public pendingDeposit;
    /// @notice Sum of pendingDeposit: kept apart, outside the price.
    uint256 public totalPendingDeposits;
    /// @notice Outside USDC harvested and not yet released into the price.
    uint256 public lockedProfit;
    /// @notice Start of the current release of lockedProfit.
    uint64 public profitUnlockStart;
    /// @notice End of the current release of lockedProfit.
    uint64 public profitUnlockEnd;

    /// @notice The desk that raises the capital of treaty vaults; zero when the strategy
    ///         buys only vaults already open.
    ITreatyDesk public treatyDesk;
    /// @notice The contract that keeps the terms of the capital; zero when every holder has
    ///         the same terms. Once named, money enters only through it.
    ICapitalTerms public capitalTerms;

    /// @notice Vaults currently held (bounded by mandate.maxVaults).
    address[] internal _heldVaults;
    /// @notice Position per vault.
    mapping(address => Position) public positions;

    // --- Events ---

    /// @notice The strategy left Draft and opened its funding.
    event Published(bytes32 indexed simulationReportHash, uint64 fundingDeadline);
    /// @notice The soft cap was reached: the strategy is Live.
    event Activated(uint256 totalAssets);
    /// @notice The funding deadline passed below the soft cap: everyone takes back its USDC.
    event FundingFailed(uint256 totalAssets);
    /// @notice Increase: USDC subscribed into a vault.
    event Allocated(address indexed vault, uint256 assets, uint256 shares);
    /// @notice An allocation made against a compatibility warning, with the reason disclosed to holders.
    event AllocationOverride(address indexed vault, uint256 assets, string reason);
    /// @notice Reduce/Exit: shares lodged in the vault's redemption queue.
    event ReductionRequested(address indexed vault, address indexed queue, uint256 indexed epochId, uint256 shares);
    /// @notice A settled reduction was claimed back into the strategy.
    event ReductionClaimed(address indexed vault, uint256 indexed epochId, uint256 assets, uint256 sharesReturned);
    /// @notice A vault entered or left the held set.
    event VaultHeld(address indexed vault, bool held);
    /// @notice Outside USDC was booked and will enter the price by `unlockEnd`.
    event ProfitLocked(uint256 amount, uint256 totalLocked, uint64 unlockEnd);
    /// @notice USDC taken while a claim on a held vault is undecided; nbST come at settlement.
    event DepositRequested(address indexed caller, address indexed receiver, uint256 assets);
    /// @notice A waiting deposit became nbST at the price after the decision.
    event DepositSettled(address indexed receiver, uint256 assets, uint256 shares);
    /// @notice A waiting deposit went back to its receiver.
    event DepositCancelled(address indexed receiver, uint256 assets);
    /// @notice The treaty desk and the capital terms were named.
    event TreatiesBound(address indexed treatyDesk, address indexed capitalTerms);
    /// @notice USDC committed to the raise of a treaty vault.
    event TreatyCommitted(address indexed vault, uint256 assets);
    /// @notice The strategy stays in a treaty vault for the year being raised.
    event TreatyStay(address indexed vault, uint256 shares);
    /// @notice USDC came back from a raise that was not completed.
    event TreatyRefunded(address indexed vault, uint256 indexed treatyId, uint256 assets);
    /// @notice Fees were accrued and minted.
    event FeesAccrued(uint256 managementShares, uint256 performanceShares, uint256 highWaterMark);

    // --- Errors ---

    /// @notice Malformed parameters.
    error Strategy__InvalidParams();
    /// @notice Caller is not allowed.
    error Strategy__Unauthorized(address caller);
    /// @notice Action not allowed in the current status.
    error Strategy__WrongStatus(Status status);
    /// @notice The target is not a NextBlock vault.
    error Strategy__NotAVault(address vault);
    /// @notice The order would take the vault past the mandate's maximum weight.
    error Strategy__MaxWeight(address vault, uint256 wouldHold, uint256 limit);
    /// @notice The order would take the cash below the mandate's buffer floor.
    error Strategy__BufferFloor(uint256 idleAfter, uint256 floor);
    /// @notice The mandate's maximum number of vaults is reached.
    error Strategy__TooManyVaults(uint256 limit);
    /// @notice A reduction on this vault is still open: claim it first.
    error Strategy__RequestOpen(address vault, uint256 epochId);
    /// @notice No open reduction on this vault.
    error Strategy__NoRequest(address vault);
    /// @notice The vault has no redemption queue bound.
    error Strategy__NoExitQueue(address vault);
    /// @notice Funding condition not met.
    error Strategy__FundingCondition();
    /// @notice The Sentinel paused this strategy.
    error Strategy__Paused();
    /// @notice A held or target vault is paused or has a claim awaiting a decision.
    error Strategy__ExitsHeld(address vault);
    /// @notice Deposits are not waiting on a claim: settle when it is decided.
    error Strategy__DepositsWait();
    /// @notice No waiting deposit for this receiver.
    error Strategy__NoPendingDeposit(address receiver);
    /// @notice Capital with terms backs only treaties: the vault is not raising for one.
    error Strategy__NotRaising(address vault);
    /// @notice The treaty desk is named once, before any nbST exists.
    error Strategy__AlreadyBound();
    /// @notice More cash asked than the strategy has booked.
    error Strategy__InsufficientCash(uint256 asked, uint256 available);

    // --- Modifiers ---

    modifier onlySyndicate() {
        if (msg.sender != syndicate) revert Strategy__Unauthorized(msg.sender);
        _;
    }

    modifier whenNotPaused() {
        if (registry.vaultPaused(address(this))) revert Strategy__Paused();
        _;
    }

    // --- Constructor ---

    /// @notice Init parameters, grouped to keep the stack shallow.
    struct InitParams {
        IERC20 asset;
        string name;
        string symbol;
        address protocolRoles;
        address registry;
        address shareLedger;
        address vaultFactory;
        address syndicate;
        address feeRecipient;
        address factory; // the StrategyFactory: it publishes the strategy
        Mandate mandate;
    }

    /// @param p Init parameters; the mandate is validated and frozen here
    constructor(InitParams memory p) ERC20(p.name, p.symbol) ERC4626(p.asset) {
        Mandate memory m = p.mandate;
        if (
            p.protocolRoles == address(0) || p.registry == address(0) || p.shareLedger == address(0)
                || p.vaultFactory == address(0) || p.syndicate == address(0) || p.feeRecipient == address(0)
                || p.factory == address(0) || m.maxWeightBps == 0 || m.maxWeightBps > BPS || m.bufferFloorBps > BPS
                || m.maxVaults == 0 || m.maxVaults > MAX_HELD_VAULTS || m.managementFeeBps > MAX_MANAGEMENT_FEE_BPS
                || m.performanceFeeBps > MAX_PERFORMANCE_FEE_BPS || m.fundingPeriod == 0 || m.softCap == 0
                || m.hardCap < m.softCap || m.sheetHash == bytes32(0)
                || uint256(m.maxWeightBps) + uint256(m.bufferFloorBps) > BPS * uint256(m.maxVaults)
        ) revert Strategy__InvalidParams();
        protocolRoles = ProtocolRoles(p.protocolRoles);
        registry = IComplianceRegistry(p.registry);
        shareLedger = p.shareLedger;
        vaultFactory = IStrategyVaultRegistry(p.vaultFactory);
        factory = p.factory;
        syndicate = p.syndicate;
        feeRecipient = p.feeRecipient;
        _mandate = m;
    }

    // --- Lifecycle ---

    /// @notice Open the funding. Only the StrategyFactory, once the simulation is attested.
    /// @param reportHash Digest of the attested simulation report
    function publish(bytes32 reportHash) external {
        if (msg.sender != factory) revert Strategy__Unauthorized(msg.sender);
        if (status != Status.Draft) revert Strategy__WrongStatus(status);
        if (reportHash == bytes32(0)) revert Strategy__InvalidParams();
        simulationReportHash = reportHash;
        status = Status.Funding;
        fundingDeadline = uint64(block.timestamp) + _mandate.fundingPeriod;
        emit Published(reportHash, fundingDeadline);
    }

    /// @notice Go Live once the soft cap is reached. Anyone may call it.
    function activate() external nonReentrant {
        if (status != Status.Funding) revert Strategy__WrongStatus(status);
        uint256 assets = totalAssets();
        if (assets < _mandate.softCap) revert Strategy__FundingCondition();
        status = Status.Live;
        lastFeeAccrual = uint64(block.timestamp);
        highWaterMark = _pricePerShare(assets, totalSupply());
        emit Activated(assets);
    }

    /// @notice Close a failed funding after its deadline. Anyone may call it.
    function expire() external nonReentrant {
        if (status != Status.Funding) revert Strategy__WrongStatus(status);
        uint256 assets = totalAssets();
        if (block.timestamp <= fundingDeadline || assets >= _mandate.softCap) revert Strategy__FundingCondition();
        status = Status.Refunding;
        emit FundingFailed(assets);
    }

    /// @notice Name the desk of the treaty vaults and the contract that keeps the terms of
    ///         the capital. Once, by OWNER_ROLE, before any nbST exists: whoever comes in
    ///         knows the terms it comes in on.
    /// @param desk The TreatyDesk
    /// @param terms The CapitalTerms of this strategy, or zero for one set of terms for all
    function bindTreaties(address desk, address terms) external {
        if (!protocolRoles.hasRole(OWNER_ROLE, msg.sender)) revert Strategy__Unauthorized(msg.sender);
        if (desk == address(0)) revert Strategy__InvalidParams();
        if (address(treatyDesk) != address(0) || totalSupply() != 0) revert Strategy__AlreadyBound();
        treatyDesk = ITreatyDesk(desk);
        capitalTerms = ICapitalTerms(terms);
        emit TreatiesBound(desk, terms);
    }

    // --- Syndicate orders ---

    // slither-disable-start reentrancy-no-eth
    // allocate, requestReduce and claimReduce are nonReentrant, and their only
    // external calls go to protocol contracts fixed at deployment (the share
    // ledger through the fee mint, a VaultFactory vault, the vault's own bound
    // RedemptionQueue). The writes after those calls need their results
    // (NAV after fees, the epoch id, the USDC received).

    /// @notice Increase: subscribe `assets` USDC into `vault`'s open capacity.
    ///         Within the mandate no timelock applies. While the vault raises the
    ///         capital of a treaty the USDC goes to the raise: the shares come when the
    ///         vault is full, or the USDC comes back.
    /// @param vault A NextBlock InsuranceVault
    /// @param assets USDC to subscribe
    /// @param overrideReason Empty when the vault fits the strategy; otherwise the
    ///        reason for buying against the compatibility check, disclosed on-chain
    /// @return shares nbRV received now (zero when the USDC went to a raise)
    function allocate(address vault, uint256 assets, string calldata overrideReason)
        external
        nonReentrant
        onlySyndicate
        whenNotPaused
        returns (uint256 shares)
    {
        if (status != Status.Live) revert Strategy__WrongStatus(status);
        if (assets == 0) revert Strategy__InvalidParams();
        if (!vaultFactory.isVault(vault)) revert Strategy__NotAVault(vault);
        if (_vaultHeld(vault)) revert Strategy__ExitsHeld(vault);
        _realizeProfit();
        _accrueFees();

        Position storage pos = positions[vault];
        if (!pos.held && _heldVaults.length >= _mandate.maxVaults) revert Strategy__TooManyVaults(_mandate.maxVaults);

        uint256 nav = totalAssets();
        uint256 wouldHold = positionValue(vault) + assets;
        uint256 weightLimit = Math.mulDiv(nav, _mandate.maxWeightBps, BPS);
        if (wouldHold > weightLimit) revert Strategy__MaxWeight(vault, wouldHold, weightLimit);
        uint256 idle = _idle();
        uint256 floor = Math.mulDiv(nav, _mandate.bufferFloorBps, BPS, Math.Rounding.Ceil);
        uint256 idleAfter = idle > assets ? idle - assets : 0;
        if (assets > idle || idleAfter < floor) revert Strategy__BufferFloor(idleAfter, floor);

        if (!pos.held) {
            pos.held = true;
            _heldVaults.push(vault);
            emit VaultHeld(vault, true);
        }
        if (bytes(overrideReason).length != 0) emit AllocationOverride(vault, assets, overrideReason);

        _idleAccounted -= assets;

        ITreatyDesk desk = treatyDesk;
        if (address(desk) != address(0) && desk.raisingOf(vault) != 0) {
            IERC20(asset()).forceApprove(address(desk), assets);
            desk.commit(vault, assets);
            emit TreatyCommitted(vault, assets);
            if (address(capitalTerms) != address(0)) capitalTerms.onCommit(vault, assets);
            return 0;
        }
        if (address(capitalTerms) != address(0)) revert Strategy__NotRaising(vault);

        IERC20(asset()).forceApprove(vault, assets);
        shares = IERC4626(vault).deposit(assets, address(this));
        emit Allocated(vault, assets, shares);
    }

    /// @notice Stay in a treaty vault for the year it is raising for, with `shares`.
    /// @param vault A held treaty vault
    /// @param shares nbRV that stay
    function stayInTreaty(address vault, uint256 shares) external nonReentrant onlySyndicate whenNotPaused {
        if (!positions[vault].held || address(treatyDesk) == address(0)) revert Strategy__InvalidParams();
        treatyDesk.stay(vault, shares);
        emit TreatyStay(vault, shares);
        if (address(capitalTerms) != address(0)) {
            capitalTerms.onCommit(vault, IERC4626(vault).convertToAssets(shares));
        }
    }

    /// @notice Book the USDC of a raise that was not completed. Anyone may call it.
    /// @param treatyId The treaty
    /// @return assets USDC back in the strategy's cash
    function claimTreatyRefund(uint256 treatyId) external nonReentrant returns (uint256 assets) {
        if (address(treatyDesk) == address(0)) revert Strategy__InvalidParams();
        address vault;
        (vault, assets) = treatyDesk.refund(treatyId);
        // Already in the price through positionValue: booking it moves nothing.
        _idleAccounted += assets;
        emit TreatyRefunded(vault, treatyId, assets);
        if (IERC20(vault).balanceOf(address(this)) == 0) _release(vault);
    }

    /// @notice Bring back the capital of a closed treaty that does not stay for another
    ///         year: its shares go to the vault's queue. Anyone may call it.
    /// @param vault A held treaty vault
    /// @return epochId The queue epoch of the request
    function recallTreaty(address vault) external nonReentrant returns (uint256 epochId) {
        if (address(treatyDesk) == address(0)) revert Strategy__InvalidParams();
        return _requestReduce(vault, treatyDesk.freeShares(vault, address(this)));
    }

    /// @notice Reduce/Exit: lodge `shares` nbRV of `vault` in the vault's
    ///         pro-rata redemption queue. The syndicate decides; the Sentinel may
    ///         also reduce risk. Proceeds return to the strategy's cash.
    /// @param vault A held vault
    /// @param shares nbRV to redeem
    /// @return epochId The queue epoch of the request
    function requestReduce(address vault, uint256 shares) external nonReentrant returns (uint256 epochId) {
        if (msg.sender != syndicate && !protocolRoles.hasRole(SENTINEL_ROLE, msg.sender)) {
            revert Strategy__Unauthorized(msg.sender);
        }
        return _requestReduce(vault, shares);
    }

    /// @dev Lodges shares in the vault's queue.
    function _requestReduce(address vault, uint256 shares) internal returns (uint256 epochId) {
        Position storage pos = positions[vault];
        if (!pos.held || shares == 0) revert Strategy__InvalidParams();
        if (pos.requestOpen) revert Strategy__RequestOpen(vault, pos.epochId);
        address queue = IComplianceRegistry(IStrategyTargetVault(vault).complianceRegistry()).exitQueue(vault);
        if (queue == address(0)) revert Strategy__NoExitQueue(vault);
        _accrueFees();

        pos.queue = queue;
        pos.requestOpen = true;
        IERC20(vault).forceApprove(queue, shares);
        epochId = IStrategyExitQueue(queue).requestRedemption(shares);
        pos.epochId = epochId;
        emit ReductionRequested(vault, queue, epochId, shares);
    }

    /// @notice Bring a settled reduction back into the strategy. Anyone may call it.
    /// @param vault The vault of the open request
    /// @return assets USDC received
    /// @return sharesReturned nbRV not settled, returned to the strategy
    function claimReduce(address vault) external nonReentrant returns (uint256 assets, uint256 sharesReturned) {
        Position storage pos = positions[vault];
        if (!pos.requestOpen) revert Strategy__NoRequest(vault);
        uint256 epochId = pos.epochId;
        address queue = pos.queue;
        pos.requestOpen = false;
        pos.queue = address(0);
        pos.epochId = 0;
        (assets, sharesReturned) = IStrategyExitQueue(queue).claim(epochId);
        // Already in the price through positionValue: booking it moves nothing.
        _idleAccounted += assets;
        emit ReductionClaimed(vault, epochId, assets, sharesReturned);
        if (IERC20(vault).balanceOf(address(this)) == 0) _release(vault);
    }

    // slither-disable-end reentrancy-no-eth

    /// @notice Book USDC that reached the strategy from outside (late premium
    ///         paid to it, a donation): it enters the price linearly over
    ///         PROFIT_UNLOCK_PERIOD, never at once. Anyone may call it.
    /// @return amount USDC newly locked
    function harvest() external nonReentrant returns (uint256 amount) {
        _realizeProfit();
        // Waiting deposits are the depositors' money, not profit.
        uint256 tracked = _idleAccounted + lockedProfit + totalPendingDeposits;
        uint256 balance = IERC20(asset()).balanceOf(address(this));
        if (balance <= tracked) return 0;
        amount = balance - tracked;
        lockedProfit += amount;
        profitUnlockStart = uint64(block.timestamp);
        profitUnlockEnd = uint64(block.timestamp + PROFIT_UNLOCK_PERIOD);
        emit ProfitLocked(amount, lockedProfit, profitUnlockEnd);
    }

    /// @notice True while a held vault is paused or has a claim awaiting a
    ///         decision: the strategy's price is not trusted then.
    function exitsHeld() public view returns (bool) {
        if (registry.vaultPaused(address(this))) return true;
        uint256 n = _heldVaults.length;
        for (uint256 i = 0; i < n; i++) {
            if (_vaultHeld(_heldVaults[i])) return true;
        }
        return false;
    }

    /// @notice The RedemptionQueue asks the claim manager of the vault it serves
    ///         whether exits are held; the strategy answers for itself, so its
    ///         queue waits instead of settling at zero.
    /// @param vault The vault asked about
    function exitsHeld(address vault) external view returns (bool) {
        return vault == address(this) && exitsHeld();
    }

    /// @notice Accrue the fees now. Anyone may call it.
    function accrueFees() external nonReentrant {
        _accrueFees();
    }

    // --- ERC-4626 ---

    /// @notice NAV: idle USDC, plus the nbRV held at the vaults' price, plus what
    ///         waits in the vaults' queues (shares lodged, or USDC settled and not
    ///         yet claimed). Bounded by MAX_HELD_VAULTS.
    function totalAssets() public view override returns (uint256 total) {
        total = _idle();
        uint256 n = _heldVaults.length;
        for (uint256 i = 0; i < n; i++) {
            total += positionValue(_heldVaults[i]);
        }
    }

    /// @notice Value of the strategy's position in `vault`, queue included.
    /// @param vault A vault
    /// @return value USDC value
    function positionValue(address vault) public view returns (uint256 value) {
        Position storage pos = positions[vault];
        if (!pos.held) return 0;
        IERC4626 v = IERC4626(vault);
        uint256 shares = v.balanceOf(address(this));
        if (pos.requestOpen) {
            IStrategyExitQueue q = IStrategyExitQueue(pos.queue);
            // Only the settled flag is needed; the amounts come from previewClaim.
            // slither-disable-next-line unused-return
            (,,,, bool settled) = q.epochs(pos.epochId);
            if (settled) {
                (uint256 paid, uint256 back) = q.previewClaim(pos.epochId, address(this));
                value += paid;
                shares += back;
            } else {
                shares += q.sharesRequested(pos.epochId, address(this));
            }
        }
        value += v.convertToAssets(shares);
        // USDC waiting in a raise is worth what it is.
        if (address(treatyDesk) != address(0)) value += treatyDesk.pendingOf(vault, address(this));
    }

    /// @notice Immediate deposits: open in Funding and Live, to screened receivers,
    ///         up to the hard cap, when no claim on a held vault is undecided.
    ///         Otherwise the money goes through requestDeposit (see depositRoom).
    function maxDeposit(address receiver) public view override returns (uint256) {
        if (depositsWait()) return 0;
        return depositRoom(receiver);
    }

    /// @notice USDC `receiver` can put in now, at once or waiting on a claim.
    function depositRoom(address receiver) public view returns (uint256) {
        if (status != Status.Funding && status != Status.Live) return 0;
        if (status == Status.Funding && block.timestamp > fundingDeadline) return 0;
        if (_entriesPaused() || !registry.canReceive(receiver)) return 0;
        if (address(capitalTerms) != address(0) && receiver != address(capitalTerms)) return 0;
        uint256 assets = totalAssets() + totalPendingDeposits;
        return assets >= _mandate.hardCap ? 0 : _mandate.hardCap - assets;
    }

    /// @notice True while deposits wait: a held vault has a claim awaiting a
    ///         decision, or a claim approved and not yet paid.
    function depositsWait() public view returns (bool) {
        uint256 n = _heldVaults.length;
        for (uint256 i = 0; i < n; i++) {
            address vault = _heldVaults[i];
            if (_vaultHeld(vault) || _reserveBooked(vault)) return true;
        }
        return false;
    }

    // slither-disable-start reentrancy-no-eth
    /// @notice Put USDC in at any time. With no claim undecided it is an ordinary
    ///         deposit; otherwise the USDC is kept apart and the nbST are issued by
    ///         settleDeposit after the decision, at the price of that moment.
    /// @param assets USDC to put in
    /// @param receiver Who receives the nbST
    /// @return shares nbST minted now (zero when the deposit waits)
    function requestDeposit(uint256 assets, address receiver) external nonReentrant returns (uint256 shares) {
        if (assets == 0) revert Strategy__InvalidParams();
        uint256 room = depositRoom(receiver);
        if (assets > room) revert ERC4626ExceededMaxDeposit(receiver, assets, room);
        if (!depositsWait()) {
            shares = previewDeposit(assets);
            _deposit(_msgSender(), receiver, assets, shares);
            return shares;
        }
        if (_msgSender() != receiver) registry.requireCanReceive(_msgSender());
        pendingDeposit[receiver] += assets;
        totalPendingDeposits += assets;
        emit DepositRequested(_msgSender(), receiver, assets);
        IERC20(asset()).safeTransferFrom(_msgSender(), address(this), assets);
    }

    /// @notice Issue the nbST of a waiting deposit once the claim is decided.
    ///         Anyone may call it; the nbST go to the receiver.
    /// @param receiver Whose waiting deposit
    /// @return shares nbST minted
    function settleDeposit(address receiver) external nonReentrant returns (uint256 shares) {
        if (depositsWait()) revert Strategy__DepositsWait();
        uint256 assets = pendingDeposit[receiver];
        if (assets == 0) revert Strategy__NoPendingDeposit(receiver);
        _accrueFees();
        shares = previewDeposit(assets);
        pendingDeposit[receiver] = 0;
        totalPendingDeposits -= assets;
        _idleAccounted += assets;
        emit DepositSettled(receiver, assets, shares);
        emit Deposit(receiver, receiver, assets, shares);
        _mint(receiver, shares);
    }

    /// @notice Take back a waiting deposit, before it is settled.
    /// @return assets USDC returned
    function cancelDeposit() external nonReentrant returns (uint256 assets) {
        assets = pendingDeposit[_msgSender()];
        if (assets == 0) revert Strategy__NoPendingDeposit(_msgSender());
        pendingDeposit[_msgSender()] = 0;
        totalPendingDeposits -= assets;
        emit DepositCancelled(_msgSender(), assets);
        IERC20(asset()).safeTransfer(_msgSender(), assets);
    }

    // slither-disable-end reentrancy-no-eth

    /// @notice Share mirror of maxDeposit.
    function maxMint(address receiver) public view override returns (uint256) {
        return _convertToShares(maxDeposit(receiver), Math.Rounding.Floor);
    }

    /// @notice Exits are capped at the idle cash. Once Live, the part the queued
    ///         nbST are worth is kept for the strategy's own redemption queue.
    function maxWithdraw(address owner_) public view override returns (uint256) {
        if (status == Status.Draft || registry.isBlocked(owner_) || exitsHeld()) return 0;
        uint256 available = _idle();
        address queue = registry.exitQueue(address(this));
        if (owner_ != queue && queue != address(0)) {
            uint256 kept = _convertToAssets(balanceOf(queue), Math.Rounding.Ceil);
            available = available > kept ? available - kept : 0;
        }
        return Math.min(_convertToAssets(balanceOf(owner_), Math.Rounding.Floor), available);
    }

    /// @notice Share mirror of maxWithdraw.
    function maxRedeem(address owner_) public view override returns (uint256) {
        return _convertToShares(maxWithdraw(owner_), Math.Rounding.Floor);
    }

    /// @inheritdoc ERC4626
    function deposit(uint256 assets, address receiver) public override nonReentrant returns (uint256) {
        return super.deposit(assets, receiver);
    }

    /// @inheritdoc ERC4626
    function mint(uint256 shares, address receiver) public override nonReentrant returns (uint256) {
        return super.mint(shares, receiver);
    }

    /// @inheritdoc ERC4626
    function withdraw(uint256 assets, address receiver, address owner_) public override nonReentrant returns (uint256) {
        return super.withdraw(assets, receiver, owner_);
    }

    /// @inheritdoc ERC4626
    function redeem(uint256 shares, address receiver, address owner_) public override nonReentrant returns (uint256) {
        return super.redeem(shares, receiver, owner_);
    }

    // --- Views ---

    /// @notice The immutable mandate.
    function mandate() external view returns (Mandate memory) {
        return _mandate;
    }

    /// @notice Vaults currently held.
    function heldVaults() external view returns (address[] memory) {
        return _heldVaults;
    }

    /// @notice Idle USDC in the strategy.
    function idleAssets() external view returns (uint256) {
        return _idle();
    }

    /// @notice The RedemptionQueue reads the claim manager of the vault it serves:
    ///         the strategy is its own, through exitsHeld(address).
    function claimManager() external view returns (address) {
        return address(this);
    }

    /// @notice The registry, under the name the RedemptionQueue and the ledger read.
    function complianceRegistry() external view returns (address) {
        return address(registry);
    }

    // --- Internal ---

    /// @dev 18-decimal nbST over 6-decimal USDC, and virtual shares against inflation.
    function _decimalsOffset() internal pure override returns (uint8) {
        return 12;
    }

    /// @dev Compliance on every nbST movement, then the share-time ledger.
    function _update(address from, address to, uint256 value) internal override {
        registry.requireCanTransfer(from, to, value);
        super._update(from, to, value);
        IStrategyLedger(shareLedger).onShareUpdate(from, to, value);
    }

    /// @dev Money enters only from a screened payer; fees accrue first.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        if (caller != receiver) registry.requireCanReceive(caller);
        super._deposit(caller, receiver, assets, shares);
        _idleAccounted += assets;
    }

    /// @dev Proceeds go to the holder or to a screened address; never beyond the idle cash.
    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
    {
        if (receiver != owner_) registry.requireCanReceive(receiver);
        _realizeProfit();
        if (assets > _idleAccounted) revert Strategy__InsufficientCash(assets, _idleAccounted);
        _idleAccounted -= assets;
        super._withdraw(caller, receiver, owner_, assets, shares);
    }

    /// @dev Fees are taken before any share price is used: management on NAV over
    ///      time, performance on the gain above the high-water mark. Both minted as
    ///      nbST to the fee recipient, rounded up as a liability. When the recipient
    ///      cannot receive shares the clock is not advanced, so nothing is lost.
    function _accrueFees() internal {
        if (status != Status.Live) return;
        uint256 supply = totalSupply();
        uint256 nav = totalAssets();
        uint64 last = lastFeeAccrual;
        if (supply == 0 || nav == 0 || block.timestamp == last) return;
        if (!registry.canReceive(feeRecipient)) return;

        uint256 mgmtAssets = Math.mulDiv(
            nav, uint256(_mandate.managementFeeBps) * (block.timestamp - last), BPS * YEAR, Math.Rounding.Ceil
        );
        uint256 price = _pricePerShare(nav, supply);
        uint256 perfAssets = 0;
        uint256 hwm = highWaterMark;
        if (price > hwm) {
            uint256 gain = Math.mulDiv(price - hwm, supply, 1e18);
            perfAssets = Math.mulDiv(gain, _mandate.performanceFeeBps, BPS, Math.Rounding.Ceil);
        }
        uint256 feeAssets = mgmtAssets + perfAssets;
        lastFeeAccrual = uint64(block.timestamp);
        uint256 feeShares = 0;
        uint256 perfShares = 0;
        if (feeAssets != 0 && feeAssets < nav) {
            feeShares = Math.mulDiv(feeAssets, supply, nav - feeAssets, Math.Rounding.Ceil);
            perfShares = Math.mulDiv(feeShares, perfAssets, feeAssets);
        }
        // Every write before the mint: the mint calls the share ledger.
        uint256 newPrice = _pricePerShare(nav, supply + feeShares);
        if (newPrice > hwm) highWaterMark = newPrice;
        emit FeesAccrued(feeShares - perfShares, perfShares, highWaterMark);
        if (feeShares != 0) _mint(feeRecipient, feeShares);
    }

    /// @dev Removes a vault with no shares and no open request from the held set.
    function _release(address vault) internal {
        Position storage pos = positions[vault];
        if (!pos.held || pos.requestOpen) return;
        if (address(treatyDesk) != address(0) && treatyDesk.pendingOf(vault, address(this)) != 0) return;
        pos.held = false;
        uint256 n = _heldVaults.length;
        for (uint256 i = 0; i < n; i++) {
            if (_heldVaults[i] == vault) {
                _heldVaults[i] = _heldVaults[n - 1];
                _heldVaults.pop();
                break;
            }
        }
        emit VaultHeld(vault, false);
    }

    /// @dev Booked cash plus the profit released so far. Never the token balance.
    function _idle() internal view returns (uint256) {
        return _idleAccounted + _unlockedProfit();
    }

    /// @dev The part of lockedProfit released by now, linearly.
    function _unlockedProfit() internal view returns (uint256) {
        uint256 locked = lockedProfit;
        if (locked == 0) return 0;
        uint64 end = profitUnlockEnd;
        if (block.timestamp >= end) return locked;
        return Math.mulDiv(locked, block.timestamp - profitUnlockStart, end - profitUnlockStart);
    }

    /// @dev Moves the released profit into the booked cash and restarts the clock.
    function _realizeProfit() internal {
        uint256 unlocked = _unlockedProfit();
        if (unlocked != 0) {
            lockedProfit -= unlocked;
            _idleAccounted += unlocked;
        }
        profitUnlockStart = uint64(block.timestamp);
        if (lockedProfit == 0) profitUnlockEnd = uint64(block.timestamp);
    }

    /// @dev True when `vault` has a claim approved and not yet paid: its reserve
    ///      is booked and could still come back. Vaults without the getter (none
    ///      today) count as having none.
    function _reserveBooked(address vault) internal view returns (bool) {
        (bool ok, bytes memory data) = vault.staticcall(abi.encodeWithSignature("totalPendingClaims()"));
        return ok && data.length >= 32 && abi.decode(data, (uint256)) != 0;
    }

    /// @dev True when the strategy or a held vault is paused: nothing enters then.
    function _entriesPaused() internal view returns (bool) {
        if (registry.vaultPaused(address(this))) return true;
        uint256 n = _heldVaults.length;
        for (uint256 i = 0; i < n; i++) {
            address vault = _heldVaults[i];
            if (IComplianceRegistry(IStrategyTargetVault(vault).complianceRegistry()).vaultPaused(vault)) return true;
        }
        return false;
    }

    /// @dev True when `vault` is paused or has a claim awaiting a decision.
    function _vaultHeld(address vault) internal view returns (bool) {
        if (IComplianceRegistry(IStrategyTargetVault(vault).complianceRegistry()).vaultPaused(vault)) return true;
        address cm = IStrategyClaimManaged(vault).claimManager();
        return cm != address(0) && IStrategyExitHold(cm).exitsHeld(vault);
    }

    function _pricePerShare(uint256 nav, uint256 supply) internal pure returns (uint256) {
        if (supply == 0) return 0;
        return Math.mulDiv(nav, 1e18, supply);
    }
}

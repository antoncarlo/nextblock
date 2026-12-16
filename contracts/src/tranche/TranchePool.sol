// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IComplianceRegistry} from "../ComplianceRegistry.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../ProtocolRoles.sol";
import {
    IStrategyClaimManaged,
    IStrategyExitHold,
    IStrategyExitQueue,
    IStrategyTargetVault
} from "../strategy/StrategyVault.sol";
import {TrancheVault} from "./TrancheVault.sol";

/// @title TranchePool
/// @author Anton Carlo Santoro
/// @notice Splits ONE NextBlock vault, ours or of a partner pool, in two classes
///         of shares. The junior takes the first loss and keeps what the vault
///         earns beyond the senior's rate. The senior is owed its capital plus a
///         fixed yearly rate, and loses only once the junior is gone.
/// @dev THE SPLIT has no memory of gains and losses: the senior is worth the lesser
///      of what it is owed and what there is, the junior the rest. So it does not
///      matter when, or how often, anyone calls.
///      - The rate is owed whatever the vault earns: in a poor year the junior pays
///        it out of its own capital. When even that is gone the senior gets less.
///      - The junior must stay at least juniorMinBps of the pool. No senior enters
///        and no junior leaves past that; the junior may fall below it by losses.
///      - Money goes in and out of the vault by rules, not by an operator: anyone
///        may call invest, requestCash, claimCash and harvest.
///      - While the vault is held (paused, or a claim awaits a decision) nobody
///        enters or leaves: the loss is booked first, then split.
///      - Cash is the pool's own book; USDC from outside (late premium paid to the
///        pool, which holds the vault's shares) enters the price over a week.
///      - NextBlock takes nothing here. Its fees are taken in the vault below, once.
contract TranchePool is ReentrancyGuard, ProtocolRoleConstants {
    using SafeERC20 for IERC20;

    // --- Types ---

    /// @notice What is fixed when the pool is created.
    struct Terms {
        uint16 juniorMinBps; // least share of the pool that must be junior
        uint16 seniorRateBps; // yearly rate owed to the senior
        uint256 cap; // USDC the pool may be worth before deposits close
    }

    // --- Constants ---

    /// @notice Basis-points denominator.
    uint256 public constant BPS = 10_000;
    /// @notice Seconds in a year.
    uint256 public constant YEAR = 365 days;
    /// @notice Least junior share a pool may be created with (5%).
    uint256 public constant MIN_JUNIOR_BPS = 500;
    /// @notice Largest junior share a pool may be created with (90%).
    uint256 public constant MAX_JUNIOR_BPS = 9_000;
    /// @notice Highest senior rate (30% a year).
    uint256 public constant MAX_SENIOR_RATE_BPS = 3_000;
    /// @notice Asked for beyond what the queues need now: their shares go on earning
    ///         while the request waits in the vault's queue. What is left over is
    ///         invested again.
    uint256 public constant REQUEST_MARGIN_BPS = 100;
    /// @notice Period over which USDC arriving from outside enters the price.
    uint256 public constant PROFIT_UNLOCK_PERIOD = 7 days;

    // --- Immutables ---

    /// @notice Central protocol access manager.
    ProtocolRoles public immutable protocolRoles;
    /// @notice Registry screening the holders.
    IComplianceRegistry public immutable registry;
    /// @notice USDC.
    IERC20 public immutable asset;
    /// @notice The vault that is split.
    IERC4626 public immutable underlying;
    /// @notice Senior shares.
    TrancheVault public immutable senior;
    /// @notice Junior shares.
    TrancheVault public immutable junior;
    /// @notice Least share of the pool that must be junior, in basis points.
    uint256 public immutable juniorMinBps;
    /// @notice Yearly rate owed to the senior, in basis points.
    uint256 public immutable seniorRateBps;
    /// @notice USDC the pool may be worth before deposits close.
    uint256 public immutable cap;

    // --- State ---

    /// @notice Cash booked by deposits, exits and orders.
    uint256 internal _idle;
    /// @notice Shares of the vault held here, those waiting in its queue excluded.
    uint256 public vaultShares;
    /// @notice What the senior was owed at _owedAt.
    uint256 internal _owed;
    /// @notice When _owed was last written.
    uint64 internal _owedAt;
    /// @notice No more capital is taken; exits go on.
    bool public closed;

    /// @notice A request is waiting in the vault's redemption queue.
    bool public requestOpen;
    /// @notice The queue that request is in.
    address public requestQueue;
    /// @notice The epoch of that request.
    uint256 public requestEpoch;

    /// @notice Outside USDC booked and not yet released into the price.
    uint256 public lockedProfit;
    /// @notice Start of the current release of lockedProfit.
    uint64 public profitUnlockStart;
    /// @notice End of the current release of lockedProfit.
    uint64 public profitUnlockEnd;

    // --- Events ---

    /// @notice USDC was put to work in the vault.
    event Invested(uint256 assets, uint256 shares);
    /// @notice Shares were lodged in the vault's queue to pay exits.
    event CashRequested(address indexed queue, uint256 indexed epochId, uint256 shares);
    /// @notice A settled request came back.
    event CashClaimed(uint256 indexed epochId, uint256 assets, uint256 sharesReturned);
    /// @notice Outside USDC was booked and will enter the price by `unlockEnd`.
    event ProfitLocked(uint256 amount, uint256 totalLocked, uint64 unlockEnd);
    /// @notice The pool stopped or resumed taking capital.
    event ClosedSet(bool closed, address indexed by);

    // --- Errors ---

    /// @notice Malformed parameters.
    error TranchePool__InvalidParams();
    /// @notice Caller is not allowed.
    error TranchePool__Unauthorized(address caller);
    /// @notice The pool is held.
    error TranchePool__Held();
    /// @notice A request is already waiting in the vault's queue.
    error TranchePool__RequestOpen(uint256 epochId);
    /// @notice No request to claim.
    error TranchePool__NoRequest();
    /// @notice The vault has no redemption queue.
    error TranchePool__NoExitQueue();
    /// @notice The vault gave shares worth less than what it was paid.
    error TranchePool__EntryLoss(uint256 value, uint256 assets);

    // --- Constructor ---

    /// @notice Init parameters, grouped to keep the stack shallow.
    struct InitParams {
        IERC4626 underlying;
        address protocolRoles;
        address registry;
        address shareLedger;
        string seniorName;
        string seniorSymbol;
        string juniorName;
        string juniorSymbol;
        Terms terms;
    }

    /// @param p Init parameters
    constructor(InitParams memory p) {
        if (
            address(p.underlying) == address(0) || p.protocolRoles == address(0) || p.registry == address(0)
                || p.shareLedger == address(0) || p.terms.juniorMinBps < MIN_JUNIOR_BPS
                || p.terms.juniorMinBps > MAX_JUNIOR_BPS || p.terms.seniorRateBps == 0
                || p.terms.seniorRateBps > MAX_SENIOR_RATE_BPS || p.terms.cap == 0
        ) revert TranchePool__InvalidParams();
        protocolRoles = ProtocolRoles(p.protocolRoles);
        registry = IComplianceRegistry(p.registry);
        underlying = p.underlying;
        asset = IERC20(p.underlying.asset());
        juniorMinBps = p.terms.juniorMinBps;
        seniorRateBps = p.terms.seniorRateBps;
        cap = p.terms.cap;
        _owedAt = uint64(block.timestamp);
        senior = new TrancheVault(asset, p.seniorName, p.seniorSymbol, p.registry, p.shareLedger);
        junior = new TrancheVault(asset, p.juniorName, p.juniorSymbol, p.registry, p.shareLedger);
    }

    // --- The split ---

    /// @notice Everything there is: cash, shares of the vault at its own price, and
    ///         what waits in its queue.
    function totalValue() public view returns (uint256 value) {
        value = idleAssets();
        uint256 shares = vaultShares;
        if (requestOpen) {
            IStrategyExitQueue q = IStrategyExitQueue(requestQueue);
            // slither-disable-next-line unused-return
            (,,,, bool settled) = q.epochs(requestEpoch);
            if (settled) {
                (uint256 paid, uint256 back) = q.previewClaim(requestEpoch, address(this));
                value += paid;
                shares += back;
            } else {
                shares += q.sharesRequested(requestEpoch, address(this));
            }
        }
        value += underlying.convertToAssets(shares);
    }

    /// @notice What the senior is owed now: its capital and its rate.
    function seniorOwed() public view returns (uint256) {
        uint256 owed = _owed;
        return owed + Math.mulDiv(owed, seniorRateBps * (block.timestamp - _owedAt), BPS * YEAR);
    }

    /// @notice What each class is worth now.
    /// @return seniorValue The lesser of what it is owed and what there is
    /// @return juniorValue The rest
    function split() public view returns (uint256 seniorValue, uint256 juniorValue) {
        uint256 total = totalValue();
        seniorValue = Math.min(seniorOwed(), total);
        juniorValue = total - seniorValue;
    }

    /// @notice What the class `tranche` is worth now.
    /// @param tranche The senior or the junior shares
    function assetsOf(address tranche) external view returns (uint256) {
        (uint256 s, uint256 j) = split();
        return tranche == address(senior) ? s : tranche == address(junior) ? j : 0;
    }

    /// @notice The least the junior may be worth for the senior there is.
    function juniorFloor() public view returns (uint256) {
        return Math.mulDiv(seniorOwed(), juniorMinBps, BPS - juniorMinBps, Math.Rounding.Ceil);
    }

    /// @notice Cash booked, with the outside USDC released so far.
    function idleAssets() public view returns (uint256) {
        return _idle + _unlockedProfit();
    }

    // --- What may enter and leave ---

    /// @notice USDC the class `tranche` may still take. Never more than the vault
    ///         can put to work: idle cash would cost the junior the senior's rate.
    /// @param tranche The senior or the junior shares
    function roomFor(address tranche) external view returns (uint256 room) {
        if (closed || exitsHeld() || registry.exitQueue(address(underlying)) == address(0)) return 0;
        uint256 total = totalValue();
        uint256 owed = seniorOwed();
        // Junior money put in now would pay the senior's loss the same instant.
        if (owed != 0 && total <= owed) return 0;
        room = total >= cap ? 0 : cap - total;
        uint256 takes = underlying.maxDeposit(address(this));
        uint256 waiting = _freeCash();
        room = Math.min(room, takes > waiting ? takes - waiting : 0);
        if (tranche == address(senior)) {
            uint256 most = Math.mulDiv(total - owed, BPS - juniorMinBps, juniorMinBps);
            room = Math.min(room, most > owed ? most - owed : 0);
        }
    }

    /// @notice USDC the class `tranche` can pay to `owner` now. The senior's queue
    ///         comes first, then the junior's, then whoever exits directly.
    /// @param tranche The senior or the junior shares
    /// @param owner Holder asking
    function payableTo(address tranche, address owner) external view returns (uint256) {
        if (exitsHeld()) return 0;
        uint256 cash = idleAssets();
        (uint256 s, uint256 j) = _queued();
        if (tranche == address(senior)) {
            if (owner == registry.exitQueue(tranche)) return cash;
            return cash > s + j ? cash - s - j : 0;
        }
        uint256 free = _juniorFree();
        if (owner == registry.exitQueue(tranche)) return Math.min(free, cash > s ? cash - s : 0);
        return Math.min(free - j, cash > s + j ? cash - s - j : 0);
    }

    /// @notice True while nobody enters or leaves: this pool is paused, or the vault
    ///         is paused or has a claim awaiting a decision.
    function exitsHeld() public view returns (bool) {
        if (registry.vaultPaused(address(this))) return true;
        address v = address(underlying);
        if (IComplianceRegistry(IStrategyTargetVault(v).complianceRegistry()).vaultPaused(v)) return true;
        address cm = IStrategyClaimManaged(v).claimManager();
        return cm != address(0) && IStrategyExitHold(cm).exitsHeld(v);
    }

    /// @notice The redemption queues and the strategies ask the claim manager of a
    ///         vault whether its exits are held; the pool answers for its two classes.
    /// @param tranche The vault asked about
    function exitsHeld(address tranche) external view returns (bool) {
        return (tranche == address(senior) || tranche == address(junior)) && exitsHeld();
    }

    // --- Called by the two classes ---

    /// @notice Book USDC a class has just sent here. Only the two classes.
    /// @param assets USDC received
    function onDeposit(uint256 assets) external nonReentrant {
        if (msg.sender == address(senior)) {
            _owed = seniorOwed() + assets;
            _owedAt = uint64(block.timestamp);
        } else if (msg.sender != address(junior)) {
            revert TranchePool__Unauthorized(msg.sender);
        }
        _idle += assets;
    }

    /// @notice Pay an exit. Only the two classes, which have checked payableTo.
    /// @param assets USDC to pay
    /// @param to Receiver
    function onWithdraw(uint256 assets, address to) external nonReentrant {
        if (msg.sender == address(senior)) {
            uint256 owed = seniorOwed();
            uint256 worth = Math.min(owed, totalValue());
            // In proportion to what the senior is worth: who leaves after a loss
            // gives up its part of what is still owed, and no more than that.
            _owed = worth == 0 ? owed : owed - Math.mulDiv(owed, assets, worth);
            _owedAt = uint64(block.timestamp);
        } else if (msg.sender != address(junior)) {
            revert TranchePool__Unauthorized(msg.sender);
        }
        _realizeProfit();
        _idle -= assets;
        asset.safeTransfer(to, assets);
    }

    // --- Orders: anyone may call them ---

    // Every entry point is nonReentrant; the vault and its queue are the protocol's,
    // and what they return is booked after the call by construction.
    // slither-disable-start reentrancy-no-eth

    // What was paid, read before the call, is compared on purpose with what was received.
    // slither-disable-start reentrancy-balance

    /// @notice Put to work in the vault the cash no queue is waiting for.
    /// @return assets USDC invested
    function invest() external nonReentrant returns (uint256 assets) {
        if (closed || exitsHeld()) revert TranchePool__Held();
        _realizeProfit();
        assets = Math.min(_freeCash(), underlying.maxDeposit(address(this)));
        if (assets == 0) return 0;
        asset.forceApprove(address(underlying), assets);
        uint256 shares = underlying.deposit(assets, address(this));
        _idle -= assets;
        vaultShares += shares;
        // A vault that prices entries above exits (claim reserves) is bought later.
        uint256 value = underlying.convertToAssets(shares);
        if (value + assets / BPS + 2 < assets) revert TranchePool__EntryLoss(value, assets);
        emit Invested(assets, shares);
    }

    // slither-disable-end reentrancy-balance

    /// @notice Lodge in the vault's queue the shares needed to pay those who wait in
    ///         the queues of the two classes.
    /// @return shares Shares lodged
    function requestCash() external nonReentrant returns (uint256 shares) {
        if (exitsHeld()) revert TranchePool__Held();
        if (requestOpen) revert TranchePool__RequestOpen(requestEpoch);
        (uint256 s, uint256 j) = _queued();
        uint256 cash = idleAssets();
        uint256 needed = s + j;
        if (needed <= cash) return 0;
        needed += Math.mulDiv(needed, REQUEST_MARGIN_BPS, BPS, Math.Rounding.Ceil);
        address queue = registry.exitQueue(address(underlying));
        if (queue == address(0)) revert TranchePool__NoExitQueue();
        shares = Math.min(vaultShares, underlying.convertToShares(needed - cash));
        if (shares == 0) return 0;
        IERC20(address(underlying)).forceApprove(queue, shares);
        uint256 epochId = IStrategyExitQueue(queue).requestRedemption(shares);
        vaultShares -= shares;
        requestOpen = true;
        requestQueue = queue;
        requestEpoch = epochId;
        emit CashRequested(queue, epochId, shares);
    }

    /// @notice Bring back a settled request.
    /// @return assets USDC received
    /// @return sharesReturned Shares not settled
    function claimCash() external nonReentrant returns (uint256 assets, uint256 sharesReturned) {
        if (!requestOpen) revert TranchePool__NoRequest();
        uint256 epochId = requestEpoch;
        (assets, sharesReturned) = IStrategyExitQueue(requestQueue).claim(epochId);
        requestOpen = false;
        requestQueue = address(0);
        requestEpoch = 0;
        _idle += assets;
        vaultShares += sharesReturned;
        emit CashClaimed(epochId, assets, sharesReturned);
    }

    // slither-disable-end reentrancy-no-eth

    /// @notice Book USDC that reached the pool from outside, such as a premium paid
    ///         late to who held the vault's shares. It enters the price over a week.
    /// @return amount USDC newly locked
    function harvest() external nonReentrant returns (uint256 amount) {
        _realizeProfit();
        uint256 tracked = _idle + lockedProfit;
        uint256 balance = asset.balanceOf(address(this));
        if (balance <= tracked) return 0;
        amount = balance - tracked;
        // The end moves in proportion to what is added, so a few cents sent here
        // again and again cannot keep the rest locked.
        uint256 left = profitUnlockEnd > block.timestamp ? profitUnlockEnd - block.timestamp : 0;
        uint256 period = (lockedProfit * left + amount * PROFIT_UNLOCK_PERIOD) / (lockedProfit + amount);
        lockedProfit += amount;
        profitUnlockEnd = uint64(block.timestamp + period);
        emit ProfitLocked(amount, lockedProfit, profitUnlockEnd);
    }

    // --- Governance ---

    /// @notice Stop taking capital. SENTINEL_ROLE or OWNER_ROLE. Exits go on.
    function close() external {
        if (!protocolRoles.hasRole(SENTINEL_ROLE, msg.sender)) _requireOwner();
        closed = true;
        emit ClosedSet(true, msg.sender);
    }

    /// @notice Take capital again. Only OWNER_ROLE.
    function reopen() external {
        _requireOwner();
        closed = false;
        emit ClosedSet(false, msg.sender);
    }

    // --- Internal ---

    /// @dev What the junior may take out without going under its floor.
    function _juniorFree() internal view returns (uint256) {
        // slither-disable-next-line unused-return
        (, uint256 j) = split();
        uint256 floor = juniorFloor();
        return j > floor ? j - floor : 0;
    }

    /// @dev USDC the two queues can be paid: all of the senior's, and of the
    ///      junior's only what its floor lets out.
    function _queued() internal view returns (uint256 s, uint256 j) {
        s = _queuedIn(senior);
        j = Math.min(_queuedIn(junior), _juniorFree());
    }

    function _queuedIn(TrancheVault tranche) internal view returns (uint256) {
        address queue = registry.exitQueue(address(tranche));
        return queue == address(0) ? 0 : tranche.previewRedeem(tranche.balanceOf(queue));
    }

    /// @dev Cash no queue is waiting for.
    function _freeCash() internal view returns (uint256) {
        uint256 cash = idleAssets();
        (uint256 s, uint256 j) = _queued();
        return cash > s + j ? cash - s - j : 0;
    }

    /// @dev The part of lockedProfit released by now, linearly.
    function _unlockedProfit() internal view returns (uint256) {
        uint256 locked = lockedProfit;
        if (locked == 0) return 0;
        uint64 end = profitUnlockEnd;
        if (block.timestamp >= end) return locked;
        return Math.mulDiv(locked, block.timestamp - profitUnlockStart, end - profitUnlockStart);
    }

    /// @dev Moves the released profit into the cash and restarts the clock.
    function _realizeProfit() internal {
        uint256 unlocked = _unlockedProfit();
        if (unlocked != 0) {
            lockedProfit -= unlocked;
            _idle += unlocked;
        }
        profitUnlockStart = uint64(block.timestamp);
    }

    function _requireOwner() internal view {
        if (!protocolRoles.hasRole(OWNER_ROLE, msg.sender)) revert TranchePool__Unauthorized(msg.sender);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IComplianceRegistry} from "../ComplianceRegistry.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../ProtocolRoles.sol";
import {StrategyVault} from "../strategy/StrategyVault.sol";
import {ICapitalTerms} from "./ICapitalTerms.sol";
import {ITreatyDesk} from "./ITreatyDesk.sol";

/// @title CapitalTerms
/// @author Anton Carlo Santoro
/// @custom:security-contact info@nextblock.finance
/// @notice The terms of the capital of one strategy. Whoever invests chooses when it can
///         leave: at any time, after 3, 6 or 9 months, or after 12 months. The longer the
///         term, the larger the part of the premium.
///
///         PREMIUM: what the strategy earns, net of claims and fees, is divided by weight
///         and by amount. Nothing is promised: the weights divide what came in. A loss is
///         shared by amount alone, whatever the term.
///
///         LOCKS: 3, 6 and 9 months run from the deposit. 12 months run from the start of
///         the cover: until the strategy puts the money on a treaty the deposit waits, on
///         the weight of the shortest term, and after the longest wait it can leave.
///
///         RULE: at any date, the capital that may leave by then is at most the cash of the
///         strategy plus the treaties that end by then. A deposit or a commitment to a
///         treaty that would break it is refused, so no treaty is left without its capital
///         before its end.
///
///         EXITS: in USDC, out of the cash of the strategy, once the term is over. While a
///         claim on a vault of the strategy awaits a decision nobody leaves, not even who is
///         past its term.
/// @dev The contract is the only holder of the strategy's nbST, as an approved venue of the
///      ComplianceRegistry. Positions belong to screened addresses and never move.
///      The money is kept in six pools: one per term, plus the 12-month deposits that wait.
///      A gain of G gives pool p the part G * value(p) * weight(p) / sum(value * weight); the
///      last pool takes the rounding, so the parts always add up to G. A loss is divided by
///      value and remembered while a claim is undecided or unpaid: if the reserve comes back,
///      it goes back to the pools that carried it and not by weight.
contract CapitalTerms is ICapitalTerms, ProtocolRoleConstants, ReentrancyGuard {
    using SafeCast for uint256;
    using SafeERC20 for IERC20;

    // --- Types ---

    /// @notice Money on the same terms.
    struct Pool {
        uint256 value; // USDC
        uint256 shares; // how it is divided
        uint256 debt; // part of a loss that may still come back
    }

    /// @notice Deposits of one pool that unlock together.
    struct Bucket {
        uint64 unlock; // when they may leave
        uint64 waitUntil; // for deposits waiting for a cover: when the wait is over
        uint64 treatyId; // the raise they wait on, while it is open
        uint8 term;
        uint8 pool;
        bool over; // unlocked: the money is in the pool without a term
        uint256 shares; // of the pool
        uint256 units; // how the bucket is divided among its positions
        uint256 renewUnits; // of these, how many go on for another term
        uint256 freeShares; // once over: shares of the pool without a term, for the others
        uint256 nextUnits; // once over: units of the next bucket, for those who go on
        uint256 next; // the next bucket
    }

    /// @notice One deposit. `bucket` zero means no term: `units` are then shares of that pool.
    struct Position {
        address owner;
        bool renew;
        uint256 bucket;
        uint256 units;
    }

    // --- Constants ---

    /// @notice Weights are in basis points of the shortest term.
    uint256 public constant BPS = 10_000;
    /// @notice Number of terms: none, 3, 6, 9 and 12 months.
    uint256 public constant TERMS = 5;
    /// @notice The term that starts with the cover.
    uint8 public constant COVER_TERM = 4;
    /// @notice The pool of the 12-month deposits that wait for a cover.
    uint8 public constant WAITING = 5;
    /// @notice The most a weight may be, against the shortest term.
    uint256 public constant MAX_WEIGHT_RATIO = 5;
    /// @notice Unlock dates fall on multiples of this, so that they stay few.
    uint64 public constant GRID = 7 days;
    /// @notice The most buckets open at a time: every loop is bounded.
    uint256 public constant MAX_BUCKETS = 160;
    /// @notice Longest wait governance may allow.
    uint64 public constant WAIT_CEILING = 180 days;
    /// @notice Rounding allowed in the rule on the dates, USDC units.
    uint256 public constant DUST = 100;

    uint256 private constant POOLS = 6;
    uint256 private constant SHARE_SCALE = 1e6;

    // --- Immutables ---

    /// @notice The strategy.
    StrategyVault public immutable strategy;
    /// @notice The desk that raises the capital of the treaties.
    ITreatyDesk public immutable desk;
    /// @notice Central role manager.
    ProtocolRoles public immutable protocolRoles;
    /// @notice Registry that screens the investors.
    IComplianceRegistry public immutable registry;
    /// @notice USDC.
    IERC20 public immutable asset;

    // --- State ---

    /// @notice Length of each term, in seconds; the first is zero.
    uint64[5] public durations = [uint64(0), 90 days, 180 days, 270 days, 365 days];
    /// @notice Weight of each term in the division of the premium, in basis points.
    uint256[5] public weights = [uint256(10_000), 12_500, 15_000, 17_500, 20_000];
    /// @notice Longest wait of a 12-month deposit for the cover to start.
    uint64 public maxWait = 60 days;
    /// @notice nbST this contract accounts for. What is sent to it from outside is not.
    uint256 public bookedShares;
    /// @notice USDC value of the nbST at the last update: always the sum of the pools.
    uint256 public totalValue;
    /// @notice Number of positions; ids start from 1.
    uint256 public positionCount;
    /// @notice USDC an investor put in and has not taken out.
    mapping(address => uint256) public deposited;

    Pool[6] private _pools;
    mapping(uint256 => Bucket) private _buckets;
    uint256 private _bucketCount;
    uint256[] private _open;
    mapping(bytes32 => uint256) private _bucketAt;
    mapping(uint256 => Position) private _positions;
    mapping(address => uint256[]) private _positionsOf;

    // --- Events ---

    /// @notice A deposit on a term. `unlock` is the last day of the wait for a 12-month one.
    event Deposited(
        uint256 indexed positionId, address indexed owner, uint8 indexed term, uint256 assets, uint64 unlock
    );
    /// @notice USDC paid out.
    event Withdrawn(uint256 indexed positionId, address indexed owner, uint256 assets);
    /// @notice A position without a term took one.
    event Relocked(uint256 indexed positionId, uint8 indexed term, uint64 unlock);
    /// @notice The owner chose what happens at the end of the term.
    event RenewalSet(uint256 indexed positionId, bool renew);
    /// @notice A gain or a loss was divided among the pools.
    event ValueDivided(uint256 oldValue, uint256 newValue);
    /// @notice Deposits that waited are locked until the end of a treaty.
    event LockStarted(uint256 indexed bucketId, uint256 indexed treatyId, uint64 unlock);
    /// @notice The raise failed: the deposits wait again.
    event LockUndone(uint256 indexed bucketId, uint256 indexed treatyId);
    /// @notice A lock ended.
    event BucketUnlocked(uint256 indexed bucketId, uint256 value);
    /// @notice Governance set the terms.
    event TermsSet(uint64[5] durations, uint256[5] weights, uint64 maxWait);

    // --- Errors ---

    /// @notice Zero or malformed parameter.
    error CapitalTerms__InvalidParams();
    /// @notice The caller may not do this.
    error CapitalTerms__Unauthorized(address caller);
    /// @notice The term of the position is not over.
    error CapitalTerms__Locked(uint256 positionId, uint64 unlock);
    /// @notice A treaty that ends at `expiry` would be left short of its capital.
    error CapitalTerms__TreatyUncovered(uint64 expiry, uint256 mayLeave, uint256 available);
    /// @notice The strategy can pay less than asked now.
    error CapitalTerms__CashTooLow(uint256 asked, uint256 available);
    /// @notice The investor would hold more than it may.
    error CapitalTerms__InvestorLimit(uint256 wouldHold, uint256 limit);
    /// @notice Too many different unlock dates.
    error CapitalTerms__TooManyBuckets();

    modifier onlyProtocolRole(bytes32 role) {
        if (!protocolRoles.hasRole(role, msg.sender)) revert CapitalTerms__Unauthorized(msg.sender);
        _;
    }

    /// @param strategy_ The strategy
    /// @param desk_ The desk of the treaties
    constructor(address strategy_, address desk_) {
        if (strategy_ == address(0) || desk_ == address(0)) revert CapitalTerms__InvalidParams();
        strategy = StrategyVault(strategy_);
        desk = ITreatyDesk(desk_);
        protocolRoles = StrategyVault(strategy_).protocolRoles();
        registry = StrategyVault(strategy_).registry();
        asset = IERC20(StrategyVault(strategy_).asset());
        emit TermsSet(durations, weights, maxWait);
    }

    // --- Governance ---

    /// @notice Set the terms. Only OWNER_ROLE. Locks already running keep their date; the
    ///         weights apply from now on.
    /// @param durations_ Length of each term: the first zero, then growing
    /// @param weights_ Weight of each term: never lower than the one before
    /// @param maxWait_ Longest wait for a cover
    function setTerms(uint64[5] calldata durations_, uint256[5] calldata weights_, uint64 maxWait_)
        external
        onlyProtocolRole(OWNER_ROLE)
        nonReentrant
    {
        if (
            durations_[0] != 0 || durations_[1] < GRID || weights_[0] == 0
                || weights_[4] > weights_[0] * MAX_WEIGHT_RATIO || maxWait_ < 2 * GRID || maxWait_ > WAIT_CEILING
        ) revert CapitalTerms__InvalidParams();
        for (uint256 i = 1; i < TERMS; ++i) {
            if (weights_[i] < weights_[i - 1] || durations_[i] <= durations_[i - 1]) {
                revert CapitalTerms__InvalidParams();
            }
        }
        // At most a year and a half: the dates of a treaty come first anyway.
        if (durations_[4] > 540 days) revert CapitalTerms__InvalidParams();
        // What was earned up to now is divided on the weights it was earned under.
        _sync();
        durations = durations_;
        weights = weights_;
        maxWait = maxWait_;
        emit TermsSet(durations_, weights_, maxWait_);
    }

    // --- Investors ---

    // The external calls of the functions below go to the strategy, the desk and USDC, fixed at
    // construction; every entry point is nonReentrant and the writes that follow need their results.
    // slither-disable-start reentrancy-no-eth,reentrancy-benign

    /// @notice Invest USDC on a term.
    /// @param assets USDC (6 decimals)
    /// @param term 0 for no term, 1 to 3 for 3, 6 and 9 months, 4 for 12 months
    /// @return positionId The position
    function deposit(uint256 assets, uint8 term) external nonReentrant returns (uint256 positionId) {
        if (assets == 0 || term >= TERMS) revert CapitalTerms__InvalidParams();
        registry.requireCanReceive(msg.sender);
        uint256 limit = registry.investorLimit(msg.sender);
        uint256 wouldHold = deposited[msg.sender] + assets;
        if (limit != 0 && wouldHold > limit) revert CapitalTerms__InvestorLimit(wouldHold, limit);
        deposited[msg.sender] = wouldHold;
        _sync();

        asset.safeTransferFrom(msg.sender, address(this), assets);
        asset.forceApprove(address(strategy), assets);
        bookedShares += strategy.deposit(assets, address(this));
        // What the strategy says it is worth: never more than the USDC put in.
        uint256 worth = strategy.convertToAssets(bookedShares);
        uint256 credited = worth > totalValue ? worth - totalValue : 0;
        totalValue += credited;

        positionId = ++positionCount;
        Position storage p = _positions[positionId];
        p.owner = msg.sender;
        _positionsOf[msg.sender].push(positionId);
        uint64 unlock;
        (p.bucket, p.units, unlock) = _enter(term, credited);
        if (p.units == 0) revert CapitalTerms__InvalidParams();
        if (_open.length > MAX_BUCKETS) revert CapitalTerms__TooManyBuckets();
        emit Deposited(positionId, msg.sender, term, assets, unlock);
        if (term != COVER_TERM) _requireCovered(unlock);
    }

    /// @notice Take USDC out of a position whose term is over.
    /// @param positionId The position
    /// @param assets USDC to take; the maximum value takes all of it
    /// @return paid USDC received
    function withdraw(uint256 positionId, uint256 assets) external nonReentrant returns (uint256 paid) {
        Position storage p = _ownedBy(positionId, msg.sender);
        if (registry.isBlocked(msg.sender)) revert CapitalTerms__Unauthorized(msg.sender);
        _sync();
        _settle(p);
        if (p.bucket != 0) revert CapitalTerms__Locked(positionId, _buckets[p.bucket].unlock);

        Pool storage pool = _pools[0];
        uint256 worth = pool.shares == 0 ? 0 : Math.mulDiv(p.units, pool.value, pool.shares);
        paid = Math.min(assets, worth);
        uint256 cash = strategy.maxWithdraw(address(this));
        if (paid == 0 || paid > cash) revert CapitalTerms__CashTooLow(paid, cash);

        uint256 units = paid == worth ? p.units : Math.mulDiv(paid, pool.shares, pool.value, Math.Rounding.Ceil);
        p.units -= units;
        pool.debt -= Math.mulDiv(pool.debt, units, pool.shares);
        pool.shares -= units;
        deposited[msg.sender] = deposited[msg.sender] > paid ? deposited[msg.sender] - paid : 0;
        emit Withdrawn(positionId, msg.sender, paid);

        bookedShares -= strategy.withdraw(paid, address(this), address(this));
        // The pool gives up what left the strategy, rounding included.
        uint256 left = strategy.convertToAssets(bookedShares);
        uint256 gone = totalValue > left ? totalValue - left : 0;
        gone = Math.min(Math.max(gone, paid), pool.value);
        pool.value -= gone;
        totalValue -= gone;
        asset.safeTransfer(msg.sender, paid);
    }

    /// @notice Give a term to a position that has none, or whose term is over.
    /// @param positionId The position
    /// @param term 1 to 4
    function relock(uint256 positionId, uint8 term) external nonReentrant {
        if (term == 0 || term >= TERMS) revert CapitalTerms__InvalidParams();
        Position storage p = _ownedBy(positionId, msg.sender);
        registry.requireCanReceive(msg.sender);
        _sync();
        _settle(p);
        if (p.bucket != 0) revert CapitalTerms__Locked(positionId, _buckets[p.bucket].unlock);
        uint256 worth = _leave(0, p.units);
        uint64 unlock;
        (p.bucket, p.units, unlock) = _enter(term, worth);
        if (p.units == 0) revert CapitalTerms__InvalidParams();
        if (_open.length > MAX_BUCKETS) revert CapitalTerms__TooManyBuckets();
        emit Relocked(positionId, term, unlock);
    }

    // slither-disable-end reentrancy-no-eth,reentrancy-benign

    /// @notice Choose what happens when the term ends: another one of the same length, or none.
    /// @param positionId The position
    /// @param renew True to go on
    function setRenewal(uint256 positionId, bool renew) external nonReentrant {
        Position storage p = _ownedBy(positionId, msg.sender);
        _sync();
        _settle(p);
        if (p.bucket == 0 || p.renew == renew) revert CapitalTerms__InvalidParams();
        p.renew = renew;
        Bucket storage b = _buckets[p.bucket];
        b.renewUnits = renew ? b.renewUnits + p.units : b.renewUnits - p.units;
        emit RenewalSet(positionId, renew);
    }

    // --- Strategy ---

    /// @inheritdoc ICapitalTerms
    /// @dev Locks the deposits that wait, the oldest first, until they are as much as the money
    ///      put on the treaty: the others go on waiting, and keep their way out. Those whose wait
    ///      ends before the raise does are left out: their owners were told they could leave.
    function onCommit(address vault, uint256 assets) external nonReentrant {
        if (msg.sender != address(strategy)) revert CapitalTerms__Unauthorized(msg.sender);
        _sync();
        uint256 id = desk.raisingOf(vault);
        (uint64 deadline, uint64 inception, uint64 expiry) = desk.datesOf(id);
        uint64 unlock = uint64(Math.max(expiry, uint256(inception) + durations[COVER_TERM]));
        uint256 locked = 0;
        while (locked < assets) {
            uint256 oldest = _oldestWaiting(deadline);
            if (oldest == 0) break;
            Bucket storage b = _buckets[oldest];
            _forget(oldest);
            b.treatyId = id.toUint64();
            b.unlock = unlock;
            locked += _worth(WAITING, b.shares);
            emit LockStarted(oldest, id, unlock);
        }
        _requireCovered(0);
    }

    /// @notice Divide what was earned or lost, start the terms whose cover started and end the
    ///         locks that are over. Anyone may call it, and the keeper does when a line is
    ///         written and when a lock ends: what was earned before the call is divided on the
    ///         weights of before.
    function sync() external nonReentrant {
        _sync();
    }

    /// @notice Bring a position up to date and say what it is worth now. Made to be read with
    ///         a call that is not sent; sending it changes nothing for the owner.
    /// @param positionId The position
    /// @return worth USDC
    /// @return unlock When it may leave; zero when it already may
    /// @return waiting True while a 12-month deposit waits for its cover
    function refresh(uint256 positionId) external nonReentrant returns (uint256 worth, uint64 unlock, bool waiting) {
        Position storage p = _positions[positionId];
        _sync();
        _settle(p);
        uint256 shares = p.units;
        uint8 poolId = 0;
        if (p.bucket != 0) {
            Bucket storage b = _buckets[p.bucket];
            shares = Math.mulDiv(b.shares, p.units, b.units);
            poolId = b.pool;
            unlock = b.unlock;
            waiting = b.pool == WAITING;
        }
        worth = _worth(poolId, shares);
    }

    // --- Views ---

    /// @notice One position, as last updated.
    /// @param positionId The position
    /// @return What was recorded
    function getPosition(uint256 positionId) external view returns (Position memory) {
        return _positions[positionId];
    }

    /// @notice The positions of an investor.
    /// @param owner The investor
    /// @return Their ids, in order of entry
    function positionsOf(address owner) external view returns (uint256[] memory) {
        return _positionsOf[owner];
    }

    /// @notice One bucket.
    /// @param bucketId The bucket
    /// @return What was recorded
    function getBucket(uint256 bucketId) external view returns (Bucket memory) {
        return _buckets[bucketId];
    }

    /// @notice The buckets still locked or waiting.
    /// @return Their ids, in no particular order
    function openBuckets() external view returns (uint256[] memory) {
        return _open;
    }

    /// @notice The pools, as last updated: no term, 3, 6, 9 and 12 months, waiting.
    /// @return The six pools
    function pools() external view returns (Pool[6] memory) {
        return _pools;
    }

    /// @notice What may leave before `date`, and what the strategy will have by then.
    /// @param date A date
    /// @return mayLeave USDC whose term is over before it
    /// @return available Cash, plus the treaties that end before it
    function coverageAt(uint64 date) public view returns (uint256 mayLeave, uint256 available) {
        uint256 nav = strategy.totalAssets();
        // nbST held elsewhere, such as the fees of the syndicate, has no term.
        mayLeave = _pools[0].value + (nav > totalValue ? nav - totalValue : 0);
        uint256 n = _open.length;
        for (uint256 i = 0; i < n; ++i) {
            Bucket storage b = _buckets[_open[i]];
            if (b.unlock < date) mayLeave += _worth(b.pool, b.shares);
        }
        available = strategy.idleAssets();
        address[] memory vaults = strategy.heldVaults();
        for (uint256 i = 0; i < vaults.length; ++i) {
            if (desk.coverEnd(vaults[i], address(strategy)) < date) available += strategy.positionValue(vaults[i]);
        }
    }

    // --- Internal: the rule on the dates ---

    /// @dev For every treaty that ends after `from`, what may leave before its end is within
    ///      the cash and the treaties that end sooner. Money that unlocks at `from` can only
    ///      break the rule for the treaties that end later.
    function _requireCovered(uint64 from) internal view {
        address[] memory vaults = strategy.heldVaults();
        for (uint256 i = 0; i < vaults.length; ++i) {
            uint64 expiry = desk.coverEnd(vaults[i], address(strategy));
            if (expiry <= from || expiry <= block.timestamp) continue;
            (uint256 mayLeave, uint256 available) = coverageAt(expiry);
            if (mayLeave > available + DUST) revert CapitalTerms__TreatyUncovered(expiry, mayLeave, available);
        }
    }

    // --- Internal: dividing gains and losses ---

    /// @dev Brings the pools to what the nbST is worth, then ends the locks that are over.
    function _sync() internal {
        uint256 worth = strategy.convertToAssets(bookedShares);
        uint256 before = totalValue;
        if (worth != before) {
            if (worth > before) _gain(worth - before);
            else _loss(before - worth);
            totalValue = worth;
            emit ValueDivided(before, worth);
        }
        // With no claim undecided or unpaid, a loss is final.
        if (!strategy.depositsWait()) {
            for (uint256 i = 0; i < POOLS; ++i) {
                if (_pools[i].debt != 0) _pools[i].debt = 0;
            }
        }
        _endLocks();
    }

    /// @dev First what a loss took, to the pools it took it from; the rest by weight.
    function _gain(uint256 gain) internal {
        uint256 debt = 0;
        for (uint256 i = 0; i < POOLS; ++i) {
            debt += _pools[i].debt;
        }
        uint256 back = Math.min(gain, debt);
        if (back != 0) {
            // slither-disable-next-line uninitialized-local
            uint256[6] memory owed; // memory starts at zero
            for (uint256 i = 0; i < POOLS; ++i) {
                owed[i] = _pools[i].debt;
            }
            uint256[6] memory parts = _divide(back, owed, debt);
            for (uint256 i = 0; i < POOLS; ++i) {
                _pools[i].debt -= Math.min(parts[i], owed[i]);
                _pools[i].value += parts[i];
            }
            gain -= back;
        }
        if (gain == 0) return;
        // slither-disable-next-line uninitialized-local
        uint256[6] memory base; // memory starts at zero
        uint256 sum = 0;
        for (uint256 i = 0; i < POOLS; ++i) {
            base[i] = _pools[i].value * weights[i == WAITING ? 0 : i];
            sum += base[i];
        }
        if (sum == 0) {
            // Everything had been lost: what comes back goes by shares.
            for (uint256 i = 0; i < POOLS; ++i) {
                base[i] = _pools[i].shares;
                sum += base[i];
            }
        }
        if (sum == 0) {
            // Nobody is in: what is left of the rounding goes to who comes first.
            _pools[0].value += gain;
            return;
        }
        uint256[6] memory shared = _divide(gain, base, sum);
        for (uint256 i = 0; i < POOLS; ++i) {
            _pools[i].value += shared[i];
        }
    }

    /// @dev By value, whatever the term.
    function _loss(uint256 loss) internal {
        // slither-disable-next-line uninitialized-local
        uint256[6] memory base; // memory starts at zero
        for (uint256 i = 0; i < POOLS; ++i) {
            base[i] = _pools[i].value;
        }
        uint256[6] memory parts = _divide(loss, base, totalValue);
        for (uint256 i = 0; i < POOLS; ++i) {
            // Rounding never takes from a pool more than it has.
            uint256 part = Math.min(parts[i], base[i]);
            _pools[i].value -= part;
            _pools[i].debt += part;
        }
    }

    /// @dev Splits `amount` by `base`, rounding down, one unit at a time for what is left:
    ///      the parts add up to it exactly.
    function _divide(uint256 amount, uint256[6] memory base, uint256 sum)
        internal
        pure
        returns (uint256[6] memory parts)
    {
        uint256 given = 0;
        for (uint256 i = 0; i < POOLS; ++i) {
            if (base[i] == 0) continue;
            parts[i] = Math.mulDiv(amount, base[i], sum);
            given += parts[i];
        }
        // At most one unit per pool is left, and it goes to pools that had a remainder.
        for (uint256 i = 0; i < POOLS && given < amount; ++i) {
            if (base[i] != 0 && mulmod(amount, base[i], sum) != 0) {
                parts[i] += 1;
                given += 1;
            }
        }
    }

    // --- Internal: locks ---

    /// @dev Ends the locks that are over and starts or undoes those tied to a raise.
    function _endLocks() internal {
        bool refunding = strategy.status() == StrategyVault.Status.Refunding;
        uint256 i = 0;
        // Buckets opened on the way are appended and looked at too: their date is ahead.
        while (i < _open.length) {
            uint256 id = _open[i];
            Bucket storage b = _buckets[id];
            if (b.pool == WAITING && b.treatyId != 0) {
                ITreatyDesk.Status status = desk.statusOf(b.treatyId);
                if (status == ITreatyDesk.Status.Failed) {
                    emit LockUndone(id, b.treatyId);
                    b.treatyId = 0;
                    b.unlock = b.waitUntil;
                } else if (status != ITreatyDesk.Status.Raising) {
                    b.shares = _move(WAITING, COVER_TERM, b.shares);
                    b.pool = COVER_TERM;
                }
            }
            if (refunding || b.unlock <= block.timestamp) {
                _unlock(id, b, refunding);
                _open[i] = _open[_open.length - 1];
                _open.pop();
            } else {
                ++i;
            }
        }
    }

    /// @dev The bucket that has waited longest among those that can wait until `deadline`.
    function _oldestWaiting(uint64 deadline) internal view returns (uint256 oldest) {
        uint64 first = type(uint64).max;
        uint256 n = _open.length;
        for (uint256 i = 0; i < n; ++i) {
            Bucket storage b = _buckets[_open[i]];
            if (b.pool != WAITING || b.treatyId != 0 || b.waitUntil < deadline || b.waitUntil >= first) continue;
            first = b.waitUntil;
            oldest = _open[i];
        }
    }

    /// @dev Moves the money of a bucket to the pool without a term, or to its next term.
    function _unlock(uint256 id, Bucket storage b, bool refunding) internal {
        b.over = true;
        _forget(id);
        uint256 renewUnits = refunding ? 0 : b.renewUnits;
        b.renewUnits = renewUnits;
        uint256 renewShares = b.units == 0 ? 0 : Math.mulDiv(b.shares, renewUnits, b.units);
        emit BucketUnlocked(id, _worth(b.pool, b.shares));
        if (b.shares > renewShares) b.freeShares = _move(b.pool, 0, b.shares - renewShares);
        if (renewShares != 0) (b.next, b.nextUnits,) = _enter(b.term, _leave(b.pool, renewShares));
    }

    /// @dev Brings a position out of the buckets that are over.
    function _settle(Position storage p) internal {
        while (p.bucket != 0) {
            Bucket storage b = _buckets[p.bucket];
            if (!b.over) return;
            if (p.renew && b.renewUnits != 0) {
                p.units = Math.mulDiv(p.units, b.nextUnits, b.renewUnits);
                p.bucket = b.next;
            } else {
                p.units = Math.mulDiv(p.units, b.freeShares, b.units - b.renewUnits);
                p.bucket = 0;
            }
            p.renew = false;
        }
    }

    /// @dev Puts `value` on a term. Returns the bucket (zero for no term) and the units in it.
    function _enter(uint8 term, uint256 value) internal returns (uint256 id, uint256 units, uint64 unlock) {
        if (term == 0) return (0, _join(0, value), uint64(block.timestamp));
        uint8 poolId = term;
        if (term == COVER_TERM) {
            poolId = WAITING;
            // Rounded down: nobody waits longer than it was told.
            // slither-disable-next-line divide-before-multiply
            unlock = (uint64(block.timestamp) + maxWait) / GRID * GRID;
        } else {
            // Rounded up: nobody leaves before its term.
            // slither-disable-next-line divide-before-multiply
            unlock = (uint64(block.timestamp) + durations[term] + GRID - 1) / GRID * GRID;
        }
        bytes32 key = keccak256(abi.encode(poolId, unlock));
        id = _bucketAt[key];
        if (id == 0) {
            id = ++_bucketCount;
            _bucketAt[key] = id;
            _open.push(id);
            _buckets[id].unlock = unlock;
            _buckets[id].waitUntil = term == COVER_TERM ? unlock : 0;
            _buckets[id].term = term;
            _buckets[id].pool = poolId;
        }
        Bucket storage b = _buckets[id];
        uint256 shares = _join(poolId, value);
        units = b.shares == 0 ? shares : Math.mulDiv(shares, b.units, b.shares);
        b.shares += shares;
        b.units += units;
    }

    /// @dev A bucket that is over, or tied to a treaty, takes no more deposits.
    function _forget(uint256 id) internal {
        Bucket storage b = _buckets[id];
        bytes32 key = keccak256(abi.encode(b.pool, b.waitUntil != 0 ? b.waitUntil : b.unlock));
        if (_bucketAt[key] == id) delete _bucketAt[key];
    }

    // --- Internal: pools ---

    function _worth(uint8 poolId, uint256 shares) internal view returns (uint256) {
        Pool storage pool = _pools[poolId];
        return pool.shares == 0 ? 0 : Math.mulDiv(pool.value, shares, pool.shares);
    }

    /// @dev Adds `value` to a pool for new shares, rounded down. Never reverts: a lock has to
    ///      end even when its money was lost. The shares of a pool that lost everything count
    ///      as one unit of USDC, so they take nothing from who comes after.
    function _join(uint8 poolId, uint256 value) internal returns (uint256 shares) {
        Pool storage pool = _pools[poolId];
        shares = pool.value == 0 || pool.shares == 0
            ? value * Math.max(pool.shares, SHARE_SCALE)
            : Math.mulDiv(value, pool.shares, pool.value);
        pool.shares += shares;
        pool.value += value;
    }

    /// @dev Takes shares out of a pool with their value; the last ones take what is left.
    function _leave(uint8 poolId, uint256 shares) internal returns (uint256 value) {
        if (shares == 0) return 0;
        Pool storage pool = _pools[poolId];
        value = shares == pool.shares ? pool.value : _worth(poolId, shares);
        pool.debt -= Math.mulDiv(pool.debt, shares, pool.shares);
        pool.shares -= shares;
        pool.value -= value;
    }

    /// @dev From one pool to another, with the part of a loss that may still come back.
    function _move(uint8 from, uint8 to, uint256 shares) internal returns (uint256 moved) {
        if (shares == 0) return 0;
        uint256 debt = Math.mulDiv(_pools[from].debt, shares, _pools[from].shares);
        uint256 value = _leave(from, shares);
        _pools[to].debt += debt;
        moved = _join(to, value);
    }

    function _ownedBy(uint256 positionId, address owner) internal view returns (Position storage p) {
        p = _positions[positionId];
        if (p.owner != owner || owner == address(0)) revert CapitalTerms__Unauthorized(owner);
    }
}

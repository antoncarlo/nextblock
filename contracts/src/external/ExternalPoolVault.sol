// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IComplianceRegistry} from "../ComplianceRegistry.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../ProtocolRoles.sol";

/// @notice The share-time ledger hook every restricted share of the protocol calls.
interface IExternalVaultLedger {
    /// @notice Records a movement of the caller's shares.
    function onShareUpdate(address from, address to, uint256 value) external;
}

/// @notice Where the protocol's fee on premiums is set, for every vault alike.
interface IProtocolFee {
    /// @notice The protocol fee, in basis points.
    function protocolFeeBps() external view returns (uint256);
}

/// @title ExternalPoolVault
/// @author Anton Carlo Santoro
/// @notice A NextBlock vault whose capital goes to ONE pool run by another
///         protocol. Investors and strategies hold its restricted shares as they
///         hold those of any vault: same screening, same redemption queue, same
///         pause. The pool must be an ERC-4626 vault in USDC on this chain; a
///         protocol that does not speak ERC-4626 needs its own wrapper first.
/// @dev ONE PRICE: the vault is worth its booked cash plus its booked pool shares
///      at the pool's live rate. The last accepted rate is a yardstick, not a
///      second price: when the live rate leaves the range allowed around it, the
///      vault is held, so no share is bought or redeemed until governance has
///      looked. It is used as a value only while the vault is held (pool paused
///      by the Sentinel, or not answering), when nothing can trade on it.
///
///      Neither the cash nor the pool shares are read from balances: what is sent
///      to this address from outside moves no price and is not recoverable.
///
///      FEES: NextBlock earns here what it earns on a vault of its own, at the same
///      percentages. The protocol fee, which our vaults bear on each premium, is
///      taken on what the pool earns, because its premiums are not seen from here:
///      only on a rate higher than any charged before, so a recovered loss is not
///      charged twice. The management fee is set when the vault is created, under
///      the same ceiling. Both go to the treasury. There is no underwriting fee:
///      the partner underwrites, and is paid inside its own pool.
///
///      NOT GUARANTEED: that the pool's own rate is true. The vault bounds how
///      fast it may move; whether it is right is for the assessment and the caps.
contract ExternalPoolVault is ERC4626, ReentrancyGuard, ProtocolRoleConstants {
    using SafeERC20 for IERC20;

    // --- Types ---

    /// @notice What governance allows on this pool.
    struct Limits {
        uint256 cap; // USDC the vault may be worth before deposits close
        uint16 bufferBps; // share of NAV kept as cash when investing
        uint16 maxYearlyGrowthBps; // fastest credible growth of the pool's rate, per year
        uint16 maxDropBps; // largest fall of the rate accepted without a review
        uint16 toleranceBps; // rounding, entry and exit cost accepted on the rate
    }

    // --- Constants ---

    /// @notice Basis-points denominator.
    uint256 public constant BPS = 10_000;
    /// @notice Seconds in a year.
    uint256 public constant YEAR = 365 days;
    /// @notice Least time between two accepted rates, so the tolerance cannot be
    ///         used many times in a day to walk the rate away.
    uint256 public constant CHECKPOINT_INTERVAL = 1 days;
    /// @notice Ceiling of the tolerance (2%).
    uint256 public constant MAX_TOLERANCE_BPS = 200;
    /// @notice Ceiling of the management fee, as in InsuranceVault (10% a year).
    uint256 public constant MAX_MANAGEMENT_FEE_BPS = 1_000;

    // --- Immutables ---

    /// @notice Central protocol access manager.
    ProtocolRoles public immutable protocolRoles;
    /// @notice Registry screening the holders; also carries the pause and the exit queue.
    IComplianceRegistry public immutable registry;
    /// @notice Protocol ShareTimeLedger.
    address public immutable shareLedger;
    /// @notice The pool of the other protocol.
    IERC4626 public immutable pool;
    /// @notice Pool shares the rate is quoted for.
    uint256 public immutable rateUnit;
    /// @notice The PremiumDistributor, where the protocol fee is set for everyone.
    IProtocolFee public immutable premiumDistributor;
    /// @notice Yearly management fee on what the holders own, in basis points.
    uint256 public immutable managementFeeBps;

    // --- State ---

    Limits internal _limits;

    /// @notice Last accepted rate: USDC per rateUnit pool shares.
    uint256 public lastRate;
    /// @notice When lastRate was accepted.
    uint64 public lastRateAt;
    /// @notice Cash booked by deposits, withdrawals and orders.
    uint256 public idleAssets;
    /// @notice Pool shares booked by orders.
    uint256 public poolShares;
    /// @notice Fees owed to the protocol and not sent yet. Not the holders'.
    uint256 public accumulatedFees;
    /// @notice Last time the fees were booked.
    uint64 public lastFeeTimestamp;
    /// @notice Highest pool rate the protocol fee was already taken on.
    uint256 public feeRate;
    /// @notice The pool takes no new capital through this vault; exits go on.
    bool public closed;
    /// @notice The position in the pool was declared lost and is valued at zero.
    bool public writtenOff;

    // --- Events ---

    /// @notice USDC moved into the pool.
    event Invested(uint256 assets, uint256 sharesReceived);
    /// @notice Pool shares were redeemed for USDC.
    event Divested(uint256 shares, uint256 assetsReceived);
    /// @notice A rate within the allowed range was accepted.
    event RateCheckpoint(uint256 rate);
    /// @notice Governance accepted a rate outside the allowed range.
    event RateAccepted(uint256 previousRate, uint256 rate);
    /// @notice Governance declared the position in the pool lost.
    event PositionWrittenOff(uint256 shares, uint256 lastValue);
    /// @notice Governance changed the limits.
    event LimitsSet(Limits limits);
    /// @notice The vault stopped or resumed taking capital.
    event ClosedSet(bool closed, address indexed by);

    /// @notice Fees were sent to the treasury.
    event FeesCollected(address indexed recipient, uint256 amount);
    /// @notice The treasury could not receive: the fees stay owed.
    event FeeForwardFailed(address indexed treasury, uint256 amount);

    // --- Errors ---

    /// @notice Malformed parameters.
    error ExternalPoolVault__InvalidParams();
    /// @notice Caller lacks the role.
    error ExternalPoolVault__Unauthorized(address caller);
    /// @notice The vault is held: paused, or the pool's rate needs a review.
    error ExternalPoolVault__Held();
    /// @notice The vault takes no new capital.
    error ExternalPoolVault__Closed();
    /// @notice The order would take more cash than may leave.
    error ExternalPoolVault__Buffer(uint256 asked, uint256 available);
    /// @notice The pool gave less than its own rate, beyond the tolerance.
    error ExternalPoolVault__PoolShortfall(uint256 received, uint256 expected);
    /// @notice The live rate is not the one governance looked at.
    error ExternalPoolVault__RateMoved(uint256 live, uint256 expected);
    /// @notice The pool did not give a rate.
    error ExternalPoolVault__NoRate();

    // --- Constructor ---

    /// @notice Init parameters, grouped to keep the stack shallow.
    struct InitParams {
        IERC4626 pool;
        string name;
        string symbol;
        address protocolRoles;
        address registry;
        address shareLedger;
        address premiumDistributor;
        uint256 managementFeeBps;
        Limits limits;
    }

    /// @param p Init parameters
    constructor(InitParams memory p) ERC20(p.name, p.symbol) ERC4626(IERC20(p.pool.asset())) {
        if (
            p.protocolRoles == address(0) || p.registry == address(0) || p.shareLedger == address(0)
                || p.premiumDistributor == address(0) || p.managementFeeBps > MAX_MANAGEMENT_FEE_BPS
        ) {
            revert ExternalPoolVault__InvalidParams();
        }
        protocolRoles = ProtocolRoles(p.protocolRoles);
        registry = IComplianceRegistry(p.registry);
        shareLedger = p.shareLedger;
        pool = p.pool;
        premiumDistributor = IProtocolFee(p.premiumDistributor);
        managementFeeBps = p.managementFeeBps;
        lastFeeTimestamp = uint64(block.timestamp);
        // Six more digits than one share: a 6-decimal rate keeps 12.
        rateUnit = 10 ** (uint256(IERC20Metadata(address(p.pool)).decimals()) + 6);
        _setLimits(p.limits);
        uint256 rate = p.pool.convertToAssets(rateUnit);
        if (rate == 0) revert ExternalPoolVault__NoRate();
        lastRate = rate;
        feeRate = rate;
        lastRateAt = uint64(block.timestamp);
    }

    // --- Orders ---

    // Every entry point is nonReentrant, and the books are written from what was
    // received, so after the call by construction.
    // slither-disable-start reentrancy-no-eth

    /// @notice Move `assets` USDC into the pool. Only ALLOCATOR_ROLE. Leaves the
    ///         buffer and whatever the redemption queue is waiting for.
    /// @param assets USDC to invest
    /// @return received Pool shares received
    function invest(uint256 assets) external nonReentrant returns (uint256 received) {
        _requireRole(ALLOCATOR_ROLE);
        if (assets == 0) revert ExternalPoolVault__InvalidParams();
        if (closed || writtenOff) revert ExternalPoolVault__Closed();
        uint256 rate = _tradableRate();

        _accrueFees();
        uint256 nav = idleAssets + _valueAt(rate);
        uint256 kept =
            Math.max(Math.mulDiv(nav, _limits.bufferBps, BPS, Math.Rounding.Ceil), _queuedAssets() + accumulatedFees);
        uint256 available = idleAssets > kept ? idleAssets - kept : 0;
        if (assets > available) revert ExternalPoolVault__Buffer(assets, available);

        IERC20 cash = IERC20(asset());
        uint256 cashBefore = cash.balanceOf(address(this));
        uint256 sharesBefore = pool.balanceOf(address(this));
        cash.forceApprove(address(pool), assets);
        // What counts is what arrived, not what the pool says it gave.
        // slither-disable-next-line unused-return
        pool.deposit(assets, address(this));
        cash.forceApprove(address(pool), 0);
        received = pool.balanceOf(address(this)) - sharesBefore;
        // Booked after the call: were the cash to leave the books first, the price
        // would read low to anyone the pool calls meanwhile. A pool that took less
        // than it was given leaves the rest as cash.
        uint256 spent = cashBefore - cash.balanceOf(address(this));
        idleAssets -= spent;
        poolShares += received;

        uint256 value = Math.mulDiv(received, rate, rateUnit);
        _requireWithinTolerance(value, spent);
        emit Invested(spent, received);
    }

    /// @notice Redeem `shares` of the pool. ALLOCATOR_ROLE or SENTINEL_ROLE, also
    ///         while the vault is held: bringing cash home is never a risk taken.
    /// @param shares Pool shares to redeem
    /// @param minAssets Least USDC accepted
    /// @return received USDC received
    function divest(uint256 shares, uint256 minAssets) external nonReentrant returns (uint256 received) {
        if (!protocolRoles.hasRole(ALLOCATOR_ROLE, msg.sender)) _requireRole(SENTINEL_ROLE);
        received = _divest(shares);
        if (received < minAssets) revert ExternalPoolVault__PoolShortfall(received, minAssets);
    }

    /// @notice Bring back from the pool what the redemption queue needs, as far as
    ///         the pool can pay now. Anyone may call it, so an exit does not wait
    ///         for an operator.
    /// @return received USDC received
    function fundQueue() external nonReentrant returns (uint256 received) {
        if (writtenOff) return 0;
        uint256 rate = _tradableRate();
        uint256 needed = _queuedAssets();
        if (needed <= idleAssets) return 0;
        uint256 shares = Math.mulDiv(needed - idleAssets, rateUnit, rate, Math.Rounding.Ceil);
        shares = Math.min(shares, Math.min(poolShares, pool.maxRedeem(address(this))));
        if (shares == 0) return 0;
        received = _divest(shares);
        _requireWithinTolerance(received, Math.mulDiv(shares, rate, rateUnit));
    }

    // slither-disable-end reentrancy-no-eth

    // --- The rate ---

    /// @notice Accept the live rate as the new yardstick, once a day at most and
    ///         only within the allowed range, and send the fees due. Anyone may
    ///         call it.
    /// @return rate The rate in force
    function checkpoint() external nonReentrant returns (uint256 rate) {
        if (writtenOff) revert ExternalPoolVault__Closed();
        rate = _tradableRate();
        _accrueFees();
        _forwardFees();
    }

    /// @notice Accept a live rate outside the allowed range after a review: a loss
    ///         of the pool, or a gain that was explained. Only OWNER_ROLE.
    /// @param expectedRate The rate that was looked at; the live one must be within
    ///        the tolerance of it
    function acceptRate(uint256 expectedRate) external nonReentrant {
        _requireRole(OWNER_ROLE);
        if (writtenOff) revert ExternalPoolVault__Closed();
        (bool ok, uint256 live) = _readRate();
        if (!ok) revert ExternalPoolVault__NoRate();
        uint256 slack = Math.mulDiv(expectedRate, _limits.toleranceBps, BPS);
        if (live > expectedRate + slack || live + slack < expectedRate) {
            revert ExternalPoolVault__RateMoved(live, expectedRate);
        }
        emit RateAccepted(lastRate, live);
        lastRate = live;
        lastRateAt = uint64(block.timestamp);
        _accrueFees();
    }

    /// @notice Declare the position lost: it is worth zero from now on, the pool is
    ///         no longer asked for a rate, no capital comes in and the cash left can
    ///         be redeemed. Final. Only OWNER_ROLE. What the pool still pays through
    ///         `divest` goes to those who hold shares then.
    function writeOff() external nonReentrant {
        _requireRole(OWNER_ROLE);
        if (writtenOff) revert ExternalPoolVault__Closed();
        _accrueFees();
        emit PositionWrittenOff(poolShares, _valueAt(lastRate));
        writtenOff = true;
        closed = true;
        emit ClosedSet(true, msg.sender);
    }

    // --- Governance ---

    /// @notice Change the limits. Only OWNER_ROLE.
    /// @param limits_ New limits
    function setLimits(Limits calldata limits_) external {
        _requireRole(OWNER_ROLE);
        _setLimits(limits_);
    }

    /// @notice Stop taking capital. SENTINEL_ROLE or OWNER_ROLE. Exits go on.
    function close() external {
        if (!protocolRoles.hasRole(SENTINEL_ROLE, msg.sender)) _requireRole(OWNER_ROLE);
        closed = true;
        emit ClosedSet(true, msg.sender);
    }

    /// @notice Take capital again. Only OWNER_ROLE, never after a write-off.
    function reopen() external {
        _requireRole(OWNER_ROLE);
        if (writtenOff) revert ExternalPoolVault__Closed();
        closed = false;
        emit ClosedSet(false, msg.sender);
    }

    // --- Holds ---

    /// @notice True while no share may be bought or redeemed: paused by the
    ///         Sentinel, the pool gives no rate, or the rate left its range.
    function exitsHeld() public view returns (bool) {
        if (registry.vaultPaused(address(this))) return true;
        if (writtenOff) return false;
        (bool ok, uint256 live) = _readRate();
        return !ok || !_inRange(live);
    }

    /// @notice The RedemptionQueue and the strategies ask the claim manager of a
    ///         vault whether its exits are held; this vault answers for itself.
    /// @param vault The vault asked about
    function exitsHeld(address vault) external view returns (bool) {
        return vault == address(this) && exitsHeld();
    }

    /// @notice This vault is its own claim manager, through exitsHeld(address).
    function claimManager() external view returns (address) {
        return address(this);
    }

    /// @notice The registry, under the name the RedemptionQueue and the ledger read.
    function complianceRegistry() external view returns (address) {
        return address(registry);
    }

    // --- Views ---

    /// @notice The limits in force.
    function limits() external view returns (Limits memory) {
        return _limits;
    }

    /// @notice Fees owed to the protocol now, booked or not.
    function owedFees() public view returns (uint256) {
        (uint256 fees,) = _newFees();
        return accumulatedFees + fees;
    }

    /// @notice The range the live rate may be in now without a review.
    /// @return low Lowest rate
    /// @return high Highest rate
    function rateRange() public view returns (uint256 low, uint256 high) {
        uint256 last = lastRate;
        low = Math.mulDiv(last, BPS - _limits.maxDropBps, BPS);
        uint256 growth =
            Math.mulDiv(last, uint256(_limits.maxYearlyGrowthBps) * (block.timestamp - lastRateAt), BPS * YEAR);
        high = last + growth + Math.mulDiv(last, _limits.toleranceBps, BPS);
    }

    /// @notice Value of the position in the pool.
    function poolValue() public view returns (uint256) {
        if (writtenOff) return 0;
        // A paused vault does not call the pool: the Sentinel can cut off a pool
        // that misbehaves. Nothing trades on the last rate meanwhile.
        if (registry.vaultPaused(address(this))) return _valueAt(lastRate);
        (bool ok, uint256 live) = _readRate();
        return _valueAt(ok ? live : lastRate);
    }

    // --- ERC-4626 ---

    /// @notice Booked cash plus the position in the pool, less the fees owed.
    function totalAssets() public view override returns (uint256) {
        uint256 gross = idleAssets + poolValue();
        uint256 fees = owedFees();
        return gross > fees ? gross - fees : 0;
    }

    /// @notice Deposits: open vault, bound exit queue, not held, screened receiver,
    ///         within the cap and the investor's own limit.
    function maxDeposit(address receiver) public view override returns (uint256) {
        if (closed || registry.exitQueue(address(this)) == address(0) || !registry.canReceive(receiver)) return 0;
        if (exitsHeld()) return 0;
        uint256 assets = totalAssets();
        if (assets == 0 && totalSupply() != 0) return 0;
        uint256 cap = _limits.cap;
        uint256 room = assets >= cap ? 0 : cap - assets;
        uint256 limit = registry.investorLimit(receiver);
        if (limit != 0) {
            uint256 held = _convertToAssets(balanceOf(receiver), Math.Rounding.Floor);
            room = Math.min(room, held >= limit ? 0 : limit - held);
        }
        return room;
    }

    /// @notice Share mirror of maxDeposit.
    function maxMint(address receiver) public view override returns (uint256) {
        return _convertToShares(maxDeposit(receiver), Math.Rounding.Floor);
    }

    /// @notice Exits are capped at the cash; the queue is served first.
    function maxWithdraw(address owner_) public view override returns (uint256) {
        if (registry.isBlocked(owner_) || exitsHeld()) return 0;
        uint256 available = idleAssets;
        address queue = registry.exitQueue(address(this));
        if (owner_ != queue) {
            uint256 kept = _queuedAssets();
            available = available > kept ? available - kept : 0;
        }
        return Math.min(_convertToAssets(balanceOf(owner_), Math.Rounding.Floor), available);
    }

    /// @notice Share mirror of maxWithdraw.
    function maxRedeem(address owner_) public view override returns (uint256) {
        uint256 assets = maxWithdraw(owner_);
        uint256 balance = balanceOf(owner_);
        // All of it when the cash covers all of it, so no dust stays behind.
        if (assets == 0) return writtenOff && totalAssets() == 0 ? balance : 0;
        if (assets == _convertToAssets(balance, Math.Rounding.Floor)) return balance;
        return _convertToShares(assets, Math.Rounding.Floor);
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

    // --- Internal ---

    /// @dev 18-decimal shares over 6-decimal USDC, and virtual shares against inflation.
    function _decimalsOffset() internal pure override returns (uint8) {
        return 12;
    }

    /// @dev Compliance on every share movement, then the share-time ledger.
    function _update(address from, address to, uint256 value) internal override {
        registry.requireCanTransfer(from, to, value);
        super._update(from, to, value);
        IExternalVaultLedger(shareLedger).onShareUpdate(from, to, value);
    }

    /// @dev Money enters only from a screened payer.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        if (caller != receiver) registry.requireCanReceive(caller);
        _accrueFees();
        // Booked first: if the transfer fails, all of it is undone.
        idleAssets += assets;
        super._deposit(caller, receiver, assets, shares);
        _forwardFees();
    }

    /// @dev Proceeds go to the holder or to a screened address.
    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
    {
        if (receiver != owner_) registry.requireCanReceive(receiver);
        _accrueFees();
        idleAssets -= assets;
        super._withdraw(caller, receiver, owner_, assets, shares);
        // Last, out of what is left: a fee never takes the cash of an exit.
        _forwardFees();
    }

    /// @dev Fees grown since the last booking. The management fee is charged on
    ///      what the holders own, so a fee not sent yet bears none. The protocol
    ///      fee is charged on the rate only while the rate is one that may be
    ///      traded on: a jump nobody has looked at earns nobody a fee.
    /// @return fees New fees
    /// @return charged Rate up to which the protocol fee is then taken
    function _newFees() internal view returns (uint256 fees, uint256 charged) {
        charged = feeRate;
        uint256 rate = lastRate;
        bool tradable = false;
        if (!writtenOff && !registry.vaultPaused(address(this))) {
            (bool ok, uint256 live) = _readRate();
            if (ok) rate = live;
            tradable = ok && _inRange(live);
        }
        uint256 owned = idleAssets + (writtenOff ? 0 : _valueAt(rate));
        owned = owned > accumulatedFees ? owned - accumulatedFees : 0;
        fees = Math.mulDiv(owned, managementFeeBps * (block.timestamp - lastFeeTimestamp), BPS * YEAR);
        if (tradable && rate > charged) {
            uint256 gain = Math.mulDiv(poolShares, rate - charged, rateUnit);
            fees += Math.mulDiv(gain, premiumDistributor.protocolFeeBps(), BPS, Math.Rounding.Ceil);
            charged = rate;
        }
    }

    /// @dev Books the fees. Moves no price: they were already out of totalAssets.
    ///      Called before anything that changes the cash or the pool shares.
    function _accrueFees() internal {
        (uint256 fees, uint256 charged) = _newFees();
        if (fees != 0) accumulatedFees += fees;
        if (charged != feeRate) feeRate = charged;
        lastFeeTimestamp = uint64(block.timestamp);
    }

    /// @dev Sends the fees owed to the treasury, out of the cash the redemption
    ///      queue does not need. What cannot be sent stays owed. A treasury that
    ///      cannot receive must not stop a holder from leaving, so the transfer
    ///      reports a failure instead of reverting.
    function _forwardFees() internal {
        address treasury = protocolRoles.treasury();
        uint256 owed = accumulatedFees;
        if (owed == 0 || treasury == address(0) || registry.vaultPaused(address(this))) return;
        uint256 queued = _queuedAssets();
        uint256 amount = Math.min(owed, idleAssets > queued ? idleAssets - queued : 0);
        if (amount == 0) return;
        accumulatedFees = owed - amount;
        idleAssets -= amount;
        // slither-disable-next-line low-level-calls
        (bool ok, bytes memory ret) = asset().call(abi.encodeCall(IERC20.transfer, (treasury, amount)));
        if (ok && (ret.length == 0 || (ret.length == 32 && abi.decode(ret, (bool))))) {
            emit FeesCollected(treasury, amount);
        } else {
            // Known only once the transfer has answered; puts back what was taken off.
            // slither-disable-next-line reentrancy-no-eth
            accumulatedFees += amount;
            idleAssets += amount;
            emit FeeForwardFailed(treasury, amount);
        }
    }

    /// @dev Redeems booked pool shares and books what really moved, so after the
    ///      call: until then the price still counts the shares, and stays whole.
    ///      Every caller is nonReentrant.
    // slither-disable-start reentrancy-no-eth
    function _divest(uint256 shares) internal returns (uint256 received) {
        if (shares == 0 || shares > poolShares) revert ExternalPoolVault__InvalidParams();
        _accrueFees();
        IERC20 cash = IERC20(asset());
        uint256 cashBefore = cash.balanceOf(address(this));
        uint256 sharesBefore = pool.balanceOf(address(this));
        // What counts is what arrived, not what the pool says it paid.
        // slither-disable-next-line unused-return
        pool.redeem(shares, address(this), address(this));
        received = cash.balanceOf(address(this)) - cashBefore;
        uint256 gone = sharesBefore - pool.balanceOf(address(this));
        poolShares = gone < poolShares ? poolShares - gone : 0;
        idleAssets += received;
        emit Divested(gone, received);
    }

    // slither-disable-end reentrancy-no-eth

    /// @dev The live rate, refused when the vault is held. Becomes the yardstick
    ///      when the last one is at least a day old.
    function _tradableRate() internal returns (uint256 rate) {
        bool ok;
        (ok, rate) = _readRate();
        if (!ok || !_inRange(rate) || registry.vaultPaused(address(this))) revert ExternalPoolVault__Held();
        if (block.timestamp >= lastRateAt + CHECKPOINT_INTERVAL) {
            lastRate = rate;
            lastRateAt = uint64(block.timestamp);
            emit RateCheckpoint(rate);
        }
    }

    /// @dev Asks the pool for its rate without letting it revert the caller.
    function _readRate() internal view returns (bool ok, uint256 rate) {
        bytes memory answer;
        // slither-disable-next-line low-level-calls
        (ok, answer) = address(pool).staticcall(abi.encodeCall(IERC4626.convertToAssets, (rateUnit)));
        if (!ok || answer.length != 32) return (false, 0);
        rate = abi.decode(answer, (uint256));
        // Above 128 bits it is no price, and it would overflow the arithmetic.
        ok = rate != 0 && rate <= type(uint128).max;
    }

    function _inRange(uint256 rate) internal view returns (bool) {
        (uint256 low, uint256 high) = rateRange();
        return rate >= low && rate <= high;
    }

    function _valueAt(uint256 rate) internal view returns (uint256) {
        return Math.mulDiv(poolShares, rate, rateUnit);
    }

    /// @dev USDC the shares lodged in the redemption queue are worth.
    function _queuedAssets() internal view returns (uint256) {
        address queue = registry.exitQueue(address(this));
        return queue == address(0) ? 0 : _convertToAssets(balanceOf(queue), Math.Rounding.Ceil);
    }

    /// @dev One unit of slack for the pool's own rounding on dust amounts.
    function _requireWithinTolerance(uint256 received, uint256 expected) internal view {
        uint256 slack = Math.mulDiv(expected, _limits.toleranceBps, BPS) + 1;
        if (received + slack < expected) revert ExternalPoolVault__PoolShortfall(received, expected);
    }

    function _setLimits(Limits memory l) internal {
        if (
            l.cap == 0 || l.bufferBps > BPS || l.maxYearlyGrowthBps == 0 || l.maxYearlyGrowthBps > BPS
                || l.maxDropBps >= BPS || l.toleranceBps > MAX_TOLERANCE_BPS
        ) revert ExternalPoolVault__InvalidParams();
        _limits = l;
        emit LimitsSet(l);
    }

    function _requireRole(bytes32 role) internal view {
        if (!protocolRoles.hasRole(role, msg.sender)) revert ExternalPoolVault__Unauthorized(msg.sender);
    }
}

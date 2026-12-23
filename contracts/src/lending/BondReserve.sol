// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

import {ProtocolRoles, ProtocolRoleConstants} from "../ProtocolRoles.sol";
import {LendingMarket, IBondReserve} from "./LendingMarket.sol";

/// @title BondReserve
/// @author Anton Carlo Santoro
/// @custom:security-contact info@nextblock.finance
/// @notice The book of the government bonds bought with the USDC of one LendingMarket
///         that nobody borrows. The bonds are held outside the chain, in the account of
///         the custodian: the USDC of a purchase goes to the custodian's address, and
///         comes back to the market when the bond matures or is sold. This contract
///         keeps no money: what returns passes through it in the same transaction. It
///         records each purchase and what it is worth.
///
///         A bond is bought below its face value and pays the face value at maturity.
///         The difference is earned in a straight line between the two dates and goes
///         to the lenders of the market, less the fee the market takes on its income. A sale below the recorded value, or a write
///         down, is a loss of the same lenders.
///
///         What stays in USDC. After a purchase the market must keep the higher of a
///         share of its deposits (20%) and the position of its largest lender. Under
///         that level purchases stop; under a lower one (10%) `saleNeeded` says how
///         much has to be sold.
/// @dev Trust: once the USDC has left, the chain cannot see the bond. The Allocator buys
///      within the limits, only the custodian receives and returns the money, the
///      Sentinel can only lower a value, governance names the custodian. A bond past its
///      maturity and not returned stops every new purchase.
contract BondReserve is IBondReserve, ProtocolRoleConstants, ReentrancyGuard {
    using SafeCast for uint256;
    using SafeERC20 for IERC20;

    // --- Types ---

    /// @notice One purchase.
    struct Bond {
        uint128 cost; // USDC paid, or the value after a write down
        uint128 face; // USDC due at maturity, or the value after a write down
        uint64 boughtAt; // when it starts earning
        uint64 maturity; // when the face value is due
        bytes32 reference_; // digest of the custodian's confirmation
    }

    // --- Constants ---

    /// @notice Basis-points denominator.
    uint256 public constant BPS = 10_000;
    /// @notice The longest time to maturity a purchase may have: a three-month bill.
    uint256 public constant MAX_TERM = 92 days;
    /// @notice The most bonds open at a time: valuing them all stays affordable.
    uint256 public constant MAX_BONDS = 32;
    /// @notice Time after maturity for the custodian to return the money.
    uint256 public constant SETTLEMENT_GRACE = 5 days;
    /// @notice Neither liquidity level can be set below this share of the deposits.
    uint256 public constant MIN_CASH_BPS = 1_000;
    /// @notice Hard ceiling of the yearly yield a purchase may record.
    uint256 public constant YIELD_CEILING_BPS = 2_000;

    // --- Immutables ---

    /// @notice The market whose USDC is invested.
    LendingMarket public immutable market;
    /// @notice Central role manager.
    ProtocolRoles public immutable protocolRoles;

    // --- State ---

    /// @notice Address that receives the USDC of a purchase and returns it.
    address public custodian;
    /// @notice The vault that lends for the NextBlock vaults, whose holders count as
    ///         lenders one by one; zero when there is none.
    IERC4626 public pool;
    /// @notice Share of the deposits that stays in USDC after a purchase, in bps.
    uint256 public targetCashBps = 2_000;
    /// @notice Share of the deposits under which bonds have to be sold, in bps.
    uint256 public lowCashBps = MIN_CASH_BPS;
    /// @notice Highest yearly yield a purchase may record, in bps.
    uint256 public maxYieldBps = 1_000;
    /// @notice Id of the next purchase.
    uint256 public nextBondId = 1;

    mapping(uint256 => Bond) private _bonds;
    uint256[] private _open;

    // --- Events ---

    /// @notice Bonds bought: `cost` USDC sent to the custodian.
    event BondBought(uint256 indexed id, uint256 cost, uint256 face, uint64 maturity, bytes32 reference_);
    /// @notice A bond matured or sold: `proceeds` USDC back in the market, against its recorded value.
    event BondSettled(uint256 indexed id, uint256 proceeds, uint256 bookValue);
    /// @notice A bond is worth less than recorded.
    event BondWrittenDown(uint256 indexed id, uint256 oldValue, uint256 newValue);
    /// @notice The custodian changed.
    event CustodianSet(address indexed custodian);
    /// @notice The pooled lender changed.
    event PoolSet(address indexed pool);
    /// @notice The limits changed.
    event LimitsSet(uint256 targetCashBps, uint256 lowCashBps, uint256 maxYieldBps);

    // --- Errors ---

    /// @notice Zero or malformed parameter.
    error BondReserve__InvalidParams();
    /// @notice The caller lacks the role.
    error BondReserve__Unauthorized(address caller);
    /// @notice The market would keep less USDC than it must.
    error BondReserve__CashTooLow(uint256 cashAfter, uint256 required);
    /// @notice The recorded yield is above the limit.
    error BondReserve__YieldTooHigh(uint256 income, uint256 limit);
    /// @notice Too many bonds open.
    error BondReserve__TooManyBonds();
    /// @notice A bond is past its maturity and its money has not come back.
    error BondReserve__BondOverdue(uint256 id);
    /// @notice No open bond has this id.
    error BondReserve__UnknownBond(uint256 id);
    /// @notice The accounts listed must be in strictly ascending order.
    error BondReserve__ListNotSorted();
    /// @notice The custodian or the pool cannot change while bonds are open.
    error BondReserve__BondsOpen();

    modifier onlyProtocolRole(bytes32 role) {
        if (!protocolRoles.hasRole(role, msg.sender)) revert BondReserve__Unauthorized(msg.sender);
        _;
    }

    /// @notice Opens the book of one market.
    /// @param market_ The lending market
    /// @param custodian_ Address that receives the USDC of purchases and returns it
    /// @param pool_ The supply vault of the NextBlock vaults, or zero
    constructor(LendingMarket market_, address custodian_, address pool_) {
        if (address(market_) == address(0) || custodian_ == address(0)) revert BondReserve__InvalidParams();
        market = market_;
        protocolRoles = market_.protocolRoles();
        custodian = custodian_;
        pool = IERC4626(pool_);
        emit CustodianSet(custodian_);
        emit PoolSet(pool_);
        emit LimitsSet(targetCashBps, lowCashBps, maxYieldBps);
    }

    // --- Purchases and returns ---

    // The calls that come before the state changes go to the market, fixed at construction,
    // which calls back only `value()`; both functions are nonReentrant.
    // slither-disable-start reentrancy-no-eth

    /// @notice Buys a bond with USDC of the market nobody has borrowed. Only ALLOCATOR_ROLE.
    /// @dev The largest lender is found from the accounts listed. What the lists leave out
    ///      counts as one lender, so a short list can only make the rule stricter.
    /// @param cost USDC to send to the custodian (6 decimals)
    /// @param face USDC due at maturity
    /// @param maturity When it is due
    /// @param reference_ Digest of the custodian's confirmation of the trade
    /// @param lenders Largest lenders of the market, ascending addresses
    /// @param poolHolders Largest holders of the pool, ascending addresses
    /// @return id The purchase
    function buy(
        uint256 cost,
        uint256 face,
        uint64 maturity,
        bytes32 reference_,
        address[] calldata lenders,
        address[] calldata poolHolders
    ) external onlyProtocolRole(ALLOCATOR_ROLE) nonReentrant returns (uint256 id) {
        _checkPurchase(cost, face, maturity, reference_);
        market.accrue();
        _checkCash(cost, requiredCash(lenders, poolHolders));

        id = nextBondId++;
        _bonds[id] = Bond({
            cost: cost.toUint128(),
            face: face.toUint128(),
            boughtAt: uint64(block.timestamp),
            maturity: maturity,
            reference_: reference_
        });
        _open.push(id);
        emit BondBought(id, cost, face, maturity, reference_);
        market.releaseForBonds(cost, custodian);
    }

    /// @notice Returns to the market the money of a bond matured or sold. Only the
    ///         custodian, which must have approved this contract for `proceeds`.
    /// @param id The purchase
    /// @param proceeds USDC received for the bond, never above its face value
    function settle(uint256 id, uint256 proceeds) external nonReentrant {
        if (msg.sender != custodian) revert BondReserve__Unauthorized(msg.sender);
        if (proceeds > _bondOf(id).face) revert BondReserve__InvalidParams();
        // The income up to now is booked before the bond leaves the list.
        market.accrue();
        uint256 book = bondValue(id);
        _remove(id);
        emit BondSettled(id, proceeds, book);
        if (proceeds != 0) {
            IERC20 usdc = market.loanToken();
            usdc.safeTransferFrom(msg.sender, address(this), proceeds);
            usdc.forceApprove(address(market), proceeds);
        }
        market.settleBonds(proceeds, book);
    }

    // slither-disable-end reentrancy-no-eth

    /// @notice Lowers the value of a bond, which stops earning. Only SENTINEL_ROLE.
    /// @param id The purchase
    /// @param newValue What it is worth, below its recorded value
    function writeDown(uint256 id, uint256 newValue) external onlyProtocolRole(SENTINEL_ROLE) nonReentrant {
        market.accrue();
        uint256 old = bondValue(id);
        if (newValue >= old) revert BondReserve__InvalidParams();
        Bond storage b = _bonds[id];
        b.cost = newValue.toUint128();
        b.face = newValue.toUint128();
        emit BondWrittenDown(id, old, newValue);
        market.accrue();
    }

    // --- Governance ---

    /// @notice Names the custodian. Only OWNER_ROLE, with no bond open.
    /// @param custodian_ The new address
    function setCustodian(address custodian_) external onlyProtocolRole(OWNER_ROLE) {
        if (custodian_ == address(0)) revert BondReserve__InvalidParams();
        if (_open.length != 0) revert BondReserve__BondsOpen();
        custodian = custodian_;
        emit CustodianSet(custodian_);
    }

    /// @notice Names the pooled lender whose holders count one by one. Only OWNER_ROLE.
    /// @param pool_ The supply vault, or zero
    function setPool(address pool_) external onlyProtocolRole(OWNER_ROLE) {
        pool = IERC4626(pool_);
        emit PoolSet(pool_);
    }

    /// @notice Sets the liquidity levels and the yield limit. Only OWNER_ROLE.
    /// @param targetCashBps_ Share of the deposits kept in USDC after a purchase
    /// @param lowCashBps_ Share under which bonds have to be sold
    /// @param maxYieldBps_ Highest yearly yield a purchase may record
    function setLimits(uint256 targetCashBps_, uint256 lowCashBps_, uint256 maxYieldBps_)
        external
        onlyProtocolRole(OWNER_ROLE)
    {
        if (
            lowCashBps_ < MIN_CASH_BPS || targetCashBps_ < lowCashBps_ || targetCashBps_ > BPS
                || maxYieldBps_ > YIELD_CEILING_BPS
        ) revert BondReserve__InvalidParams();
        targetCashBps = targetCashBps_;
        lowCashBps = lowCashBps_;
        maxYieldBps = maxYieldBps_;
        emit LimitsSet(targetCashBps_, lowCashBps_, maxYieldBps_);
    }

    // --- Views ---

    /// @inheritdoc IBondReserve
    function value() external view returns (uint256 total) {
        uint256 n = _open.length;
        for (uint256 i = 0; i < n; ++i) {
            total += bondValue(_open[i]);
        }
    }

    /// @notice What one open bond is worth now: its cost plus the income earned so far.
    /// @param id The purchase
    /// @return USDC (6 decimals)
    function bondValue(uint256 id) public view returns (uint256) {
        Bond storage b = _bondOf(id);
        if (block.timestamp >= b.maturity) return b.face;
        return uint256(b.cost)
            + Math.mulDiv(uint256(b.face) - b.cost, block.timestamp - b.boughtAt, uint256(b.maturity) - b.boughtAt);
    }

    /// @notice USDC the market must keep after a purchase: the higher of the target share
    ///         of its deposits and its largest lender.
    /// @param lenders Largest lenders of the market, ascending addresses
    /// @param poolHolders Largest holders of the pool, ascending addresses
    /// @return USDC (6 decimals)
    function requiredCash(address[] calldata lenders, address[] calldata poolHolders) public view returns (uint256) {
        uint256 deposits = market.totalSupplyAssets();
        uint256 share = Math.mulDiv(deposits, targetCashBps, BPS, Math.Rounding.Ceil);
        return Math.max(share, _largestLender(deposits, lenders, poolHolders));
    }

    /// @notice USDC to raise by selling bonds: zero until the cash falls under the low
    ///         level, then what brings it back to the target share.
    /// @return USDC (6 decimals), at most the value of the bonds
    function saleNeeded() external view returns (uint256) {
        uint256 deposits = market.totalSupplyAssets();
        uint256 cash = market.cash();
        if (cash >= Math.mulDiv(deposits, lowCashBps, BPS, Math.Rounding.Ceil)) return 0;
        return Math.min(Math.mulDiv(deposits, targetCashBps, BPS, Math.Rounding.Ceil) - cash, market.bondAssets());
    }

    /// @notice The first bond whose money is late, or zero.
    /// @return The purchase
    function overdueBond() public view returns (uint256) {
        uint256 n = _open.length;
        for (uint256 i = 0; i < n; ++i) {
            if (block.timestamp > _bonds[_open[i]].maturity + SETTLEMENT_GRACE) return _open[i];
        }
        return 0;
    }

    /// @notice The bonds held now.
    /// @return ids The purchases, in no particular order
    function openBonds() external view returns (uint256[] memory) {
        return _open;
    }

    /// @notice One open purchase.
    /// @param id The purchase
    /// @return What was recorded
    function getBond(uint256 id) external view returns (Bond memory) {
        return _bondOf(id);
    }

    // --- Internal ---

    /// @dev What a purchase may record, whatever the cash in the market.
    function _checkPurchase(uint256 cost, uint256 face, uint64 maturity, bytes32 reference_) internal view {
        if (
            cost == 0 || face < cost || reference_ == bytes32(0) || maturity <= block.timestamp
                || maturity > block.timestamp + MAX_TERM
        ) revert BondReserve__InvalidParams();
        if (_open.length >= MAX_BONDS) revert BondReserve__TooManyBonds();
        uint256 late = overdueBond();
        if (late != 0) revert BondReserve__BondOverdue(late);
        uint256 limit = Math.mulDiv(cost, maxYieldBps * (maturity - block.timestamp), BPS * 365 days);
        if (face - cost > limit) revert BondReserve__YieldTooHigh(face - cost, limit);
    }

    /// @dev The market must keep `required` after spending `cost`.
    function _checkCash(uint256 cost, uint256 required) internal view {
        uint256 cash = market.cash();
        uint256 left = cash > cost ? cash - cost : 0;
        if (cost > cash || left < required) revert BondReserve__CashTooLow(left, required);
    }

    /// @dev Largest single position. The pool is not a lender itself: its holders are.
    ///      Shares not listed are taken as held by one lender, in the market and in the pool.
    function _largestLender(uint256 deposits, address[] calldata lenders, address[] calldata poolHolders)
        internal
        view
        returns (uint256)
    {
        uint256 supply = market.totalSupplyShares();
        if (supply == 0) return 0;
        address poolAddress = address(pool);
        uint256 poolShares = poolAddress == address(0) ? 0 : market.supplyShares(poolAddress);
        uint256 top = _topShares(lenders, supply - poolShares, poolAddress, false);
        if (poolShares != 0) {
            uint256 poolSupply = pool.totalSupply();
            // A pool with a position and no holder: the whole position is one lender.
            uint256 inMarket = poolSupply == 0
                ? poolShares
                : Math.mulDiv(
                    poolShares, _topShares(poolHolders, poolSupply, address(0), true), poolSupply, Math.Rounding.Ceil
                );
            top = Math.max(top, inMarket);
        }
        return Math.mulDiv(deposits, top, supply, Math.Rounding.Ceil);
    }

    /// @dev Largest holding among the accounts listed, or everything they leave out of
    ///      `total` if that is more. The order excludes counting an account twice.
    function _topShares(address[] calldata accounts, uint256 total, address skip, bool inPool)
        internal
        view
        returns (uint256 top)
    {
        address last = address(0);
        for (uint256 i = 0; i < accounts.length; ++i) {
            address who = accounts[i];
            if (who <= last) revert BondReserve__ListNotSorted();
            last = who;
            if (who == skip) continue;
            uint256 held = inPool ? pool.balanceOf(who) : market.supplyShares(who);
            total -= held;
            if (held > top) top = held;
        }
        if (total > top) top = total;
    }

    function _bondOf(uint256 id) internal view returns (Bond storage b) {
        b = _bonds[id];
        if (b.maturity == 0) revert BondReserve__UnknownBond(id);
    }

    function _remove(uint256 id) internal {
        delete _bonds[id];
        uint256 n = _open.length;
        for (uint256 i = 0; i < n; ++i) {
            if (_open[i] == id) {
                _open[i] = _open[n - 1];
                _open.pop();
                return;
            }
        }
    }
}

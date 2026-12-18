// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {ProtocolRoles, ProtocolRoleConstants} from "../ProtocolRoles.sol";
import {IComplianceRegistry} from "../ComplianceRegistry.sol";
import {LendingMarket} from "../lending/LendingMarket.sol";
import {NavShareOracle} from "../lending/NavShareOracle.sol";

/// @title MultiplyVault
/// @author Anton Carlo Santoro
/// @custom:security-contact info@nextblock.finance
/// @notice A leveraged position on one insurance vault, held for its investors. USDC
///         deposited buys shares of the vault, the shares are posted in the vault's
///         lending market, USDC is borrowed against them and buys more shares, up to
///         a target loan-to-value: at 50% the position holds two dollars of the vault
///         for each dollar of the investors. The investors earn the vault's return on
///         the whole position less the interest on the loan, and bear its losses on
///         the whole position too.
///
///         An exit unwinds its share of the position: collateral is taken back within
///         what keeps the loan healthy, redeemed in the vault and used to repay; what
///         is left is the investor's. When the vault cannot pay out now, the exit
///         waits, and maxWithdraw says so.
///
///         Anyone may bring the position back to its target when the loan-to-value
///         goes above the maximum, well before the market's liquidation threshold;
///         only the allocator raises it again, and only governance sets the limits.
///         Shares move only between eligible holders, as the vault's own do. While
///         the NAV feed is missing, stale or paused, nothing enters or leaves.
/// @dev The share value is the cash in hand plus the collateral at the market's
///      oracle (the lower of the attested NAV and the vault's own price) less the
///      debt. Loops are bounded by MAX_STEPS.
contract MultiplyVault is ERC4626, ReentrancyGuard, ProtocolRoleConstants {
    using SafeERC20 for IERC20;

    /// @notice Basis-points denominator.
    uint256 public constant BPS = 10_000;
    /// @notice Most borrow or unwind steps in one call.
    uint256 public constant MAX_STEPS = 12;
    /// @notice Below this, in USDC, a step is not worth its gas.
    uint256 public constant DUST = 1e6;
    /// @notice Share of the healthy room used by one unwind step, for rounding.
    uint256 public constant SAFETY_BPS = 9_900;

    /// @notice The insurance vault the position is held in.
    IERC4626 public immutable insuranceVault;
    /// @notice The lending market where the vault's shares are posted.
    LendingMarket public immutable market;
    /// @notice The market's price of the vault's shares.
    NavShareOracle public immutable oracle;
    /// @notice Central role manager.
    ProtocolRoles public immutable protocolRoles;
    /// @notice Who may hold shares.
    IComplianceRegistry public immutable compliance;

    /// @notice Loan-to-value the position is built to, in bps.
    uint256 public targetLtvBps;
    /// @notice Above this loan-to-value anyone may bring the position back to target.
    uint256 public maxLtvBps;

    /// @notice Emitted when the limits change.
    event LtvSet(uint256 targetLtvBps, uint256 maxLtvBps);
    /// @notice Emitted when the position grows: shares bought and posted, USDC borrowed.
    /// @param borrowed USDC borrowed in this call
    /// @param borrowShares Market borrow shares taken in this call
    /// @param debt Debt after the call
    /// @param collateralShares Collateral posted after the call
    event Levered(uint256 borrowed, uint256 borrowShares, uint256 debt, uint256 collateralShares);
    /// @notice Emitted when the position shrinks: collateral redeemed, debt repaid.
    /// @param repaid USDC repaid
    /// @param repaidShares Market borrow shares repaid
    /// @param redeemed USDC received from the vault for the collateral taken back
    /// @param collateralShares Collateral shares taken back
    /// @param debt Debt after the call
    event Unwound(uint256 repaid, uint256 repaidShares, uint256 redeemed, uint256 collateralShares, uint256 debt);

    /// @notice Parameters out of range.
    error MultiplyVault__InvalidParams();
    /// @notice Caller lacks the role.
    error MultiplyVault__Unauthorized(address caller);
    /// @notice Address not eligible to hold restricted shares.
    error MultiplyVault__NotEligible(address account);
    /// @notice The vault is paused by the Sentinel.
    error MultiplyVault__Paused();
    /// @notice The NAV feed cannot price the collateral now.
    error MultiplyVault__NoPrice();
    /// @notice The position cannot be unwound that far now.
    error MultiplyVault__ExitNotAvailable(uint256 debtLeft, uint256 collateralLeft);
    /// @notice The position is within its limit: nothing to bring back.
    error MultiplyVault__WithinLimit(uint256 ltvBps, uint256 maxLtvBps);

    /// @notice A leveraged position on the collateral vault of `market_`.
    /// @param market_ The lending market; its collateral is the insurance vault
    /// @param name_ Share name
    /// @param symbol_ Share symbol
    /// @param targetLtvBps_ Loan-to-value to build to
    /// @param maxLtvBps_ Loan-to-value above which anyone may unwind to target
    constructor(
        LendingMarket market_,
        string memory name_,
        string memory symbol_,
        uint256 targetLtvBps_,
        uint256 maxLtvBps_
    ) ERC4626(IERC20(address(market_.loanToken()))) ERC20(name_, symbol_) {
        market = market_;
        insuranceVault = IERC4626(address(market_.collateralToken()));
        oracle = market_.oracle();
        protocolRoles = market_.protocolRoles();
        compliance = market_.compliance();
        if (insuranceVault.asset() != asset()) revert MultiplyVault__InvalidParams();
        _setLtv(targetLtvBps_, maxLtvBps_);
    }

    // --- Governance ---

    /// @notice Sets the target and the maximum loan-to-value. Only OWNER_ROLE.
    /// @param targetLtvBps_ Loan-to-value to build to
    /// @param maxLtvBps_ Loan-to-value above which anyone may unwind; below the market's lltv
    function setLtv(uint256 targetLtvBps_, uint256 maxLtvBps_) external {
        if (!protocolRoles.hasRole(OWNER_ROLE, msg.sender)) revert MultiplyVault__Unauthorized(msg.sender);
        _setLtv(targetLtvBps_, maxLtvBps_);
    }

    function _setLtv(uint256 target, uint256 max) internal {
        if (target == 0 || target >= max || max >= market.lltvBps()) revert MultiplyVault__InvalidParams();
        targetLtvBps = target;
        maxLtvBps = max;
        emit LtvSet(target, max);
    }

    // --- Value ---

    /// @notice Cash in hand plus the collateral at the market's price, less the debt.
    ///         When the feed cannot price it, the vault's own price is shown; nothing
    ///         enters or leaves at that figure.
    /// @inheritdoc ERC4626
    function totalAssets() public view override returns (uint256) {
        // Shares held unposted are rounding dust: not counted, since they may not be
        // redeemable, and posted again at the next build.
        uint256 shares = market.collateralOf(address(this));
        (bool ok, uint256 value) = oracle.tryPriceCollateralUSDC(shares);
        if (!ok) value = insuranceVault.convertToAssets(shares);
        uint256 gross = IERC20(asset()).balanceOf(address(this)) + value;
        uint256 debt = market.borrowAssetsOf(address(this));
        return gross > debt ? gross - debt : 0;
    }

    /// @notice The loan-to-value of the position now, in bps; zero without debt.
    /// @return Loan-to-value (bps)
    function ltvBps() public view returns (uint256) {
        uint256 debt = market.borrowAssetsOf(address(this));
        if (debt == 0) return 0;
        (bool ok, uint256 value) = oracle.tryPriceCollateralUSDC(market.collateralOf(address(this)));
        if (!ok || value == 0) return type(uint256).max;
        return Math.mulDiv(debt, BPS, value, Math.Rounding.Ceil);
    }

    /// @notice Dollars of the vault held per dollar of the investors, in bps (20000 = 2x).
    /// @return Leverage (bps)
    function leverageBps() external view returns (uint256) {
        uint256 equity = totalAssets();
        if (equity == 0) return 0;
        (bool ok, uint256 value) = oracle.tryPriceCollateralUSDC(market.collateralOf(address(this)));
        if (!ok) return 0;
        return Math.mulDiv(value + IERC20(asset()).balanceOf(address(this)), BPS, equity);
    }

    // --- Limits ---

    /// @inheritdoc ERC4626
    function maxDeposit(address receiver) public view override returns (uint256) {
        if (_paused() || !compliance.canReceive(receiver) || !_priced()) return 0;
        return insuranceVault.maxDeposit(address(this));
    }

    /// @inheritdoc ERC4626
    function maxMint(address receiver) public view override returns (uint256) {
        uint256 assets = maxDeposit(receiver);
        return assets == type(uint256).max ? type(uint256).max : _convertToShares(assets, Math.Rounding.Floor);
    }

    /// @notice What `owner_` can take out now: their share of the equity, scaled down
    ///         when the vault cannot pay out the collateral that share would release.
    /// @inheritdoc ERC4626
    function maxWithdraw(address owner_) public view override returns (uint256) {
        if (_paused() || compliance.isBlocked(owner_) || !_priced()) return 0;
        uint256 balance = balanceOf(owner_);
        uint256 supply = totalSupply();
        if (balance == 0 || supply == 0) return 0;
        uint256 equity = _convertToAssets(balance, Math.Rounding.Floor);
        uint256 release = insuranceVault.convertToAssets(market.collateralOf(address(this)) * balance / supply);
        // What the vault would pay for all the shares posted in the market now.
        uint256 payable_ = insuranceVault.maxWithdraw(address(market));
        if (release <= payable_) return equity;
        return Math.mulDiv(equity, payable_, release);
    }

    /// @inheritdoc ERC4626
    function maxRedeem(address owner_) public view override returns (uint256) {
        if (_paused() || compliance.isBlocked(owner_) || !_priced()) return 0;
        uint256 balance = balanceOf(owner_);
        uint256 supply = totalSupply();
        if (balance == 0 || supply == 0) return 0;
        uint256 release = insuranceVault.convertToAssets(market.collateralOf(address(this)) * balance / supply);
        uint256 payable_ = insuranceVault.maxWithdraw(address(market));
        if (release <= payable_) return balance;
        return Math.mulDiv(balance, payable_, release);
    }

    // --- Exits quoted on the safe side ---

    /// @notice Rounding margin of an exit quote, in USDC units (6 decimals): the
    ///         leaver's share of the debt is rounded up, and each unwind step can leave
    ///         less than a unit of a share the vault does not redeem yet. The quote
    ///         leaves this much to those who stay.
    uint256 public constant EXIT_ROUNDING = MAX_STEPS + 2;

    /// @inheritdoc ERC4626
    function previewRedeem(uint256 shares) public view override returns (uint256) {
        uint256 assets = super.previewRedeem(shares);
        return assets > EXIT_ROUNDING ? assets - EXIT_ROUNDING : 0;
    }

    /// @inheritdoc ERC4626
    function previewWithdraw(uint256 assets) public view override returns (uint256) {
        return super.previewWithdraw(assets + EXIT_ROUNDING);
    }

    // --- Entry points: interest first ---

    /// @inheritdoc ERC4626
    function deposit(uint256 assets, address receiver) public override returns (uint256) {
        market.accrue();
        return super.deposit(assets, receiver);
    }

    /// @inheritdoc ERC4626
    function mint(uint256 shares, address receiver) public override returns (uint256) {
        market.accrue();
        return super.mint(shares, receiver);
    }

    /// @inheritdoc ERC4626
    function withdraw(uint256 assets, address receiver, address owner_) public override returns (uint256) {
        market.accrue();
        return super.withdraw(assets, receiver, owner_);
    }

    /// @inheritdoc ERC4626
    function redeem(uint256 shares, address receiver, address owner_) public override returns (uint256) {
        market.accrue();
        return super.redeem(shares, receiver, owner_);
    }

    // --- Moves ---

    /// @dev Takes the USDC, mints the shares, then builds the position to target.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override nonReentrant {
        if (!compliance.canReceive(caller)) revert MultiplyVault__NotEligible(caller);
        super._deposit(caller, receiver, assets, shares);
        _lever();
    }

    /// @dev Unwinds the leaver's share of the position, then pays.
    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
        nonReentrant
    {
        if (receiver != owner_ && !compliance.canReceive(receiver)) {
            revert MultiplyVault__NotEligible(receiver);
        }
        uint256 supply = totalSupply();
        uint256 debtShare = Math.mulDiv(market.borrowAssetsOf(address(this)), shares, supply, Math.Rounding.Ceil);
        uint256 collShare = Math.mulDiv(market.collateralOf(address(this)), shares, supply);
        _unwind(debtShare, collShare);
        super._withdraw(caller, receiver, owner_, assets, shares);
    }

    /// @notice Brings the position back to its target when its loan-to-value is above
    ///         the maximum. Anyone may call it: it only reduces risk.
    function deleverage() external nonReentrant {
        uint256 ltv = ltvBps();
        if (ltv <= maxLtvBps) revert MultiplyVault__WithinLimit(ltv, maxLtvBps);
        _toTarget();
    }

    /// @notice Builds the position back up to target, putting cash in hand to work.
    ///         ALLOCATOR_ROLE only: it raises risk.
    function relever() external nonReentrant {
        if (!protocolRoles.hasRole(ALLOCATOR_ROLE, msg.sender)) revert MultiplyVault__Unauthorized(msg.sender);
        if (_paused()) revert MultiplyVault__Paused();
        _lever();
    }

    // --- Internals ---

    /// @dev Buys and posts shares with the cash in hand, borrows toward the target, and
    ///      again, until the target or the market's liquidity is reached.
    function _lever() internal {
        if (_paused()) revert MultiplyVault__Paused();
        // Nobody holds the position: what is left is rounding, kept for the next
        // investor, and nothing is borrowed against it.
        if (totalSupply() == 0) return;
        IERC20 usdc = IERC20(asset());
        uint256 borrowed = 0;
        uint256 borrowShares = 0;
        uint256 steps = 0;
        while (steps < MAX_STEPS) {
            steps++;
            uint256 cash = usdc.balanceOf(address(this));
            if (cash >= DUST) {
                uint256 room = insuranceVault.maxDeposit(address(this));
                uint256 put = cash < room ? cash : room;
                if (put >= DUST) {
                    usdc.forceApprove(address(insuranceVault), put);
                    uint256 bought = insuranceVault.deposit(put, address(this));
                    IERC20(address(insuranceVault)).forceApprove(address(market), bought);
                    market.depositCollateral(bought);
                }
            }
            uint256 dust = insuranceVault.balanceOf(address(this));
            if (dust > 0) {
                IERC20(address(insuranceVault)).forceApprove(address(market), dust);
                market.depositCollateral(dust);
            }
            uint256 borrow = _borrowRoom();
            if (borrow < DUST) break;
            borrowShares += market.borrow(borrow, address(this));
            borrowed += borrow;
        }
        emit Levered(borrowed, borrowShares, market.borrowAssetsOf(address(this)), market.collateralOf(address(this)));
    }

    /// @dev What may be borrowed now: toward the target debt for the equity, within the
    ///      target loan-to-value of the collateral posted, and the market's cash.
    function _borrowRoom() internal view returns (uint256) {
        uint256 value = _price(market.collateralOf(address(this)));
        uint256 debt = market.borrowAssetsOf(address(this));
        uint256 equity = value + IERC20(asset()).balanceOf(address(this)) - _min(debt, value);
        uint256 targetDebt = Math.mulDiv(equity, targetLtvBps, BPS - targetLtvBps);
        uint256 nowMax = Math.mulDiv(value, targetLtvBps, BPS);
        uint256 cap = targetDebt < nowMax ? targetDebt : nowMax;
        if (cap <= debt) return 0;
        uint256 room = cap - debt;
        uint256 supplied = market.totalSupplyAssets();
        uint256 borrowed = market.totalBorrowAssets();
        uint256 liquid = supplied > borrowed ? supplied - borrowed : 0;
        return room < liquid ? room : liquid;
    }

    /// @dev Repays `debtToRepay` and releases `collToRelease` shares, in steps that
    ///      keep the loan healthy: cash in hand repays first, then collateral is taken
    ///      back within the room the loan leaves, redeemed and used to repay.
    // The counterparties (the market, the vault, USDC) are immutable protocol contracts,
    // and every entry point to this function is nonReentrant; the cash read at each step
    // is read again at the next.
    // slither-disable-start reentrancy-balance
    function _unwind(uint256 debtToRepay, uint256 collToRelease) internal {
        IERC20 usdc = IERC20(asset());
        uint256 repaid = debtToRepay;
        uint256 released = collToRelease;
        uint256 repaidShares = 0;
        uint256 redeemed = 0;
        uint256 steps = 0;
        while ((debtToRepay > 0 || collToRelease > 0) && steps < MAX_STEPS) {
            steps++;
            uint256 cash = usdc.balanceOf(address(this));
            if (debtToRepay > 0 && cash > 0) {
                uint256 pay = cash < debtToRepay ? cash : debtToRepay;
                usdc.forceApprove(address(market), pay);
                repaidShares += market.repay(pay);
                debtToRepay -= pay;
                continue;
            }
            uint256 take = _withdrawable();
            if (take > collToRelease) take = collToRelease;
            if (take == 0) break;
            market.withdrawCollateral(take, address(this));
            collToRelease -= take;
            // Rounding in the vault can leave a few units of a share below what it
            // redeems: they stay held, uncounted, and are posted again at the next build.
            uint256 held = insuranceVault.balanceOf(address(this));
            uint256 most = insuranceVault.maxRedeem(address(this));
            uint256 sell = held < most ? held : most;
            if (sell == 0) break;
            redeemed += insuranceVault.redeem(sell, address(this), address(this));
        }
        if (debtToRepay > 0 || collToRelease > 0) revert MultiplyVault__ExitNotAvailable(debtToRepay, collToRelease);
        emit Unwound(repaid, repaidShares, redeemed, released, market.borrowAssetsOf(address(this)));
    }

    // slither-disable-end reentrancy-balance

    /// @dev Unwinds to the target loan-to-value without paying anyone.
    function _toTarget() internal {
        uint256 value = _price(market.collateralOf(address(this)));
        uint256 debt = market.borrowAssetsOf(address(this));
        uint256 targetDebt = Math.mulDiv(value - _min(debt, value), targetLtvBps, BPS - targetLtvBps);
        if (debt <= targetDebt) return;
        uint256 excess = debt - targetDebt;
        // Collateral worth the excess comes out and repays it.
        uint256 shares = Math.mulDiv(market.collateralOf(address(this)), excess, value, Math.Rounding.Ceil);
        if (shares > market.collateralOf(address(this))) shares = market.collateralOf(address(this));
        _unwind(excess, shares);
    }

    /// @dev Collateral shares that can come out while the loan stays within the
    ///      market's lltv, with a margin for rounding.
    function _withdrawable() internal view returns (uint256) {
        uint256 shares = market.collateralOf(address(this));
        uint256 debt = market.borrowAssetsOf(address(this));
        if (debt == 0) return shares;
        uint256 value = _price(shares);
        uint256 needed = Math.mulDiv(debt, BPS, market.lltvBps(), Math.Rounding.Ceil);
        if (value <= needed) return 0;
        return Math.mulDiv(shares, (value - needed) * SAFETY_BPS / BPS, value);
    }

    /// @dev The market's price of `shares`; reverts when the feed cannot price.
    function _price(uint256 shares) internal view returns (uint256) {
        if (shares == 0) return 0;
        (bool ok, uint256 value) = oracle.tryPriceCollateralUSDC(shares);
        if (!ok) revert MultiplyVault__NoPrice();
        return value;
    }

    function _priced() internal view returns (bool) {
        (bool ok, uint256 value) = oracle.tryPriceCollateralUSDC(1e18);
        return ok && value > 0;
    }

    function _paused() internal view returns (bool) {
        return compliance.vaultPaused(address(this));
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    /// @dev Shares move only to eligible holders, and never from a blocked one.
    function _update(address from, address to, uint256 value) internal override {
        if (to != address(0) && !compliance.canReceive(to)) revert MultiplyVault__NotEligible(to);
        if (from != address(0) && compliance.isBlocked(from)) revert MultiplyVault__NotEligible(from);
        super._update(from, to, value);
    }

    /// @dev Virtual shares against the inflation of the first deposit.
    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }
}

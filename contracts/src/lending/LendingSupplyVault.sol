// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {LendingMarket} from "./LendingMarket.sol";

/// @notice What the supply vault asks of the factory that makes NextBlock vaults.
interface IVaultRegistry {
    /// @notice True for a vault the factory created.
    function isVault(address vault) external view returns (bool);
}

/// @notice Where a NextBlock vault lends its free cash.
interface IIdleLender {
    /// @notice The venue of its free cash, or zero.
    function idleVenue() external view returns (address venue);
}

/// @title LendingSupplyVault
/// @author Anton Carlo Santoro
/// @custom:security-contact info@nextblock.finance
/// @notice The lender side of one LendingMarket as an ERC-4626 vault on USDC, so that
///         NextBlock vaults can lend their free cash there and earn the interest the
///         borrowers pay. Only vaults made by the NextBlock factory deposit, each for
///         itself, and never the vault whose shares are the market's collateral: its
///         own cash would be lent against its own shares. Nor a vault the collateral
///         vault already lends to, directly or through others: each would then be worth
///         what the other is worth. The shares do not move between holders.
/// @dev The supply vault must be eligible as a lender in the ComplianceRegistry,
///      like any lender of the market. The position is valued from the market's
///      supply book; interest is accrued in the market before every deposit and
///      withdrawal, so a deposit never buys interest already earned. A loss of the
///      market (bad debt) is borne by the holders pro rata, as by any lender.
contract LendingSupplyVault is ERC4626 {
    using SafeERC20 for IERC20;

    /// @dev Matches the market's virtual supply shares and assets.
    uint256 internal constant MARKET_VIRTUAL_SHARES = 1e6;
    uint256 internal constant MARKET_VIRTUAL_ASSETS = 1;

    /// @notice The most vaults followed from one loan to the next. A longer chain is refused.
    uint256 public constant MAX_CHAIN = 8;

    /// @notice The market lent to.
    LendingMarket public immutable market;
    /// @notice The factory whose vaults may deposit.
    IVaultRegistry public immutable factory;

    /// @notice Emitted when deposited USDC is lent to the market.
    event Lent(uint256 assets, uint256 marketShares);
    /// @notice Emitted when USDC is brought back from the market to pay a withdrawal.
    event Recalled(uint256 assets, uint256 marketShares);

    /// @notice Shares of this vault never move between holders.
    error LendingSupplyVault__NotTransferable();
    /// @notice A deposit or withdrawal for someone other than the caller.
    error LendingSupplyVault__OnlyForSelf(address caller, address account);
    /// @notice Zero address given at construction.
    error LendingSupplyVault__InvalidParams();

    /// @notice Lends to `market_`, for the vaults of `factory_`.
    /// @param market_ The lending market
    /// @param factory_ The VaultFactory whose vaults may deposit
    constructor(LendingMarket market_, address factory_)
        ERC4626(IERC20(address(market_.loanToken())))
        ERC20("NextBlock Lending Supply", "nbLEND")
    {
        if (factory_ == address(0)) {
            revert LendingSupplyVault__InvalidParams();
        }
        market = market_;
        factory = IVaultRegistry(factory_);
    }

    // --- Value ---

    /// @inheritdoc ERC4626
    function totalAssets() public view override returns (uint256) {
        return IERC20(asset()).balanceOf(address(this)) + _position();
    }

    /// @dev The supply position, as the market would value its shares now.
    function _position() internal view returns (uint256) {
        uint256 shares = market.supplyShares(address(this));
        if (shares == 0) return 0;
        return Math.mulDiv(
            shares,
            market.totalSupplyAssets() + MARKET_VIRTUAL_ASSETS,
            market.totalSupplyShares() + MARKET_VIRTUAL_SHARES
        );
    }

    /// @notice USDC the market can pay out now, plus what this vault holds.
    /// @return USDC (6 decimals)
    function liquidity() public view returns (uint256) {
        return IERC20(asset()).balanceOf(address(this)) + market.cash();
    }

    // --- One way only ---

    /// @notice The vault whose shares guarantee what is lent here.
    /// @return The collateral of the market
    function collateral() public view returns (address) {
        return address(market.collateralToken());
    }

    /// @notice True when what `receiver` would lend here comes back to it: it is the
    ///         collateral vault, or one that vault lends to, directly or through others.
    /// @param receiver A vault
    /// @return Whether it may not lend here
    function lendsBackTo(address receiver) public view returns (bool) {
        address next = collateral();
        for (uint256 i = 0; i < MAX_CHAIN; ++i) {
            if (next == receiver) return true;
            next = _lendsAgainst(next);
            if (next == address(0)) return false;
        }
        return true;
    }

    /// @dev The vault against whose shares `lender` lends now, or zero.
    function _lendsAgainst(address lender) internal view returns (address) {
        // A collateral made elsewhere, such as the shares of a strategy, lends nowhere.
        if (!factory.isVault(lender)) return address(0);
        address venue = IIdleLender(lender).idleVenue();
        if (venue == address(0) || IERC20(venue).balanceOf(lender) == 0) return address(0);
        // slither-disable-next-line calls-loop
        try LendingSupplyVault(venue).collateral() returns (address against) {
            return against;
        } catch {
            return address(0);
        }
    }

    // --- Limits ---

    /// @inheritdoc ERC4626
    function maxDeposit(address receiver) public view override returns (uint256) {
        if (!factory.isVault(receiver) || market.paused() || lendsBackTo(receiver)) return 0;
        uint256 cap = market.supplyCap();
        if (cap == 0) return type(uint256).max;
        uint256 supplied = market.totalSupplyAssets();
        return cap > supplied ? cap - supplied : 0;
    }

    /// @inheritdoc ERC4626
    function maxMint(address receiver) public view override returns (uint256) {
        uint256 assets = maxDeposit(receiver);
        return assets == type(uint256).max ? type(uint256).max : _convertToShares(assets, Math.Rounding.Floor);
    }

    /// @inheritdoc ERC4626
    function maxWithdraw(address owner_) public view override returns (uint256) {
        return Math.min(_convertToAssets(balanceOf(owner_), Math.Rounding.Floor), liquidity());
    }

    /// @inheritdoc ERC4626
    function maxRedeem(address owner_) public view override returns (uint256) {
        return Math.min(balanceOf(owner_), _convertToShares(liquidity(), Math.Rounding.Floor));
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

    /// @dev Takes the USDC, mints the shares, then lends the USDC to the market.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        if (caller != receiver) revert LendingSupplyVault__OnlyForSelf(caller, receiver);
        super._deposit(caller, receiver, assets, shares);
        IERC20(asset()).forceApprove(address(market), assets);
        uint256 marketShares = market.supply(assets);
        emit Lent(assets, marketShares);
    }

    /// @dev Brings back from the market what the cash in hand does not cover, then pays.
    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
    {
        if (caller != owner_) revert LendingSupplyVault__OnlyForSelf(caller, owner_);
        uint256 cash = IERC20(asset()).balanceOf(address(this));
        if (assets > cash) {
            uint256 recalled = assets - cash;
            uint256 marketShares = market.withdraw(recalled, address(this));
            emit Recalled(recalled, marketShares);
        }
        super._withdraw(caller, receiver, owner_, assets, shares);
    }

    /// @dev Mint and burn only.
    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) revert LendingSupplyVault__NotTransferable();
        super._update(from, to, value);
    }

    /// @dev Virtual shares against the inflation of the first deposit.
    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }
}

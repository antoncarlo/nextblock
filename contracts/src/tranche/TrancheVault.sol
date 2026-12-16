// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IComplianceRegistry} from "../ComplianceRegistry.sol";

/// @notice What a class of shares asks the pool it belongs to.
interface ITranchePool {
    /// @notice What the class is worth.
    function assetsOf(address tranche) external view returns (uint256);
    /// @notice USDC the class may still take.
    function roomFor(address tranche) external view returns (uint256);
    /// @notice USDC the class can pay to a holder now.
    function payableTo(address tranche, address owner) external view returns (uint256);
    /// @notice Book USDC just sent to the pool.
    function onDeposit(uint256 assets) external;
    /// @notice Pay an exit.
    function onWithdraw(uint256 assets, address to) external;
}

/// @notice The share-time ledger hook every restricted share of the protocol calls.
interface ITrancheLedger {
    /// @notice Records a movement of the caller's shares.
    function onShareUpdate(address from, address to, uint256 value) external;
}

/// @title TrancheVault
/// @author Anton Carlo Santoro
/// @notice One class of shares, senior or junior, of a TranchePool. It looks like
///         any vault of the protocol: restricted ERC-4626 shares in USDC, a
///         redemption queue, the Sentinel's pause. The money and the rules of the
///         split are in the pool; this contract holds neither.
contract TrancheVault is ERC4626, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice The pool this class belongs to.
    ITranchePool public immutable pool;
    /// @notice Registry screening the holders.
    IComplianceRegistry public immutable registry;
    /// @notice Protocol ShareTimeLedger.
    address public immutable shareLedger;

    /// @param asset_ USDC
    /// @param name_ Name of the shares
    /// @param symbol_ Symbol of the shares
    /// @param registry_ Registry screening the holders
    /// @param shareLedger_ Protocol ShareTimeLedger
    constructor(IERC20 asset_, string memory name_, string memory symbol_, address registry_, address shareLedger_)
        ERC20(name_, symbol_)
        ERC4626(asset_)
    {
        pool = ITranchePool(msg.sender);
        registry = IComplianceRegistry(registry_);
        shareLedger = shareLedger_;
    }

    // --- Views read by the queue, the ledger and the strategies ---

    /// @notice The registry, under the name the RedemptionQueue and the ledger read.
    function complianceRegistry() external view returns (address) {
        return address(registry);
    }

    /// @notice The pool answers whether exits are held.
    function claimManager() external view returns (address) {
        return address(pool);
    }

    // --- ERC-4626 ---

    /// @notice What this class is worth in the pool.
    function totalAssets() public view override returns (uint256) {
        return pool.assetsOf(address(this));
    }

    /// @notice Deposits: screened receiver, bound queue, room in the pool and in the
    ///         investor's own limit. A class whose capital is gone takes none.
    function maxDeposit(address receiver) public view override returns (uint256) {
        if (
            registry.vaultPaused(address(this)) || registry.exitQueue(address(this)) == address(0)
                || !registry.canReceive(receiver)
        ) return 0;
        if (totalSupply() != 0 && totalAssets() == 0) return 0;
        uint256 room = pool.roomFor(address(this));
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

    /// @notice Exits are capped at what the pool can pay this holder now.
    function maxWithdraw(address owner_) public view override returns (uint256) {
        if (registry.vaultPaused(address(this)) || registry.isBlocked(owner_)) return 0;
        uint256 value = _convertToAssets(balanceOf(owner_), Math.Rounding.Floor);
        return value == 0 ? 0 : Math.min(value, pool.payableTo(address(this), owner_));
    }

    /// @notice Share mirror of maxWithdraw.
    function maxRedeem(address owner_) public view override returns (uint256) {
        uint256 assets = maxWithdraw(owner_);
        if (assets == 0) return 0;
        uint256 balance = balanceOf(owner_);
        // All of it when the cash covers all of it, so no dust stays behind.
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
        ITrancheLedger(shareLedger).onShareUpdate(from, to, value);
    }

    /// @dev The USDC goes straight to the pool. Money enters only from a screened payer.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        if (caller != receiver) registry.requireCanReceive(caller);
        IERC20(asset()).safeTransferFrom(caller, address(pool), assets);
        pool.onDeposit(assets);
        _mint(receiver, shares);
        emit Deposit(caller, receiver, assets, shares);
    }

    /// @dev The USDC comes straight from the pool, to the holder or to a screened address.
    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
    {
        if (receiver != owner_) registry.requireCanReceive(receiver);
        if (caller != owner_) _spendAllowance(owner_, caller, shares);
        _burn(owner_, shares);
        pool.onWithdraw(assets, receiver);
        emit Withdraw(caller, receiver, owner_, assets, shares);
    }
}

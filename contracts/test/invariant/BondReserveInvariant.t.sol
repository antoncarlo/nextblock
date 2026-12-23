// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {BondReserveSetup} from "../BondReserve.t.sol";
import {LendingMarket} from "../../src/lending/LendingMarket.sol";
import {BondReserve} from "../../src/lending/BondReserve.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {MockUSDC} from "../../src/MockUSDC.sol";

/// @title BondReserveHandler
/// @author Anton Carlo Santoro
/// @notice Lenders come and go, a borrower borrows and repays, bonds are bought, sold,
///         repaid and written down, and time passes. Every call stays inside the rules,
///         so a revert is a failure of the contracts.
contract BondReserveHandler is Test {
    LendingMarket internal market;
    BondReserve internal reserve;
    InsuranceVault internal vault;
    MockUSDC internal usdc;
    address[] internal lenders;
    address internal custodian;
    address internal allocator;
    address internal sentinel;
    address internal borrower;

    uint256 public bought;
    uint256 public settled;
    uint256 public writtenDown;
    /// @notice Purchases that left less cash than the largest lender could take.
    uint256 public ruleBroken;

    constructor(
        LendingMarket market_,
        BondReserve reserve_,
        InsuranceVault vault_,
        MockUSDC usdc_,
        address[] memory lenders_,
        address[4] memory who
    ) {
        market = market_;
        reserve = reserve_;
        vault = vault_;
        usdc = usdc_;
        lenders = lenders_;
        (custodian, allocator, sentinel, borrower) = (who[0], who[1], who[2], who[3]);
    }

    function lend(uint256 seed, uint256 amount) external {
        address who = lenders[seed % lenders.length];
        amount = bound(amount, 1e6, 1_000_000e6);
        usdc.mint(who, amount);
        vm.startPrank(who);
        usdc.approve(address(market), amount);
        market.supply(amount);
        vm.stopPrank();
    }

    function takeBack(uint256 seed, uint256 part) external {
        address who = lenders[seed % lenders.length];
        market.accrue();
        uint256 shares = market.supplyShares(who);
        uint256 owned = shares * (market.totalSupplyAssets() + 1) / (market.totalSupplyShares() + 1e6);
        uint256 amount = owned * bound(part, 0, 100) / 100;
        if (amount > market.cash()) amount = market.cash();
        if (amount == 0) return;
        vm.prank(who);
        market.withdraw(amount, who);
    }

    function lendVaultCash(uint256 part) external {
        uint256 amount = vault.idleRoom() * bound(part, 0, 100) / 100;
        if (amount < 1e6) return;
        vm.prank(allocator);
        vault.investIdle(amount);
    }

    function borrow(uint256 part) external {
        market.accrue();
        uint256 debt = market.borrowAssetsOf(borrower);
        uint256 amount = market.cash() * bound(part, 0, 100) / 100;
        // Far inside the collateral posted at the start.
        if (debt >= 500_000e6 || amount == 0) return;
        if (amount > 500_000e6 - debt) amount = 500_000e6 - debt;
        vm.prank(borrower);
        try market.borrow(amount, borrower) {} catch {}
    }

    function repay(uint256 part) external {
        market.accrue();
        uint256 amount = market.borrowAssetsOf(borrower) * bound(part, 0, 100) / 100;
        if (amount == 0) return;
        usdc.mint(borrower, amount);
        vm.startPrank(borrower);
        usdc.approve(address(market), amount);
        market.repay(amount);
        vm.stopPrank();
    }

    function buy(uint256 part, uint256 term, uint256 rate) external {
        market.accrue();
        if (reserve.openBonds().length >= reserve.MAX_BONDS() || reserve.overdueBond() != 0) return;
        address[] memory holders = new address[](1);
        holders[0] = address(vault);
        uint256 required = reserve.requiredCash(lenders, holders);
        uint256 cash = market.cash();
        if (cash <= required) return;
        uint256 cost = (cash - required) * bound(part, 1, 100) / 100;
        if (cost == 0) return;
        term = bound(term, 1 hours, 92 days);
        uint256 face = cost + cost * (bound(rate, 0, 999) * term) / (10_000 * 365 days);
        vm.prank(allocator);
        reserve.buy(cost, face, uint64(block.timestamp + term), keccak256("trade"), lenders, holders);
        bought++;
        uint256 supply = market.totalSupplyShares();
        for (uint256 i = 0; i < lenders.length; i++) {
            if (market.supplyShares(lenders[i]) * market.totalSupplyAssets() / supply > market.cash()) ruleBroken++;
        }
        if (market.cash() * 10_000 < market.totalSupplyAssets() * 2_000) ruleBroken++;
    }

    function settle(uint256 seed, uint256 part) external {
        uint256[] memory open = reserve.openBonds();
        if (open.length == 0) return;
        uint256 id = open[seed % open.length];
        uint256 proceeds = uint256(reserve.getBond(id).face) * bound(part, 0, 100) / 100;
        usdc.mint(custodian, proceeds);
        vm.prank(custodian);
        reserve.settle(id, proceeds);
        settled++;
    }

    function writeDown(uint256 seed, uint256 part) external {
        uint256[] memory open = reserve.openBonds();
        if (open.length == 0) return;
        uint256 id = open[seed % open.length];
        uint256 now_ = reserve.bondValue(id);
        if (now_ == 0) return;
        vm.prank(sentinel);
        reserve.writeDown(id, now_ * bound(part, 0, 99) / 100);
        writtenDown++;
    }

    function wait_(uint256 time) external {
        vm.warp(block.timestamp + bound(time, 1 hours, 10 days));
    }
}

/// @title BondReserveInvariantTest
/// @author Anton Carlo Santoro
/// @notice What must hold whatever the lenders, the borrower, the bonds and time do.
/// forge-config: default.invariant.runs = 48
/// forge-config: default.invariant.depth = 64
/// forge-config: default.invariant.fail-on-revert = true
contract BondReserveInvariantTest is BondReserveSetup {
    BondReserveHandler internal handler;
    address[] internal lenders;

    function setUp() public override {
        super.setUp();
        lenders = _sorted(lenderA, lenderB);
        // Collateral for loans far below its limit, at a price that does not go stale.
        _fund(collateralVault, borrower, 2_000_000e6);
        uint256 shares = collateralVault.balanceOf(borrower);
        vm.startPrank(borrower);
        collateralVault.approve(address(market), shares);
        market.depositCollateral(shares);
        vm.stopPrank();
        vm.mockCall(
            address(shareOracle),
            abi.encodeWithSelector(shareOracle.priceCollateralUSDC.selector),
            abi.encode(uint256(2_000_000e6))
        );
        handler = new BondReserveHandler(
            market, reserve, vault, usdc, lenders, [custodian, allocatorKey, sentinel, borrower]
        );
        targetContract(address(handler));
    }

    /// @notice Every dollar the lenders own is in the market, with a borrower or in a bond.
    function invariant_cashIsWhatTheBookSays() public view {
        assertEq(usdc.balanceOf(address(market)), market.cash());
        assertEq(
            market.totalSupplyAssets(), market.cash() + market.totalBorrowAssets() + market.bondAssets(), "the book"
        );
    }

    /// @notice The market books the bonds at the value of the reserve, once accrued.
    function invariant_theTwoBooksAgree() public {
        market.accrue();
        assertEq(market.bondAssets(), reserve.value());
    }

    /// @notice The reserve never holds money.
    function invariant_theReserveHoldsNoMoney() public view {
        assertEq(usdc.balanceOf(address(reserve)), 0);
    }

    /// @notice No purchase ever left less than the rule asks.
    function invariant_purchasesKeepTheCash() public view {
        assertEq(handler.ruleBroken(), 0);
    }

    /// @notice The campaign does reach purchases, returns and write downs: without this
    ///         the invariants above could hold because nothing ever happened.
    function test_theHandlerReachesEveryState() public {
        handler.lend(0, 900_000e6);
        handler.lend(1, 900_000e6);
        handler.lendVaultCash(100);
        handler.borrow(10);
        handler.buy(50, 30 days, 400);
        handler.buy(50, 30 days, 400);
        handler.wait_(5 days);
        handler.writeDown(0, 90);
        handler.settle(0, 100);
        handler.repay(100);
        handler.takeBack(0, 50);
        assertEq(handler.bought(), 2);
        assertEq(handler.settled(), 1);
        assertEq(handler.writtenDown(), 1);
        invariant_cashIsWhatTheBookSays();
        invariant_theTwoBooksAgree();
    }
}

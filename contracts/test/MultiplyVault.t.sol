// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IdleCashSetup} from "./IdleCash.t.sol";
import {MultiplyVault} from "../src/leverage/MultiplyVault.sol";

/// @title MultiplyVaultTest
/// @author Anton Carlo Santoro
/// @notice A leveraged position on one insurance vault, through its lending market:
///         built to target, its gains and losses on the whole position, brought back
///         to target by anyone when it drifts, unwound on exit, closed to anyone not
///         eligible, frozen without a price.
contract MultiplyVaultTest is IdleCashSetup {
    MultiplyVault internal multiply;
    address internal investor = makeAddr("investor");
    address internal lender = makeAddr("lender");

    uint256 internal constant TARGET = 5_000; // 2x
    uint256 internal constant MAX = 6_000;
    uint256 internal constant DEPOSIT = 100_000e6;

    function setUp() public override {
        super.setUp();
        multiply = new MultiplyVault(market, "NextBlock Multiply 2x", "nbMUL2", TARGET, MAX);
        _whitelist(address(multiply));
        _whitelist(investor);
        _whitelist(lender);

        // The vault has capital and a fresh NAV; the market has lenders.
        _fund(collateralVault, lp, CAPITAL);
        _publish();
        usdc.mint(lender, 2_000_000e6);
        vm.startPrank(lender);
        usdc.approve(address(market), 2_000_000e6);
        market.supply(2_000_000e6);
        vm.stopPrank();
    }

    // --- Built to target ---

    function test_aDepositBuildsTheTarget() public {
        _deposit(investor, DEPOSIT);
        assertApproxEqRel(multiply.leverageBps(), 20_000, 0.02e18, "two dollars of the vault per dollar");
        assertApproxEqAbs(multiply.ltvBps(), TARGET, 50, "at the target loan-to-value");
        assertApproxEqRel(multiply.totalAssets(), DEPOSIT, 0.001e18, "the investor's money is all there");
        assertApproxEqRel(multiply.maxWithdraw(investor), DEPOSIT, 0.001e18);
    }

    // --- Gains and losses on the whole position ---

    function test_aGainOfTheVaultCountsTwice() public {
        _deposit(investor, DEPOSIT);
        uint256 before = multiply.totalAssets();
        _vaultGain(500); // +5%
        uint256 gained = multiply.totalAssets() - before;
        assertApproxEqRel(gained, DEPOSIT * 10 / 100, 0.03e18, "+5% on a 2x position is +10%");
    }

    function test_aLossOfTheVaultCountsTwiceAndAnyoneBringsItBack() public {
        _deposit(investor, DEPOSIT);
        uint256 before = multiply.totalAssets();
        _vaultLoss(2_000); // -20%
        uint256 lost = before - multiply.totalAssets();
        assertApproxEqRel(lost, DEPOSIT * 40 / 100, 0.03e18, "-20% on a 2x position is -40%");
        assertGt(multiply.ltvBps(), MAX, "above the maximum");

        vm.prank(stranger);
        multiply.deleverage();
        assertApproxEqAbs(multiply.ltvBps(), TARGET, 100, "back at target");
    }

    function test_withinTheLimitNothingToBringBack() public {
        _deposit(investor, DEPOSIT);
        uint256 ltv = multiply.ltvBps();
        vm.expectRevert(abi.encodeWithSelector(MultiplyVault.MultiplyVault__WithinLimit.selector, ltv, MAX));
        multiply.deleverage();
    }

    // --- Exits ---

    function test_aFullExitRepaysTheLoan() public {
        _deposit(investor, DEPOSIT);
        vm.warp(block.timestamp + 1 hours);
        _publish();
        uint256 shares = multiply.balanceOf(investor);
        vm.prank(investor);
        uint256 out = multiply.redeem(shares, investor, investor);
        assertEq(market.borrowAssetsOf(address(multiply)), 0, "no debt left");
        assertEq(market.collateralOf(address(multiply)), 0, "no collateral left");
        assertApproxEqRel(out, DEPOSIT, 0.002e18, "the money back, less an hour of interest");
    }

    function test_aPartialExitKeepsTheLeverage() public {
        _deposit(investor, DEPOSIT);
        uint256 shares = multiply.balanceOf(investor);
        vm.prank(investor);
        multiply.redeem(shares / 2, investor, investor);
        assertApproxEqRel(multiply.leverageBps(), 20_000, 0.03e18, "still 2x");
        assertApproxEqRel(multiply.totalAssets(), DEPOSIT / 2, 0.002e18);
    }

    function test_anExitWaitsWhenTheVaultCannotPay() public {
        _deposit(investor, DEPOSIT);
        vm.prank(sentinel);
        compliance.setVaultPaused(address(collateralVault), true);
        assertEq(multiply.maxWithdraw(investor), 0, "nothing can come out now");
        uint256 shares = multiply.balanceOf(investor);
        vm.prank(investor);
        vm.expectRevert();
        multiply.redeem(shares, investor, investor);
    }

    // --- Who may hold ---

    function test_onlyEligibleInvestorsEnter() public {
        usdc.mint(stranger, DEPOSIT);
        vm.startPrank(stranger);
        usdc.approve(address(multiply), DEPOSIT);
        vm.expectRevert();
        multiply.deposit(DEPOSIT, stranger);
        vm.stopPrank();
        assertEq(multiply.maxDeposit(stranger), 0);
    }

    function test_sharesMoveOnlyToEligibleHolders() public {
        _deposit(investor, DEPOSIT);
        vm.prank(investor);
        vm.expectRevert(abi.encodeWithSelector(MultiplyVault.MultiplyVault__NotEligible.selector, stranger));
        multiply.transfer(stranger, 1);
    }

    // --- Without a price, nothing moves ---

    function test_aStaleFeedFreezesEntriesAndExits() public {
        _deposit(investor, DEPOSIT);
        vm.warp(block.timestamp + 30 days);
        assertEq(multiply.maxDeposit(investor), 0, "no entry");
        assertEq(multiply.maxWithdraw(investor), 0, "no exit");
    }

    // --- Who decides ---

    function test_onlyTheAllocatorRaisesIt() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(MultiplyVault.MultiplyVault__Unauthorized.selector, stranger));
        multiply.relever();
    }

    function test_onlyGovernanceSetsTheLimits() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(MultiplyVault.MultiplyVault__Unauthorized.selector, stranger));
        multiply.setLtv(4_000, 5_000);

        vm.prank(governance);
        vm.expectRevert(MultiplyVault.MultiplyVault__InvalidParams.selector);
        multiply.setLtv(6_000, 7_000); // the maximum must stay below the market's lltv

        vm.prank(governance);
        multiply.setLtv(4_000, 5_500);
        assertEq(multiply.targetLtvBps(), 4_000);
    }

    function test_theAllocatorRaisesItBackAfterAGain() public {
        _deposit(investor, DEPOSIT);
        _vaultGain(1_000);
        uint256 lower = multiply.ltvBps();
        vm.prank(allocatorKey);
        multiply.relever();
        assertGt(multiply.ltvBps(), lower, "back up toward target");
        assertApproxEqAbs(multiply.ltvBps(), TARGET, 100);
    }

    function test_mintAndWithdrawWorkLikeDepositAndRedeem() public {
        uint256 shares = multiply.maxMint(investor) == type(uint256).max ? 1e17 : 1e17;
        assertGt(multiply.maxMint(investor), 0);
        uint256 cost = multiply.previewMint(shares);
        usdc.mint(investor, cost);
        vm.startPrank(investor);
        usdc.approve(address(multiply), cost);
        multiply.mint(shares, investor);
        uint256 half = multiply.maxWithdraw(investor) / 2;
        uint256 burned = multiply.withdraw(half, investor, investor);
        vm.stopPrank();
        assertEq(usdc.balanceOf(investor), half);
        assertLe(burned, shares / 2 + shares / 1_000, "about half the shares");
        assertApproxEqRel(multiply.leverageBps(), 20_000, 0.03e18);
    }

    function test_proceedsGoOnlyToEligibleReceivers() public {
        _deposit(investor, DEPOSIT);
        uint256 shares = multiply.balanceOf(investor);
        vm.prank(investor);
        vm.expectRevert(abi.encodeWithSelector(MultiplyVault.MultiplyVault__NotEligible.selector, stranger));
        multiply.redeem(shares, stranger, investor);
    }

    function test_nothingIsBorrowedWhenNobodyHoldsIt() public {
        _deposit(investor, DEPOSIT);
        uint256 shares = multiply.balanceOf(investor);
        vm.prank(investor);
        multiply.redeem(shares, investor, investor);
        // Someone sends USDC to the empty vault: it waits for the next investor.
        usdc.mint(address(multiply), 10_000e6);
        vm.prank(allocatorKey);
        multiply.relever();
        assertEq(market.borrowAssetsOf(address(multiply)), 0, "no loan with nobody to carry it");
        assertEq(market.collateralOf(address(multiply)), 0);
    }

    // --- Whatever the move, the loan stays healthy and an exit closes it ---

    function testFuzz_depositMoveExit(uint256 amount, uint256 moveBps, bool gain) public {
        amount = bound(amount, 10_000e6, 500_000e6);
        moveBps = bound(moveBps, 0, 1_500);
        _deposit(investor, amount);
        if (moveBps > 0) {
            if (gain) _vaultGain(moveBps);
            else _vaultLoss(moveBps);
        }
        if (multiply.ltvBps() > MAX) multiply.deleverage();
        assertLe(multiply.ltvBps(), market.lltvBps(), "never beyond what the market lends");

        uint256 shares = multiply.balanceOf(investor);
        uint256 expected = multiply.previewRedeem(shares);
        vm.prank(investor);
        uint256 out = multiply.redeem(shares, investor, investor);
        assertGe(out, expected, "paid at least the quoted value");
        assertEq(market.borrowAssetsOf(address(multiply)), 0, "the loan is closed");
    }

    // --- Helpers ---

    function _deposit(address who, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.startPrank(who);
        usdc.approve(address(multiply), amount);
        multiply.deposit(amount, who);
        vm.stopPrank();
    }

    function _publish() internal {
        uint256 nav = collateralVault.totalAssets();
        vm.prank(oracleNode);
        navOracle.publishNav(address(collateralVault), nav, 9000, keccak256(abi.encode(nav, block.timestamp)));
    }

    /// @dev USDC lands in the vault (a premium earned, as the vault sees it), and the
    ///      NAV is published at the new value.
    function _vaultGain(uint256 bps) internal {
        usdc.mint(address(collateralVault), collateralVault.totalAssets() * bps / 10_000);
        _publish();
    }

    /// @dev A claim reserved on the vault: its value falls at once.
    function _vaultLoss(uint256 bps) internal {
        uint256 amount = collateralVault.totalAssets() * bps / 10_000;
        vm.prank(address(deploy.claimManager()));
        collateralVault.reservePortfolioClaim(99, 0, amount);
    }
}

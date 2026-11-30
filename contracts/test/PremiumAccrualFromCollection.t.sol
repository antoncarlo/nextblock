// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AuditFixture} from "./helpers/AuditFixture.sol";

/// @title PremiumAccrualFromCollectionTest
/// @author Anton Carlo Santoro
/// @notice Regression tests for finding N-08 of the pre-mainnet review.
///
///         A premium collected after the cover had begun was earned at once for
///         the part of the cover already elapsed: the value of a share jumped in
///         the very transaction that collected it, and whoever had deposited a
///         moment before took a part of it without having borne any of the risk.
///
///         Rule: a premium is earned from the moment it is collected to the end
///         of the cover, in a straight line. Collecting it earns nothing at once.
contract PremiumAccrualFromCollectionTest is AuditFixture {
    address internal payer = makeAddr("payer");
    address internal newcomer = makeAddr("newcomer");

    uint256 internal constant PREMIUM = 120_000e6;

    uint64 internal inception;
    uint64 internal expiry;

    function setUp() public override {
        super.setUp();
        inception = portfolios.getPortfolio(pid).inceptionTime;
        expiry = portfolios.getPortfolio(pid).expiryTime;

        bytes32 depositorRole = roles.PREMIUM_DEPOSITOR_ROLE();
        vm.prank(admin);
        roles.grantRole(depositorRole, payer);
        _fund(payer, 10 * PREMIUM);
        vm.prank(payer);
        usdc.approve(address(vault), type(uint256).max);
    }

    function _collect(uint256 amount) internal {
        vm.prank(payer);
        vault.recordPortfolioPremium(pid, amount);
    }

    function _at(uint256 partOfCoverBps) internal view returns (uint256) {
        return uint256(inception) + (uint256(expiry - inception) * partOfCoverBps) / 10_000;
    }

    // --- Collecting a premium earns nothing at once -----------------------------------

    /// @notice N-08, the scenario of the review: the premium arrives when half the
    ///         cover has gone by. Half of it used to be earned in that transaction.
    function test_N08_aPremiumCollectedMidCoverIsNotEarnedAtOnce() public {
        vm.warp(_at(5_000));
        uint256 before = vault.totalAssets();

        _collect(PREMIUM);

        assertEq(vault.totalAssets(), before, "the value of the vault jumped on collection");
    }

    /// @notice What the jump allowed: deposit a moment before the premium, leave a
    ///         moment after, with a part of a premium others had earned.
    function test_N08_aLastMomentDepositorTakesNothing() public {
        vm.warp(_at(5_000));
        _whitelist(newcomer);
        _fund(newcomer, 600_000e6);

        vm.startPrank(newcomer);
        usdc.approve(address(vault), 600_000e6);
        uint256 shares = vault.deposit(600_000e6, newcomer);
        vm.stopPrank();

        _collect(PREMIUM);

        // It leaves with all it may redeem (the whole position, to the last unit
        // of rounding).
        uint256 redeemable = vault.maxRedeem(newcomer);
        assertApproxEqRel(redeemable, shares, 1e12, "the whole position is redeemable");
        vm.prank(newcomer);
        uint256 back = vault.redeem(redeemable, newcomer, newcomer);
        assertLe(back, 600_000e6, "the newcomer left with premium it did not earn");
    }

    // --- It is earned from the collection to the end of the cover ------------------------

    /// @notice Collected at half cover, the whole premium is earned over the half
    ///         that remains: half of it at three quarters, all of it at the end.
    function test_N08_itIsEarnedOverWhatRemainsOfTheCover() public {
        vm.warp(_at(5_000));
        uint256 before = vault.totalAssets();
        _collect(PREMIUM);

        vm.warp(_at(7_500));
        assertApproxEqAbs(vault.totalAssets(), before + PREMIUM / 2, 2);

        vm.warp(expiry);
        assertEq(vault.totalAssets(), before + PREMIUM);
    }

    /// @notice Collected as the cover begins, it is earned over the whole cover,
    ///         as it always was.
    function test_N08_collectedAtInception_itIsEarnedOverTheWholeCover() public {
        uint256 before = vault.totalAssets();
        _collect(PREMIUM);
        assertEq(vault.totalAssets(), before);

        vm.warp(_at(2_500));
        assertApproxEqAbs(vault.totalAssets(), before + PREMIUM / 4, 2);
        vm.warp(_at(5_000));
        assertApproxEqAbs(vault.totalAssets(), before + PREMIUM / 2, 2);
        vm.warp(expiry);
        assertEq(vault.totalAssets(), before + PREMIUM);
    }

    /// @notice Two instalments: each is earned from its own date. The second does
    ///         not disturb what the first has left to earn.
    function test_N08_eachInstalmentIsEarnedFromItsOwnDate() public {
        uint256 before = vault.totalAssets();
        _collect(PREMIUM); // earned over the whole cover

        vm.warp(_at(5_000));
        uint256 atHalf = vault.totalAssets();
        assertApproxEqAbs(atHalf, before + PREMIUM / 2, 2);

        _collect(PREMIUM); // earned over the second half
        assertEq(vault.totalAssets(), atHalf, "the second instalment moved the value");

        // At three quarters: the first has earned 3/4, the second 1/2.
        vm.warp(_at(7_500));
        assertApproxEqAbs(vault.totalAssets(), before + (PREMIUM * 3) / 4 + PREMIUM / 2, 3);

        vm.warp(expiry);
        assertEq(vault.totalAssets(), before + 2 * PREMIUM);
    }

    // --- Whenever it is collected, and whatever the amount ---------------------------------

    /// @notice Collecting a premium never moves the value of the vault in the
    ///         transaction that collects it, and the whole of it is earned by the
    ///         end of the cover.
    function testFuzz_N08_collectingNeverMovesTheValue(uint256 whenSeed, uint256 amountSeed, uint256 laterSeed) public {
        uint256 amount = bound(amountSeed, 1, PREMIUM);
        vm.warp(bound(whenSeed, inception, uint256(expiry) - 1));
        uint256 before = vault.totalAssets();

        _collect(amount);
        assertEq(vault.totalAssets(), before, "collection moved the value");

        // In between it is never worth more than the whole premium, nor less than nothing.
        vm.warp(bound(laterSeed, block.timestamp, expiry));
        uint256 later = vault.totalAssets();
        assertGe(later, before);
        assertLe(later, before + amount);

        vm.warp(expiry);
        assertEq(vault.totalAssets(), before + amount, "not all of the premium was earned by the end");
    }

    /// @notice Any two instalments at any two dates: neither collection moves the
    ///         value, and both are earned in full by the end.
    function testFuzz_N08_twoInstalmentsNeverMoveTheValue(uint256 firstSeed, uint256 secondSeed, uint256 amountSeed)
        public
    {
        uint256 first = bound(amountSeed, 1, PREMIUM);
        uint256 second = PREMIUM - first + 1;
        uint256 t1 = bound(firstSeed, inception, uint256(expiry) - 2);
        uint256 t2 = bound(secondSeed, t1, uint256(expiry) - 1);

        vm.warp(t1);
        uint256 start = vault.totalAssets();
        _collect(first);
        assertEq(vault.totalAssets(), start);

        vm.warp(t2);
        uint256 before = vault.totalAssets();
        _collect(second);
        assertEq(vault.totalAssets(), before, "the second collection moved the value");

        vm.warp(expiry);
        assertEq(vault.totalAssets(), start + first + second);
    }
}

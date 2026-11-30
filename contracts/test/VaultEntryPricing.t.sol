// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

import {AuditFixture} from "./helpers/AuditFixture.sol";

/// @title VaultEntryPricingTest
/// @author Anton Carlo Santoro
/// @notice Regression tests for finding N-14 of the pre-mainnet review.
///
///         A claim reserve lowers `totalAssets()`. Shares minted at that lower
///         price took a part of the reserve when it was released: with the whole
///         balance reserved, 1,000 USDC bought nearly the whole vault.
///
///         Rule under test: a deposit is priced before claim reserves
///         (`entryAssets()`), a redemption after them (`totalAssets()`). Whoever
///         enters while a claim is open pays the price of a vault with no claim,
///         so a release gives them nothing that was not theirs, and a payment
///         makes them share the loss like everyone else.
contract VaultEntryPricingTest is AuditFixture {
    address internal newcomer = makeAddr("newcomer");

    uint256 internal constant CLAIM_ID = 1;
    uint256 internal constant POOL = 2 * LP_DEPOSIT;

    function _reserve(uint256 amount) internal {
        vm.prank(address(claims));
        vault.reservePortfolioClaim(CLAIM_ID, pid, amount);
    }

    function _release(uint256 amount) internal {
        vm.prank(address(claims));
        vault.releasePortfolioClaimReserve(CLAIM_ID, pid, amount);
    }

    function _pay(uint256 amount) internal {
        vm.prank(address(claims));
        vault.payPortfolioClaim(CLAIM_ID, pid, cedant, amount);
    }

    function _deposit(address who, uint256 amount) internal returns (uint256 shares) {
        _whitelist(who);
        _fund(who, amount);
        vm.startPrank(who);
        usdc.approve(address(vault), amount);
        shares = vault.deposit(amount, who);
        vm.stopPrank();
    }

    function _redeemAll(address who) internal returns (uint256 assets) {
        uint256 shares = vault.maxRedeem(who);
        vm.prank(who);
        assets = vault.redeem(shares, who, who);
    }

    // --- the finding ---------------------------------------------------------------

    /// @notice N-14, the scenario of the review: the whole balance is reserved,
    ///         a newcomer deposits 1,000 USDC, the reserve is released.
    function test_N14_depositWhileEverythingIsReserved_capturesNothingOnRelease() public {
        _reserve(POOL);
        assertEq(vault.totalAssets(), 0, "NAV fully reserved");

        uint256 stake = 1_000e6;
        _deposit(newcomer, stake);
        _release(POOL);

        uint256 out = _redeemAll(newcomer);
        assertLe(out, stake, "the newcomer takes out no more than it put in");
        assertApproxEqAbs(out, stake, 1, "and loses nothing either: the claim was not paid");
        assertApproxEqAbs(vault.totalAssets(), POOL, 1, "the two LPs keep their 1.2M");
    }

    /// @notice Whatever the reserve and the deposit, a release never pays the
    ///         newcomer more than its deposit.
    function testFuzz_depositDuringAReserve_neverProfitsFromItsRelease(uint256 reserve, uint256 stake) public {
        reserve = bound(reserve, 1, POOL);
        stake = bound(stake, 1e6, 5_000_000e6);

        _reserve(reserve);
        _deposit(newcomer, stake);
        _release(reserve);

        assertLe(_redeemAll(newcomer), stake, "no profit from the release");
        assertGe(vault.totalAssets() + 1, POOL, "the earlier LPs lose nothing to the newcomer");
    }

    /// @notice If the claim is paid instead, the newcomer bears its part of the
    ///         loss in proportion to its capital, like the LPs already in.
    function test_depositDuringAReserve_sharesTheLossWhenTheClaimIsPaid() public {
        uint256 claim = 300_000e6;
        uint256 stake = 300_000e6;

        _reserve(claim);
        uint256 shares = _deposit(newcomer, stake);
        _pay(claim);

        // 1.5M of capital bore a 300k loss: each unit is worth 0.8.
        assertApproxEqAbs(vault.convertToAssets(shares), stake * 8 / 10, 2, "newcomer bears 20%");
        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(lpA)), LP_DEPOSIT * 8 / 10, 2, "so does each LP");
    }

    // --- the rule --------------------------------------------------------------------

    /// @notice With no claim reserve the entry price is the ordinary price.
    function test_entryAssets_equalTotalAssets_whenNothingIsReserved() public view {
        assertEq(vault.entryAssets(), vault.totalAssets());
        assertEq(vault.previewDeposit(1_000e6), vault.convertToShares(1_000e6));
    }

    /// @notice A reserve lowers `totalAssets()` and leaves the entry price alone.
    function testFuzz_entryAssets_ignoreClaimReserves(uint256 reserve) public {
        reserve = bound(reserve, 1, POOL);
        uint256 entryBefore = vault.entryAssets();
        uint256 sharesBefore = vault.previewDeposit(1_000e6);

        _reserve(reserve);

        assertEq(vault.totalAssets(), POOL - reserve, "redemptions are priced after the reserve");
        assertEq(vault.entryAssets(), entryBefore, "deposits are priced before it");
        assertEq(vault.previewDeposit(1_000e6), sharesBefore, "same shares for the same deposit");
    }

    /// @notice `deposit` mints what `previewDeposit` announces, and `mint` takes
    ///         what `previewMint` announces, also while a claim is reserved.
    function test_previewsMatchWhatIsMintedAndTaken_duringAReserve() public {
        _reserve(400_000e6);
        _whitelist(newcomer);
        _fund(newcomer, 2_000e6);

        vm.startPrank(newcomer);
        usdc.approve(address(vault), 2_000e6);
        uint256 announced = vault.previewDeposit(1_000e6);
        assertEq(vault.deposit(1_000e6, newcomer), announced, "deposit mints the preview");

        uint256 wanted = announced / 2;
        uint256 cost = vault.previewMint(wanted);
        uint256 before = usdc.balanceOf(newcomer);
        assertEq(vault.mint(wanted, newcomer), cost, "mint takes the preview");
        assertEq(before - usdc.balanceOf(newcomer), cost);
        vm.stopPrank();
    }

    /// @notice Entering and leaving in the same block never pays, with or without
    ///         a reserve: entry is priced at or above exit.
    function testFuzz_roundTripDuringAReserve_neverProfits(uint256 reserve, uint256 stake) public {
        reserve = bound(reserve, 0, POOL / 2);
        stake = bound(stake, 1e6, 1_000_000e6);
        if (reserve > 0) _reserve(reserve);

        _deposit(newcomer, stake);
        assertLe(_redeemAll(newcomer), stake);
    }

    /// @notice The deposit cap counts the vault before claim reserves: a reserve
    ///         does not open room under the cap.
    function test_depositCap_isMeasuredBeforeClaimReserves() public {
        vm.prank(admin);
        vault.setDepositCap(POOL + 10_000e6);
        _whitelist(newcomer);
        assertEq(vault.maxDeposit(newcomer), 10_000e6);

        _reserve(500_000e6);
        assertEq(vault.maxDeposit(newcomer), 10_000e6, "the reserve opens no room");
    }

    /// @notice A vault whose capital is gone, with shares still outstanding, takes
    ///         no deposits: new money would be priced against nothing.
    function test_noDeposits_whenTheCapitalIsGoneAndSharesRemain() public {
        _reserve(POOL);
        _pay(POOL);
        assertEq(vault.entryAssets(), 0);
        assertGt(vault.totalSupply(), 0);

        _whitelist(newcomer);
        _fund(newcomer, 1_000e6);
        assertEq(vault.maxDeposit(newcomer), 0);
        assertEq(vault.maxMint(newcomer), 0);

        vm.startPrank(newcomer);
        usdc.approve(address(vault), 1_000e6);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxDeposit.selector, newcomer, 1_000e6, 0));
        vault.deposit(1_000e6, newcomer);
        vm.stopPrank();
    }

    // --- yield: entry and exit differ over time, as they must -----------------------

    function _payPremium(uint256 amount) internal {
        address distributor = makeAddr("distributor");
        vm.startPrank(admin);
        roles.grantRole(roles.PREMIUM_DEPOSITOR_ROLE(), distributor);
        usdc.mint(distributor, amount);
        vm.stopPrank();
        vm.startPrank(distributor);
        usdc.approve(address(vault), amount);
        vault.recordPortfolioPremium(pid, amount);
        vm.stopPrank();
    }

    /// @notice Premium earned over the cover period raises the value of every
    ///         share. An LP holds the same shares and leaves with its deposit
    ///         plus its part of the yield: a 20% yield turns 600,000 into 720,000.
    function test_earnedPremium_raisesWhatAnLpTakesOut() public {
        _payPremium(POOL * 20 / 100);
        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(lpA)), LP_DEPOSIT, 1, "nothing is earned on day one");

        vm.warp(block.timestamp + 365 days / 2);
        assertApproxEqAbs(
            vault.convertToAssets(vault.balanceOf(lpA)),
            LP_DEPOSIT * 110 / 100,
            LP_DEPOSIT / 1000,
            "half the year, half the yield"
        );

        vm.warp(block.timestamp + 365 days);
        assertApproxEqAbs(
            vault.convertToAssets(vault.balanceOf(lpA)), LP_DEPOSIT * 120 / 100, 2, "the whole premium is earned"
        );

        uint256 out = _redeemAll(lpA);
        assertApproxEqAbs(out, LP_DEPOSIT * 120 / 100, 2, "600,000 in, 720,000 out");
    }

    /// @notice Whoever enters after the yield was earned pays the higher price:
    ///         the LPs who were in keep the whole of it.
    function test_newcomerAfterTheYield_takesNoneOfIt() public {
        _payPremium(POOL * 20 / 100);
        vm.warp(block.timestamp + 366 days);
        uint256 lpValue = vault.convertToAssets(vault.balanceOf(lpA));

        uint256 stake = 100_000e6;
        _deposit(newcomer, stake);

        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(lpA)), lpValue, 2, "the LP keeps its yield");
        assertApproxEqAbs(_redeemAll(newcomer), stake, 2, "the newcomer has what it put in, no more");
    }

    /// @notice Yield earned while a claim was reserved, and the claim then
    ///         rejected: the LP leaves with its deposit and its yield.
    function test_yieldEarnedDuringAReserve_staysWithTheLps() public {
        _payPremium(POOL * 20 / 100);
        _reserve(300_000e6);
        vm.warp(block.timestamp + 366 days);
        _release(300_000e6);

        assertApproxEqAbs(_redeemAll(lpA), LP_DEPOSIT * 120 / 100, 2);
    }

    /// @notice The vault still answers the ERC-4626 interface.
    function test_stillAnERC4626() public view {
        assertEq(IERC4626(address(vault)).asset(), address(usdc));
    }
}

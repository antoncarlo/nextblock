// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {InsuranceVault} from "../src/InsuranceVault.sol";
import {AuditFixture} from "./helpers/AuditFixture.sol";

/// @title PremiumEarnedOnClaimTest
/// @author Anton Carlo Santoro
/// @notice The premium of a line is the price of the cover it gives. A claim that
///         consumes part of the line has used that part of the cover: no risk is
///         left to earn its premium against, so it is earned when the claim is
///         paid. Left to accrue to the end of the cover, it made the share price
///         fall by more than the loss, and whoever entered after the claim took
///         premium that belonged to the providers who had borne it.
contract PremiumEarnedOnClaimTest is AuditFixture {
    address internal newcomer = makeAddr("newcomer");
    address internal distributor = makeAddr("distributor");

    uint256 internal constant POOL = 2 * LP_DEPOSIT;
    uint256 internal line;

    function setUp() public override {
        super.setUp();
        line = vault.portfolioAllocation(pid);
        assertGt(line, 0, "the fixture writes a line");
        vm.startPrank(admin);
        roles.grantRole(roles.PREMIUM_DEPOSITOR_ROLE(), distributor);
        vm.stopPrank();
    }

    function _premium(uint256 amount) internal {
        vm.prank(admin);
        usdc.mint(distributor, amount);
        vm.startPrank(distributor);
        usdc.approve(address(vault), amount);
        vault.recordPortfolioPremium(pid, amount);
        vm.stopPrank();
    }

    function _reserve(uint256 id, uint256 amount) internal {
        vm.prank(address(claims));
        vault.reservePortfolioClaim(id, pid, amount);
    }

    function _pay(uint256 id, uint256 amount) internal {
        vm.prank(address(claims));
        vault.payPortfolioClaim(id, pid, cedant, amount);
    }

    function _release(uint256 id, uint256 amount) internal {
        vm.prank(address(claims));
        vault.releasePortfolioClaimReserve(id, pid, amount);
    }

    function _unearned() internal view returns (uint256 unearned) {
        (, unearned,,,,,,) = vault.getVaultAccounting();
    }

    function test_claimOnTheWholeLine_earnsAllOfItsPremium() public {
        uint256 premium = line / 2;
        _premium(premium);
        _reserve(1, line);
        assertEq(_unearned(), premium, "a reserve earns nothing: the claim can still be rejected");
        _pay(1, line);
        assertEq(_unearned(), 0);
        assertEq(vault.totalAssets(), POOL - line + premium, "the loss is the claim less the premium");
    }

    function test_claimOnPartOfTheLine_earnsThatPart() public {
        _premium(100_000e6);
        uint256 claim = line * 9 / 10;
        _reserve(1, claim);
        vm.expectEmit(true, true, false, true, address(vault));
        emit InsuranceVault.PremiumEarnedOnClaim(1, pid, 90_000e6);
        _pay(1, claim);
        assertEq(_unearned(), 10_000e6);
    }

    function test_whatIsLeft_isStillEarnedToTheEndOfTheCover() public {
        _premium(100_000e6);
        _reserve(1, line / 2);
        _pay(1, line / 2);
        assertEq(_unearned(), 50_000e6);
        vm.warp(block.timestamp + 10 days);
        assertLt(_unearned(), 50_000e6);
        vm.warp(block.timestamp + 366 days);
        assertEq(_unearned(), 0);
    }

    function test_twoClaims_anyOrderOfPayment_sameResult() public {
        _premium(50_000e6);
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < 2; i++) {
            _reserve(1, line * 4 / 10);
            _reserve(2, line * 4 / 10);
            _pay(i == 0 ? 1 : 2, line * 4 / 10);
            _pay(i == 0 ? 2 : 1, line * 4 / 10);
            assertApproxEqAbs(_unearned(), 10_000e6, 2);
            vm.revertToState(snap);
        }
    }

    function test_claimPaidInTwoParts_earnsOnce() public {
        _premium(100_000e6);
        _reserve(1, line / 2);
        _pay(1, 1e6);
        _pay(1, line / 2 - 1e6);
        assertEq(_unearned(), 50_000e6);
    }

    function test_rejectedClaim_earnsNothing() public {
        _premium(100_000e6);
        _reserve(1, line / 2);
        _release(1, line / 2);
        assertEq(_unearned(), 100_000e6);
    }

    /// @notice Paying a claim never raises the price above what it was before the claim.
    function testFuzz_paymentNeverRaisesThePrice(uint256 premium, uint256 claim, uint256 elapsed) public {
        premium = bound(premium, 1, 10 * line);
        claim = bound(claim, 1, line);
        elapsed = bound(elapsed, 0, 300 days);
        _premium(premium);
        vm.warp(block.timestamp + elapsed);
        uint256 before = vault.totalAssets();
        _reserve(1, claim);
        _pay(1, claim);
        assertLe(vault.totalAssets(), before);
        assertGe(usdc.balanceOf(address(vault)), _unearned(), "what is unearned is still in cash");
    }

    /// @notice Whoever enters after the line is used up takes none of its premium.
    function test_newcomerAfterTheLoss_takesNoPremiumOfTheLine() public {
        _premium(line / 2);
        _reserve(1, line);
        _pay(1, line);
        _whitelist(newcomer);
        _fund(newcomer, 500_000e6);
        vm.startPrank(newcomer);
        usdc.approve(address(vault), 500_000e6);
        uint256 shares = vault.deposit(500_000e6, newcomer);
        vm.stopPrank();
        vm.warp(block.timestamp + 366 days);
        assertLe(vault.convertToAssets(shares), 500_000e6);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ClaimManager} from "../src/ClaimManager.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {AuditFixture} from "./helpers/AuditFixture.sol";

/// @title ClaimLimitsTest
/// @author Anton Carlo Santoro
/// @notice Regression tests for finding N-02 of the pre-mainnet review.
///
///         Each claim was checked against the cover on its own, so claims on one
///         portfolio could add up to several times the cover: three claims
///         reserved the whole 1.2M of a vault against a 500,000 cover. And a vault
///         paid whatever was approved against it: one with a 100,000 line paid
///         500,000.
///
///         Rules under test: the claims approved on a portfolio, reserved or paid,
///         never add up to more than its cover; and each vault covers only its
///         share, the line it allocated to the portfolio. A vault with no line
///         takes no premium for the portfolio.
contract ClaimLimitsTest is AuditFixture {
    function _fileAndWait(uint256 amount) internal returns (uint256 id) {
        if (!claims.parametricEligible(pid)) {
            vm.prank(admin);
            claims.setParametricEligible(pid, true);
        }
        vm.prank(cedant);
        id = claims.submitClaim(
            address(vault), pid, amount, ClaimManager.ClaimType.PARAMETRIC, EVIDENCE, uint64(block.timestamp)
        );
        vm.warp(block.timestamp + claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
    }

    function _approve(uint256 id, uint256 amount) internal {
        vm.prank(committee);
        claims.approveClaim(id, amount);
    }

    /// @dev Raise the vault's line on the portfolio from 100,000 to the whole cover.
    function _lineUpToTheCover() internal {
        vm.prank(allocator);
        vault.allocateToPortfolio(pid, COVERAGE - ALLOCATION);
    }

    // --- the finding ---------------------------------------------------------------

    /// @notice N-02, the scenario of the review: the vault holds a 100,000 line;
    ///         a 500,000 claim is not approved against it.
    function test_N02_aVaultCoversOnlyItsLine() public {
        uint256 id = _fileAndWait(COVERAGE);

        vm.prank(committee);
        vm.expectRevert(
            abi.encodeWithSelector(
                ClaimManager.ClaimManager__ExceedsVaultLine.selector, address(vault), pid, COVERAGE, ALLOCATION
            )
        );
        claims.approveClaim(id, COVERAGE);

        // The committee may approve the part the line covers.
        _approve(id, ALLOCATION);
        claims.executeClaim(id);
        assertEq(usdc.balanceOf(cedant), ALLOCATION, "the cedant is paid the line, no more");
    }

    /// @notice A claim uses up the line it is reserved against: the next one
    ///         finds only what is left.
    function test_aClaimUsesUpTheLine() public {
        _approve(_fileAndWait(60_000e6), 60_000e6);

        uint256 second = _fileAndWait(60_000e6);
        vm.prank(committee);
        vm.expectRevert(
            abi.encodeWithSelector(
                ClaimManager.ClaimManager__ExceedsVaultLine.selector, address(vault), pid, 60_000e6, 40_000e6
            )
        );
        claims.approveClaim(second, 60_000e6);

        _approve(second, 40_000e6);
    }

    /// @notice A vault with no line on a portfolio takes no premium for it:
    ///         premium with no line would buy no cover.
    function test_noLine_noPremium() public {
        vm.prank(allocator);
        vault.deallocateFromPortfolio(pid, ALLOCATION);

        address distributor = makeAddr("distributor");
        vm.startPrank(admin);
        roles.grantRole(roles.PREMIUM_DEPOSITOR_ROLE(), distributor);
        usdc.mint(distributor, 20_000e6);
        vm.stopPrank();

        vm.startPrank(distributor);
        usdc.approve(address(vault), 20_000e6);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__NoLineOnPortfolio.selector, pid));
        vault.recordPortfolioPremium(pid, 20_000e6);
        vm.stopPrank();
    }

    /// @notice N-02, the scenario of the review: a second claim for the whole
    ///         cover is refused once the first has used it.
    function test_N02_aSecondClaimForTheWholeCoverIsRefused() public {
        _lineUpToTheCover();
        _approve(_fileAndWait(COVERAGE), COVERAGE);

        uint256 second = _fileAndWait(COVERAGE);
        vm.prank(committee);
        vm.expectRevert(
            abi.encodeWithSelector(
                ClaimManager.ClaimManager__CumulativeExceedsCoverage.selector, pid, 2 * COVERAGE, COVERAGE
            )
        );
        claims.approveClaim(second, COVERAGE);

        assertEq(vault.totalPendingClaims(), COVERAGE, "the vault reserved the cover, not more");
        assertEq(vault.portfolioAllocation(pid), 0, "and its line is used up");
    }

    /// @notice N-02: smaller claims do not add up past the cover either, down to
    ///         the last dollar.
    function test_N02_claimsDoNotAddUpPastTheCover() public {
        _lineUpToTheCover();
        _approve(_fileAndWait(300_000e6), 300_000e6);
        _approve(_fileAndWait(200_000e6), 200_000e6);
        assertEq(claims.approvedByPortfolio(pid), COVERAGE, "the cover is used up");

        uint256 extra = _fileAndWait(1e6);
        vm.prank(committee);
        vm.expectRevert(
            abi.encodeWithSelector(
                ClaimManager.ClaimManager__CumulativeExceedsCoverage.selector, pid, COVERAGE + 1e6, COVERAGE
            )
        );
        claims.approveClaim(extra, 1e6);
    }

    // --- the rule --------------------------------------------------------------------

    /// @notice What is left of the cover can still be approved, as part of a
    ///         larger claim.
    function test_theRestOfTheCover_canBeApprovedInPart() public {
        _lineUpToTheCover();
        _approve(_fileAndWait(400_000e6), 400_000e6);

        uint256 id = _fileAndWait(300_000e6);
        _approve(id, 100_000e6);
        assertEq(claims.approvedByPortfolio(pid), COVERAGE);
    }

    /// @notice A claim approved and then rejected gives its part of the cover back.
    function test_rejectingAnApprovedClaim_givesTheCoverBack() public {
        _lineUpToTheCover();
        uint256 id = _fileAndWait(COVERAGE);
        _approve(id, COVERAGE);
        assertEq(claims.approvedByPortfolio(pid), COVERAGE);

        vm.prank(committee);
        claims.rejectClaim(id, "reversed");
        assertEq(claims.approvedByPortfolio(pid), 0);

        // The line itself is not restored by a rejection: the allocator writes a new one.
        vm.prank(allocator);
        vault.allocateToPortfolio(pid, COVERAGE);
        _approve(_fileAndWait(COVERAGE), COVERAGE);
    }

    /// @notice A paid claim keeps counting against the cover.
    function test_aPaidClaim_keepsCountingAgainstTheCover() public {
        _lineUpToTheCover();
        uint256 id = _fileAndWait(COVERAGE);
        _approve(id, COVERAGE);
        claims.executeClaim(id);
        assertEq(claims.approvedByPortfolio(pid), COVERAGE);

        uint256 extra = _fileAndWait(1e6);
        vm.prank(committee);
        vm.expectPartialRevert(ClaimManager.ClaimManager__CumulativeExceedsCoverage.selector);
        claims.approveClaim(extra, 1e6);
    }

    /// @notice Whatever the claims, what is reserved and paid on a portfolio
    ///         never exceeds its cover.
    function testFuzz_approvedClaimsNeverExceedTheCoverOrTheLine(uint256 a, uint256 b, uint256 c, bool fullLine)
        public
    {
        if (fullLine) _lineUpToTheCover();
        uint256 line = vault.portfolioAllocation(pid);
        uint256[3] memory amounts = [bound(a, 1e6, COVERAGE), bound(b, 1e6, COVERAGE), bound(c, 1e6, COVERAGE)];
        uint256 approved;
        for (uint256 i = 0; i < amounts.length; i++) {
            uint256 id = _fileAndWait(amounts[i]);
            vm.prank(committee);
            try claims.approveClaim(id, amounts[i]) {
                approved += amounts[i];
            } catch {}
        }
        assertLe(approved, COVERAGE, "never more than the cover");
        assertLe(approved, line, "never more than the line the vault wrote");
        assertEq(claims.approvedByPortfolio(pid), approved);
        assertEq(vault.totalPendingClaims(), approved);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ClaimManager} from "../src/ClaimManager.sol";
import {AuditFixture} from "./helpers/AuditFixture.sol";

/// @title ClaimTypeGateTest
/// @author Anton Carlo Santoro
/// @notice Regression tests for finding N-01 of the pre-mainnet review.
///
///         The cedant chose the type of its own claim. Declaring it PARAMETRIC
///         removed the assessment gate and the challenge window: submission,
///         approval and payment fitted in one block, and the Sentinel never had
///         time to act.
///
///         Rule under test: a parametric claim is accepted only for a portfolio
///         the protocol owner has enabled for it, and it too waits a challenge
///         window before it can be approved.
contract ClaimTypeGateTest is AuditFixture {
    uint256 internal constant AMOUNT = 50_000e6;

    function _enable() internal {
        vm.prank(admin);
        claims.setParametricEligible(pid, true);
    }

    function _submit(ClaimManager.ClaimType claimType) internal returns (uint256 id) {
        vm.prank(cedant);
        id = claims.submitClaim(address(vault), pid, AMOUNT, claimType, EVIDENCE, uint64(block.timestamp));
    }

    // --- the finding ---------------------------------------------------------------

    /// @notice N-01: the cedant cannot make its claim parametric by saying so.
    function test_N01_cedantCannotDeclareItsClaimParametric() public {
        vm.prank(cedant);
        vm.expectRevert(abi.encodeWithSelector(ClaimManager.ClaimManager__ParametricNotEnabled.selector, pid));
        claims.submitClaim(
            address(vault), pid, AMOUNT, ClaimManager.ClaimType.PARAMETRIC, EVIDENCE, uint64(block.timestamp)
        );
    }

    /// @notice N-01: on an enabled portfolio, a parametric claim still cannot be
    ///         approved in the block it was submitted in.
    function test_N01_parametricClaim_isNotApprovedInTheSameBlock() public {
        _enable();
        uint256 id = _submit(ClaimManager.ClaimType.PARAMETRIC);
        uint64 deadline = uint64(block.timestamp) + claims.PARAMETRIC_CHALLENGE_WINDOW();

        vm.prank(committee);
        vm.expectRevert(abi.encodeWithSelector(ClaimManager.ClaimManager__DisputeWindowActive.selector, id, deadline));
        claims.approveClaim(id, AMOUNT);

        // Still refused at the last second of the window.
        vm.warp(deadline);
        vm.prank(committee);
        vm.expectRevert(abi.encodeWithSelector(ClaimManager.ClaimManager__DisputeWindowActive.selector, id, deadline));
        claims.approveClaim(id, AMOUNT);
    }

    /// @notice The window gives the Sentinel time to freeze the claim.
    function test_parametricClaim_canBeFrozenDuringItsWindow() public {
        _enable();
        uint256 id = _submit(ClaimManager.ClaimType.PARAMETRIC);

        vm.prank(sentinel);
        claims.freezeClaim(id);

        vm.warp(block.timestamp + claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
        vm.prank(committee);
        vm.expectRevert(abi.encodeWithSelector(ClaimManager.ClaimManager__ClaimFrozenError.selector, id));
        claims.approveClaim(id, AMOUNT);
    }

    // --- the rule --------------------------------------------------------------------

    /// @notice After its window a parametric claim is approved without an
    ///         assessment on file: that is what the type is for.
    function test_parametricClaim_isApprovedAfterItsWindow() public {
        _enable();
        uint256 id = _submit(ClaimManager.ClaimType.PARAMETRIC);

        vm.warp(block.timestamp + claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
        vm.prank(committee);
        claims.approveClaim(id, AMOUNT);

        assertEq(uint8(claims.getClaim(id).status), uint8(ClaimManager.ClaimStatus.APPROVED));
    }

    /// @notice The parametric window is the shortest the protocol allows, and
    ///         shorter than the ordinary one.
    function test_parametricWindow_isOneDay() public view {
        assertEq(claims.PARAMETRIC_CHALLENGE_WINDOW(), 1 days);
        assertEq(claims.PARAMETRIC_CHALLENGE_WINDOW(), claims.DISPUTE_WINDOW_FLOOR());
        assertLe(claims.PARAMETRIC_CHALLENGE_WINDOW(), claims.disputeWindow());
    }

    /// @notice Only the protocol owner enables a portfolio for parametric claims.
    function test_onlyTheOwnerEnablesParametricClaims() public {
        address[3] memory others = [cedant, curator, committee];
        for (uint256 i = 0; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectPartialRevert(ClaimManager.ClaimManager__UnauthorizedRole.selector);
            claims.setParametricEligible(pid, true);
        }
        assertFalse(claims.parametricEligible(pid));

        vm.expectEmit(true, true, false, true);
        emit ClaimManager.ParametricEligibilitySet(pid, admin, true);
        _enable();
        assertTrue(claims.parametricEligible(pid));
    }

    /// @notice Withdrawing the permission stops new parametric claims; one already
    ///         submitted follows its course.
    function test_disabling_stopsNewParametricClaims() public {
        _enable();
        uint256 id = _submit(ClaimManager.ClaimType.PARAMETRIC);

        vm.prank(admin);
        claims.setParametricEligible(pid, false);

        vm.prank(cedant);
        vm.expectRevert(abi.encodeWithSelector(ClaimManager.ClaimManager__ParametricNotEnabled.selector, pid));
        claims.submitClaim(
            address(vault), pid, AMOUNT, ClaimManager.ClaimType.PARAMETRIC, EVIDENCE, uint64(block.timestamp)
        );

        vm.warp(block.timestamp + claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
        vm.prank(committee);
        claims.approveClaim(id, AMOUNT);
    }

    /// @notice The ordinary path is as it was: no permission needed, the full
    ///         challenge window, and an assessment before approval.
    function test_ordinaryClaim_isUnchanged() public {
        uint256 id = _submit(ClaimManager.ClaimType.NON_PARAMETRIC);
        assertEq(claims.getClaim(id).challengeDeadline, uint64(block.timestamp) + claims.disputeWindow());

        vm.warp(block.timestamp + claims.disputeWindow() + 1);
        vm.prank(committee);
        vm.expectPartialRevert(ClaimManager.ClaimManager__InvalidStatus.selector);
        claims.approveClaim(id, AMOUNT);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ClaimManager} from "../src/ClaimManager.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {AuditFixture} from "./helpers/AuditFixture.sol";

/// @title VaultPauseAndClaimHoldTest
/// @author Anton Carlo Santoro
/// @notice Regression tests for findings N-05 and N-06 of the pre-mainnet review.
///
///         N-05: an LP could leave between the submission of a claim and its
///         approval, at a price that did not know the claim yet, and leave the
///         loss to the others. Rule: while a claim against a vault awaits a
///         decision, no capital leaves that vault. The share price is not
///         touched until the committee decides.
///
///         A claim nobody decided would hold the exits for ever. Rule: the hold
///         ends by itself when the decision period is over. The claim stays
///         open: only its cedant files it and only the committee decides it.
///
///         N-06: the Sentinel could not stop a vault. Rule: the Sentinel pauses
///         a vault, and a paused vault moves no funds in or out; only actions
///         that reduce risk stay open.
contract VaultPauseAndClaimHoldTest is AuditFixture {
    address internal newcomer = makeAddr("newcomer");

    uint256 internal constant CLAIM = 50_000e6;

    function _file() internal returns (uint256 id) {
        vm.prank(cedant);
        id = claims.submitClaim(
            address(vault), pid, CLAIM, ClaimManager.ClaimType.NON_PARAMETRIC, EVIDENCE, uint64(block.timestamp)
        );
    }

    /// @dev A claim on the parametric path, past its window: the committee can approve it.
    function _fileApprovable() internal returns (uint256 id) {
        vm.prank(admin);
        claims.setParametricEligible(pid, true);
        vm.prank(cedant);
        id = claims.submitClaim(
            address(vault), pid, CLAIM, ClaimManager.ClaimType.PARAMETRIC, EVIDENCE, uint64(block.timestamp)
        );
        vm.warp(block.timestamp + claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
    }

    function _pause(bool paused) internal {
        vm.prank(sentinel);
        compliance.setVaultPaused(address(vault), paused);
    }

    // --- N-05: no exit while a claim awaits a decision ------------------------------

    /// @notice N-05, the scenario of the review: a claim is filed and an LP tries
    ///         to leave before the reserve is booked.
    function test_N05_noExitWhileAClaimAwaitsADecision() public {
        uint256 redeemable = vault.maxRedeem(lpA);
        assertGt(redeemable, 0, "the LP could leave before the claim");

        uint256 id = _file();
        assertEq(claims.openClaims(address(vault)), 1);
        assertEq(vault.maxRedeem(lpA), 0);
        assertEq(vault.maxWithdraw(lpA), 0);
        vm.prank(lpA);
        vm.expectRevert();
        vault.redeem(redeemable, lpA, lpA);

        // The committee rejects it: the exits reopen, at the price they had.
        vm.prank(committee);
        claims.rejectClaim(id, "unfounded");
        assertEq(claims.openClaims(address(vault)), 0);
        assertEq(vault.maxRedeem(lpA), redeemable);
    }

    /// @notice The share price does not move while the claim is undecided.
    function test_N05_theSharePriceIsUntouchedWhileAClaimIsOpen() public {
        uint256 assetsBefore = vault.totalAssets();
        _file();
        assertEq(vault.totalAssets(), assetsBefore);
        assertEq(vault.totalPendingClaims(), 0);
    }

    /// @notice Once the claim is approved the reserve is booked, the exits reopen,
    ///         and every LP bears its part of the loss.
    function test_N05_afterApproval_everyLpBearsItsPart() public {
        uint256 id = _fileApprovable();
        assertEq(vault.maxRedeem(lpA), 0, "held while undecided");

        vm.prank(committee);
        claims.approveClaim(id, CLAIM);

        assertEq(claims.openClaims(address(vault)), 0);
        assertGt(vault.maxRedeem(lpA), 0, "exits reopen");
        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(lpA)), LP_DEPOSIT - CLAIM / 2, 2);
        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(lpB)), LP_DEPOSIT - CLAIM / 2, 2);
    }

    /// @notice Deposits stay open while a claim is undecided.
    function test_depositsStayOpenWhileAClaimIsOpen() public {
        _file();
        _whitelist(newcomer);
        _fund(newcomer, 10_000e6);
        vm.startPrank(newcomer);
        usdc.approve(address(vault), 10_000e6);
        assertGt(vault.deposit(10_000e6, newcomer), 0);
        vm.stopPrank();
    }

    /// @notice Every undecided claim counts, a disputed one included, until it is
    ///         approved or rejected.
    function test_openClaims_countEveryUndecidedClaim() public {
        uint256 first = _file();
        uint256 second = _file();
        assertEq(claims.openClaims(address(vault)), 2);

        vm.prank(sentinel);
        claims.disputeClaim(first, "suspect");
        assertEq(claims.openClaims(address(vault)), 2, "a disputed claim is still undecided");

        vm.prank(committee);
        claims.resolveDispute(first, true); // upheld: the claim is rejected
        assertEq(claims.openClaims(address(vault)), 1);

        vm.prank(committee);
        claims.rejectClaim(second, "unfounded");
        assertEq(claims.openClaims(address(vault)), 0);
        assertGt(vault.maxRedeem(lpA), 0);
    }

    // --- N-05: the hold does not last for ever --------------------------------------

    /// @notice If the committee does not decide, the hold ends by itself when the
    ///         decision period is over. Nobody touches the claim: it stays open,
    ///         and the committee can still decide it.
    function test_N05_theHoldEndsWhenTheDecisionPeriodIsOver() public {
        uint256 id = _file();
        uint64 heldUntil = claims.getClaim(id).challengeDeadline + claims.DECISION_PERIOD();
        assertEq(claims.holdUntil(address(vault)), heldUntil);

        vm.warp(heldUntil);
        assertTrue(claims.exitsHeld(address(vault)));
        assertEq(vault.maxRedeem(lpA), 0, "held to the last second");

        vm.warp(uint256(heldUntil) + 1);
        assertFalse(claims.exitsHeld(address(vault)));
        assertGt(vault.maxRedeem(lpA), 0, "exits reopen with no transaction");

        assertEq(
            uint8(claims.getClaim(id).status), uint8(ClaimManager.ClaimStatus.SUBMITTED), "the claim is still open"
        );
        assertEq(claims.openClaims(address(vault)), 1);
        vm.prank(committee);
        claims.rejectClaim(id, "decided late");
        assertEq(claims.openClaims(address(vault)), 0);
    }

    /// @notice A claim filed later holds the exits for its own period.
    function test_N05_aLaterClaimHoldsForItsOwnPeriod() public {
        _file();
        vm.warp(block.timestamp + 5 days);
        uint256 later = _file();

        uint64 heldUntil = claims.getClaim(later).challengeDeadline + claims.DECISION_PERIOD();
        assertEq(claims.holdUntil(address(vault)), heldUntil);
        vm.warp(heldUntil);
        assertEq(vault.maxRedeem(lpA), 0);
    }

    /// @notice Nobody but the cedant files a claim and nobody but the committee
    ///         decides it: a stranger has no way to close one.
    function test_onlyTheCommitteeDecidesAClaim() public {
        uint256 id = _file();
        vm.warp(block.timestamp + 365 days);

        vm.startPrank(stranger);
        vm.expectPartialRevert(ClaimManager.ClaimManager__UnauthorizedRole.selector);
        claims.rejectClaim(id, "not mine to decide");
        vm.expectPartialRevert(ClaimManager.ClaimManager__UnauthorizedRole.selector);
        claims.approveClaim(id, CLAIM);
        vm.stopPrank();

        assertEq(uint8(claims.getClaim(id).status), uint8(ClaimManager.ClaimStatus.SUBMITTED));
    }

    // --- N-06: the Sentinel pauses a vault --------------------------------------------

    /// @notice Only the Sentinel pauses a vault.
    function test_N06_onlyTheSentinelPausesAVault() public {
        address[4] memory others = [admin, curator, committee, lpA];
        for (uint256 i = 0; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectPartialRevert(ComplianceRegistry.ComplianceRegistry__UnauthorizedRole.selector);
            compliance.setVaultPaused(address(vault), true);
        }

        vm.expectEmit(true, true, false, true);
        emit ComplianceRegistry.VaultPausedSet(address(vault), sentinel, true);
        _pause(true);
        assertTrue(compliance.vaultPaused(address(vault)));
    }

    /// @notice A paused vault moves no funds: no deposit, no exit, no new line,
    ///         no claim reserve, no fee withdrawal.
    function test_N06_aPausedVaultMovesNoFunds() public {
        uint256 id = _fileApprovable();
        _whitelist(newcomer);
        _pause(true);

        assertEq(vault.maxDeposit(newcomer), 0);
        assertEq(vault.maxMint(newcomer), 0);
        assertEq(vault.maxWithdraw(lpA), 0);
        assertEq(vault.maxRedeem(lpA), 0);

        vm.prank(allocator);
        vm.expectRevert(InsuranceVault.InsuranceVault__Paused.selector);
        vault.allocateToPortfolio(pid, 10_000e6);

        vm.prank(committee);
        vm.expectRevert(InsuranceVault.InsuranceVault__Paused.selector);
        claims.approveClaim(id, CLAIM);

        // Governance takes no fees out of a paused vault either.
        vm.prank(admin);
        vm.expectRevert(InsuranceVault.InsuranceVault__Paused.selector);
        vault.claimFees(admin);
    }

    /// @notice A paused vault takes no premium for the portfolio it underwrites.
    function test_N06_aPausedVaultTakesNoPremium() public {
        bytes32 depositorRole = roles.PREMIUM_DEPOSITOR_ROLE();
        vm.prank(admin);
        roles.grantRole(depositorRole, admin);
        _fund(admin, 1_000e6);
        _pause(true);

        vm.startPrank(admin);
        usdc.approve(address(vault), 1_000e6);
        vm.expectRevert(InsuranceVault.InsuranceVault__Paused.selector);
        vault.recordPortfolioPremium(pid, 1_000e6);
        vm.stopPrank();

        _pause(false);
        vm.prank(admin);
        vault.recordPortfolioPremium(pid, 1_000e6);
    }

    /// @notice A paused vault pays no claim; unpaused, it pays the one approved before.
    function test_N06_aPausedVaultPaysNoClaim_untilUnpaused() public {
        uint256 id = _fileApprovable();
        vm.prank(committee);
        claims.approveClaim(id, CLAIM);

        _pause(true);
        vm.expectRevert(InsuranceVault.InsuranceVault__Paused.selector);
        claims.executeClaim(id);

        _pause(false);
        claims.executeClaim(id);
        assertEq(usdc.balanceOf(cedant), CLAIM);
    }

    /// @notice What reduces risk stays open during a pause: taking a line back,
    ///         and releasing the reserve of a rejected claim.
    function test_N06_riskReducingActionsStayOpenWhilePaused() public {
        uint256 id = _fileApprovable();
        vm.prank(committee);
        claims.approveClaim(id, CLAIM);
        _pause(true);

        vm.prank(committee);
        claims.rejectClaim(id, "reversed");
        assertEq(vault.totalPendingClaims(), 0, "the reserve is released");

        uint256 line = vault.portfolioAllocation(pid);
        vm.prank(allocator);
        vault.deallocateFromPortfolio(pid, line);
        assertEq(vault.portfolioAllocation(pid), 0);
    }

    /// @notice Unpaused, the vault works as before.
    function test_N06_unpausing_reopensTheVault() public {
        uint256 redeemable = vault.maxRedeem(lpA);
        _pause(true);
        _pause(false);

        assertEq(vault.maxRedeem(lpA), redeemable);
        vm.prank(lpA);
        vault.redeem(redeemable / 10, lpA, lpA);
    }
}

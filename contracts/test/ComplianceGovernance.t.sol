// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {RedemptionQueue} from "../src/RedemptionQueue.sol";
import {AuditFixture} from "./helpers/AuditFixture.sol";

/// @title ComplianceGovernanceTest
/// @author Anton Carlo Santoro
/// @notice Regression tests for finding N-10 of the pre-mainnet review.
///
///         The KYC operator could approve a venue, which is exempt from the
///         whitelist and the KYC date, with no delay. Rule: approving a venue is
///         governance's; revoking one stays immediate.
///
///         The jurisdiction of a holder was recorded and never applied. Rule: a
///         jurisdiction can be closed, and an address in a closed jurisdiction
///         receives no shares. Closing is immediate, reopening is governance's.
///
///         The limit per investor held on deposits only. Rule: a transfer cannot
///         take the receiver past its limit either.
contract ComplianceGovernanceTest is AuditFixture {
    address internal kycOperator = makeAddr("kycOperator");
    address internal venue = makeAddr("venue");

    uint16 internal constant CLOSED = 840;

    function setUp() public override {
        super.setUp();
        bytes32 kycRole = roles.KYC_OPERATOR_ROLE();
        vm.prank(admin);
        roles.grantRole(kycRole, kycOperator);
    }

    function _unauthorized(address caller, bytes32 role) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(ComplianceRegistry.ComplianceRegistry__UnauthorizedRole.selector, caller, role);
    }

    function _sharesWorth(uint256 assets) internal view returns (uint256) {
        return vault.convertToShares(assets);
    }

    // --- Venues: approved by governance, revoked at once ----------------------------

    /// @notice N-10: the KYC operator approves a venue on its own. An approved
    ///         venue holds shares with no whitelist entry and no KYC date.
    function test_N10_onlyGovernanceApprovesAVenue() public {
        bytes32 ownerRole = roles.OWNER_ROLE();
        address[4] memory others = [kycOperator, sentinel, curator, lpA];
        for (uint256 i = 0; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectRevert(_unauthorized(others[i], ownerRole));
            compliance.setApprovedVenue(venue, true);
        }
        assertFalse(compliance.approvedVenue(venue));

        vm.prank(admin);
        compliance.setApprovedVenue(venue, true);
        assertTrue(compliance.approvedVenue(venue));
        assertTrue(compliance.canReceive(venue));
    }

    /// @notice Revoking a venue narrows who may hold shares: the KYC operator, the
    ///         Sentinel and governance each do it at once. Nobody else does.
    function test_N10_revokingAVenueStaysImmediate() public {
        address[3] memory revokers = [kycOperator, sentinel, admin];
        for (uint256 i = 0; i < revokers.length; i++) {
            vm.prank(admin);
            compliance.setApprovedVenue(venue, true);

            vm.prank(revokers[i]);
            compliance.setApprovedVenue(venue, false);
            assertFalse(compliance.approvedVenue(venue));
        }

        vm.prank(admin);
        compliance.setApprovedVenue(venue, true);
        vm.prank(lpA);
        vm.expectPartialRevert(ComplianceRegistry.ComplianceRegistry__UnauthorizedRole.selector);
        compliance.setApprovedVenue(venue, false);
        assertTrue(compliance.approvedVenue(venue));
    }

    // --- Jurisdictions: a closed one receives no shares ---------------------------------

    function _placeIn(address who, uint16 code) internal {
        vm.prank(kycOperator);
        compliance.setJurisdiction(who, code);
    }

    function _close(uint16 code) internal {
        vm.prank(sentinel);
        compliance.setJurisdictionBlocked(code, true);
    }

    /// @notice N-10: the jurisdiction was recorded and never applied.
    function test_N10_anAddressInAClosedJurisdictionReceivesNoShares() public {
        _placeIn(lpB, CLOSED);
        assertTrue(compliance.canReceive(lpB), "open until the jurisdiction is closed");

        _close(CLOSED);
        assertFalse(compliance.canReceive(lpB));
        assertTrue(compliance.jurisdictionClosedFor(lpB), "and the registry says why");
        assertFalse(compliance.jurisdictionClosedFor(lpA));
        assertEq(vault.maxDeposit(lpB), 0, "no new deposit");

        uint256 shares = _sharesWorth(10_000e6);
        vm.prank(lpA);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceRegistry.ComplianceRegistry__JurisdictionBlocked.selector, lpB, CLOSED)
        );
        vault.transfer(lpB, shares);

        // lpA is elsewhere and is not touched.
        assertTrue(compliance.canReceive(lpA));
    }

    /// @notice A holder in a closed jurisdiction acquires nothing more, and still
    ///         leaves with what it holds.
    function test_N10_aHolderInAClosedJurisdictionStillExits() public {
        _placeIn(lpB, CLOSED);
        _close(CLOSED);

        vm.prank(lpB);
        vault.withdraw(100_000e6, lpB, lpB);
        assertEq(usdc.balanceOf(lpB), 100_000e6);
    }

    /// @notice Closing is immediate (Sentinel or governance). Reopening widens who
    ///         may hold shares and is governance's alone.
    function test_N10_closingIsImmediate_reopeningIsGovernance() public {
        vm.prank(kycOperator);
        vm.expectPartialRevert(ComplianceRegistry.ComplianceRegistry__UnauthorizedRole.selector);
        compliance.setJurisdictionBlocked(CLOSED, true);

        vm.expectEmit(true, true, false, true);
        emit ComplianceRegistry.JurisdictionBlockedSet(CLOSED, sentinel, true);
        _close(CLOSED);
        assertTrue(compliance.jurisdictionBlocked(CLOSED));

        bytes32 ownerRole = roles.OWNER_ROLE();
        address[2] memory others = [sentinel, kycOperator];
        for (uint256 i = 0; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectRevert(_unauthorized(others[i], ownerRole));
            compliance.setJurisdictionBlocked(CLOSED, false);
        }

        vm.prank(admin);
        compliance.setJurisdictionBlocked(CLOSED, false);
        assertFalse(compliance.jurisdictionBlocked(CLOSED));

        // Governance closes one too.
        vm.prank(admin);
        compliance.setJurisdictionBlocked(CLOSED, true);
        assertTrue(compliance.jurisdictionBlocked(CLOSED));
    }

    /// @notice Closing "no jurisdiction on record" refuses whoever has none, and
    ///         leaves an approved venue alone: a contract has no jurisdiction.
    function test_N10_aVenueHasNoJurisdiction() public {
        _close(0);
        assertFalse(compliance.canReceive(lpA), "an LP with no jurisdiction on record");
        assertTrue(compliance.canReceive(address(queue)), "the queue is a venue");

        uint256 shares = vault.balanceOf(lpA) / 6;
        vm.startPrank(lpA);
        vault.approve(address(queue), shares);
        queue.requestRedemption(shares);
        vm.stopPrank();
        assertEq(vault.balanceOf(address(queue)), shares);
    }

    // --- The limit per investor holds on transfers too ------------------------------------

    function _limit(address who, uint256 limit) internal {
        vm.prank(kycOperator);
        compliance.setInvestorLimit(who, limit);
    }

    /// @notice N-10: the limit stopped a deposit, and a transfer walked past it.
    function test_N10_aTransferCannotTakeTheReceiverPastItsLimit() public {
        _limit(lpB, 700_000e6); // lpB holds 600,000
        // Worked out first: a call made while an expected revert is armed would be
        // the call the expectation is spent on.
        uint256 fifty = _sharesWorth(50_000e6);
        uint256 hundred = _sharesWorth(100_000e6);

        vm.startPrank(lpA);
        vault.transfer(lpB, fifty);
        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(lpB)), 650_000e6, 2);

        // 650,000 + 100,000 would be 750,000.
        vm.expectPartialRevert(ComplianceRegistry.ComplianceRegistry__InvestorLimitExceeded.selector);
        vault.transfer(lpB, hundred);

        // Up to the limit, to the unit, it passes.
        vault.transfer(lpB, fifty);
        vm.stopPrank();
        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(lpB)), 700_000e6, 2);
    }

    /// @notice A limit lowered under what a holder already has stops it from
    ///         receiving more. It does not stop it from leaving or sending.
    function test_N10_theLimitNeverStopsAnExit() public {
        _limit(lpB, 100_000e6); // far under the 600,000 it holds

        vm.prank(lpA);
        vm.expectPartialRevert(ComplianceRegistry.ComplianceRegistry__InvestorLimitExceeded.selector);
        vault.transfer(lpB, 1);

        uint256 twenty = _sharesWorth(20_000e6);
        vm.startPrank(lpB);
        vault.withdraw(50_000e6, lpB, lpB);
        vault.transfer(lpA, twenty);
        vm.stopPrank();
    }

    /// @notice A venue holds shares for others and has no limit of its own.
    function test_N10_aVenueHasNoLimit() public {
        _limit(address(queue), 1);
        uint256 shares = vault.balanceOf(lpA);
        vm.startPrank(lpA);
        vault.approve(address(queue), shares);
        queue.requestRedemption(shares);
        vm.stopPrank();
        assertEq(vault.balanceOf(address(queue)), shares);
    }

    /// @notice A wallet asking the gate is answered on what the registry knows by
    ///         itself; the amount-dependent limit is the share token's question.
    function test_N10_aWalletMayAskTheGate() public {
        _limit(lpB, 1);
        // `stranger` is a wallet: an address with no code.
        vm.prank(stranger);
        assertTrue(compliance.canTransfer(lpA, lpB, 1e18));
        vm.prank(stranger);
        compliance.requireCanTransfer(lpA, lpB, 1e18);
    }

    /// @notice Whatever the limit and whatever is sent, a receiver with a limit is
    ///         within it after a transfer that went through.
    function testFuzz_N10_afterATransferTheReceiverIsWithinItsLimit(uint256 limitSeed, uint256 sharesSeed) public {
        uint256 limit = bound(limitSeed, 1, 1_300_000e6);
        uint256 shares = bound(sharesSeed, 1, vault.balanceOf(lpA));
        _limit(lpB, limit);

        uint256 wouldHold = vault.convertToAssets(vault.balanceOf(lpB) + shares);
        vm.prank(lpA);
        if (wouldHold > limit) {
            vm.expectRevert(
                abi.encodeWithSelector(
                    ComplianceRegistry.ComplianceRegistry__InvestorLimitExceeded.selector, lpB, wouldHold, limit
                )
            );
        }
        vault.transfer(lpB, shares);

        if (wouldHold <= limit) {
            assertLe(vault.convertToAssets(vault.balanceOf(lpB)), limit);
        }
    }

    /// @notice The queue of the fixture, approved by governance in its set-up, is
    ///         still a venue: the rule changed who approves, not what a venue is.
    function test_N10_theRedemptionQueueIsStillAVenue() public view {
        assertTrue(compliance.approvedVenue(address(queue)));
        assertEq(address(RedemptionQueue(address(queue)).vault()), address(vault));
    }
}

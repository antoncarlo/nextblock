// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ClaimManager} from "../src/ClaimManager.sol";
import {AuditFixture} from "./helpers/AuditFixture.sol";

/// @title ClaimFilingDeadlineTest
/// @author Anton Carlo Santoro
/// @notice Regression tests for the filing half of finding N-09 of the pre-mainnet
///         review: a claim could be filed at any time after the cover had expired.
///
///         Rule: a claim states when the loss happened. The loss must fall within
///         the cover. The claim is filed while the cover is in force, or in any
///         case within fifteen days from the date of the loss.
contract ClaimFilingDeadlineTest is AuditFixture {
    uint256 internal constant CLAIM = 50_000e6;

    uint64 internal inception;
    uint64 internal expiry;

    function setUp() public override {
        super.setUp();
        inception = portfolios.getPortfolio(pid).inceptionTime;
        expiry = portfolios.getPortfolio(pid).expiryTime;
    }

    function _file(uint64 lossTime) internal returns (uint256 id) {
        vm.prank(cedant);
        id = claims.submitClaim(address(vault), pid, CLAIM, ClaimManager.ClaimType.NON_PARAMETRIC, EVIDENCE, lossTime);
    }

    function _refused(uint64 lossTime, bytes memory reason) internal {
        vm.prank(cedant);
        vm.expectRevert(reason);
        claims.submitClaim(address(vault), pid, CLAIM, ClaimManager.ClaimType.NON_PARAMETRIC, EVIDENCE, lossTime);
    }

    function _deadlinePassed(uint64 deadline) internal view returns (bytes memory) {
        return abi.encodeWithSelector(ClaimManager.ClaimManager__FilingDeadlinePassed.selector, pid, deadline);
    }

    function _outsideCover(uint64 lossTime) internal view returns (bytes memory) {
        return abi.encodeWithSelector(ClaimManager.ClaimManager__LossOutsideCover.selector, pid, lossTime);
    }

    // --- While the cover is in force ----------------------------------------------

    /// @notice While the cover is in force a loss can be claimed, however long ago
    ///         in the cover it happened.
    function test_N09_aClaimIsFiledWhileTheCoverIsInForce() public {
        uint64 lossTime = inception + 10 days;
        vm.warp(uint256(inception) + 200 days);

        uint256 id = _file(lossTime);
        assertEq(claims.lossTimeOf(id), lossTime, "the date of the loss is on record");
    }

    /// @notice The cover expires at midnight: a claim filed at midnight is in time.
    function test_N09_onTheLastInstantOfTheCover_theClaimIsInTime() public {
        vm.warp(expiry);
        _file(inception + 10 days);
    }

    // --- After the cover has expired ------------------------------------------------

    /// @notice N-09, the scenario of the review: the cover has expired, and a loss
    ///         from long before is filed.
    function test_N09_afterExpiry_anOldLossIsOutOfTime() public {
        vm.warp(uint256(expiry) + 1);
        _refused(inception + 10 days, _deadlinePassed(expiry));

        vm.warp(uint256(expiry) + 400 days);
        _refused(expiry - 30 days, _deadlinePassed(expiry));
    }

    /// @notice A loss on the last days of the cover can still be filed after it
    ///         expired, within fifteen days from the loss and not a second more.
    function test_N09_afterExpiry_aRecentLossHasFifteenDaysFromItsDate() public {
        uint64 lossTime = expiry - 2 days;
        uint64 deadline = lossTime + claims.FILING_PERIOD();
        assertEq(deadline, expiry + 13 days);

        vm.warp(uint256(deadline) + 1);
        _refused(lossTime, _deadlinePassed(deadline));

        vm.warp(deadline);
        _file(lossTime);
    }

    /// @notice A loss in the last instant of the cover has the whole fifteen days.
    function test_N09_aLossInTheLastInstantHasTheWholePeriod() public {
        vm.warp(uint256(expiry) + 15 days);
        _file(expiry);

        vm.warp(uint256(expiry) + 15 days + 1);
        _refused(expiry, _deadlinePassed(expiry + 15 days));
    }

    // --- The loss falls within the cover ----------------------------------------------

    /// @notice A loss before the cover began, after it ended, or dated in the
    ///         future is not a loss this cover answers for.
    function test_N09_theLossMustFallWithinTheCover() public {
        vm.warp(uint256(inception) + 100 days);

        _refused(inception - 1, _outsideCover(inception - 1));

        uint64 tomorrow = uint64(block.timestamp + 1 days);
        _refused(tomorrow, _outsideCover(tomorrow));

        vm.warp(uint256(expiry) + 5 days);
        _refused(expiry + 1, _outsideCover(expiry + 1));

        // The first and the last instant of the cover are within it.
        _file(expiry);
        vm.warp(inception);
    }

    /// @notice The first instant of the cover is within it.
    function test_N09_aLossAtInceptionIsWithinTheCover() public {
        vm.warp(uint256(inception) + 1 days);
        _file(inception);
    }

    /// @notice The filing rule announces the loss date and the last moment the
    ///         claim could have been filed.
    function test_N09_theLossDateIsAnnounced() public {
        uint64 lossTime = expiry - 2 days;
        vm.warp(expiry);

        vm.expectEmit(true, false, false, true);
        emit ClaimManager.ClaimLossDated(claims.getClaimCount(), lossTime, lossTime + 15 days);
        _file(lossTime);
    }

    // --- Any loss date, any filing date --------------------------------------------------

    /// @notice A claim is accepted exactly when the loss falls within the cover,
    ///         is not in the future, and the filing is in time.
    function testFuzz_N09_aClaimIsAcceptedExactlyWhenInTime(uint256 lossSeed, uint256 filingSeed) public {
        uint64 lossTime = uint64(bound(lossSeed, inception - 1, uint256(expiry) + 40 days));
        uint64 filedAt = uint64(bound(filingSeed, inception, uint256(expiry) + 60 days));
        vm.warp(filedAt);

        bool withinCover = lossTime >= inception && lossTime <= expiry && lossTime <= filedAt;
        uint64 deadline = lossTime + 15 days > expiry ? lossTime + 15 days : expiry;
        bool inTime = filedAt <= deadline;

        vm.prank(cedant);
        if (!withinCover) {
            vm.expectRevert(_outsideCover(lossTime));
        } else if (!inTime) {
            vm.expectRevert(_deadlinePassed(deadline));
        }
        claims.submitClaim(address(vault), pid, CLAIM, ClaimManager.ClaimType.NON_PARAMETRIC, EVIDENCE, lossTime);
    }
}

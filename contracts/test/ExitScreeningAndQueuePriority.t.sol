// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ClaimManager} from "../src/ClaimManager.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {RedemptionQueue} from "../src/RedemptionQueue.sol";
import {AuditFixture} from "./helpers/AuditFixture.sol";

/// @title ExitScreeningAndQueuePriorityTest
/// @author Anton Carlo Santoro
/// @notice Regression tests for findings N-03 and N-04 of the pre-mainnet review,
///         and for the payment half of N-09.
///
///         N-03: redemption proceeds could be sent to an address that was never
///         screened, or that the Sentinel had blocked, and an unscreened payer
///         could fund the deposit of a whitelisted LP. Rule: USDC leaves the
///         vault only to the holder itself or to a screened address, and enters
///         only from a screened address.
///
///         N-09 (payment): the payee of a claim was not checked again when the
///         claim was paid. Rule: a blocked payee is not paid.
///
///         N-04: the redemption queue gave no priority. An LP who skipped it
///         emptied the buffer just before the epoch settled, and the LP who had
///         given notice was paid less. Rule: the part of the buffer the queued
///         shares are worth is kept for the queue.
contract ExitScreeningAndQueuePriorityTest is AuditFixture {
    address internal otherLp = makeAddr("otherLp");

    uint256 internal constant CLAIM = 50_000e6;

    function _block(address who, bool blocked) internal {
        vm.prank(sentinel);
        compliance.setBlocked(who, blocked);
    }

    function _queueAll(address lp) internal returns (uint256 shares) {
        shares = vault.balanceOf(lp);
        _queue(lp, shares);
    }

    function _queue(address lp, uint256 shares) internal {
        vm.startPrank(lp);
        vault.approve(address(queue), shares);
        queue.requestRedemption(shares);
        vm.stopPrank();
    }

    function _settle() internal {
        vm.prank(allocator);
        queue.settleEpoch();
    }

    // --- N-03: USDC leaves only to a screened address ------------------------------

    /// @notice N-03, the scenario of the review: redemption proceeds sent to an
    ///         address never screened, and to one the Sentinel has blocked.
    function test_N03_proceedsGoOnlyToAScreenedAddress() public {
        uint256 strangerBefore = usdc.balanceOf(stranger);

        vm.startPrank(lpA);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceRegistry.ComplianceRegistry__ReceiverNotWhitelisted.selector, stranger)
        );
        vault.withdraw(50_000e6, stranger, lpA);

        vm.expectRevert(
            abi.encodeWithSelector(ComplianceRegistry.ComplianceRegistry__AddressBlocked.selector, sanctioned)
        );
        vault.withdraw(50_000e6, sanctioned, lpA);

        // The share-denominated path is the same door.
        uint256 someShares = vault.balanceOf(lpA) / 10;
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceRegistry.ComplianceRegistry__AddressBlocked.selector, sanctioned)
        );
        vault.redeem(someShares, sanctioned, lpA);
        vm.stopPrank();

        assertEq(usdc.balanceOf(sanctioned), 0, "a blocked address received USDC");
        assertEq(usdc.balanceOf(stranger), strangerBefore, "an unscreened address received USDC");
    }

    /// @notice The holder itself, and another screened LP, are paid as before.
    function test_N03_proceedsReachTheHolderOrAnotherScreenedLp() public {
        _whitelist(otherLp);

        vm.startPrank(lpA);
        vault.withdraw(50_000e6, lpA, lpA);
        vault.withdraw(30_000e6, otherLp, lpA);
        vm.stopPrank();

        assertEq(usdc.balanceOf(lpA), 50_000e6);
        assertEq(usdc.balanceOf(otherLp), 30_000e6);
    }

    /// @notice An LP whose KYC date lapsed is no longer a screened receiver for
    ///         others, yet still leaves with its own money.
    function test_N03_anLpWhoseKycLapsedStillExitsToItself() public {
        vm.prank(admin);
        compliance.setKycExpiry(lpA, uint64(block.timestamp));
        vm.warp(block.timestamp + 1);
        assertFalse(compliance.canReceive(lpA));

        uint256 before = usdc.balanceOf(lpA);
        vm.prank(lpA);
        vault.withdraw(50_000e6, lpA, lpA);
        assertEq(usdc.balanceOf(lpA), before + 50_000e6);

        // It cannot be the destination of somebody else's exit.
        vm.prank(lpB);
        vm.expectPartialRevert(ComplianceRegistry.ComplianceRegistry__KycExpired.selector);
        vault.withdraw(10_000e6, lpA, lpB);
    }

    /// @notice An approved spender changes who calls, not where the money may go.
    function test_N03_aSpenderCannotRedirectProceedsEither() public {
        uint256 shares = vault.balanceOf(lpA) / 10;
        vm.prank(lpA);
        vault.approve(lpB, shares);

        vm.startPrank(lpB);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceRegistry.ComplianceRegistry__ReceiverNotWhitelisted.selector, stranger)
        );
        vault.redeem(shares, stranger, lpA);

        // To the holder, or to the screened spender itself, it goes through.
        vault.redeem(shares / 2, lpA, lpA);
        vault.redeem(shares / 2, lpB, lpA);
        vm.stopPrank();
    }

    // --- N-03: USDC enters only from a screened address ----------------------------

    /// @notice N-03, second half: a payer that never passed KYC funds the position
    ///         of a whitelisted LP.
    function test_N03_anUnscreenedPayerCannotFundADeposit() public {
        uint256 sharesBefore = vault.balanceOf(lpA);

        vm.startPrank(stranger);
        usdc.approve(address(vault), 20_000e6);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceRegistry.ComplianceRegistry__ReceiverNotWhitelisted.selector, stranger)
        );
        vault.deposit(10_000e6, lpA);

        uint256 someShares = vault.previewDeposit(10_000e6);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceRegistry.ComplianceRegistry__ReceiverNotWhitelisted.selector, stranger)
        );
        vault.mint(someShares, lpA);
        vm.stopPrank();

        assertEq(vault.balanceOf(lpA), sharesBefore);
    }

    /// @notice A blocked payer is refused as well, whoever the receiver is.
    function test_N03_aBlockedPayerCannotFundADeposit() public {
        _fund(sanctioned, 10_000e6);
        vm.startPrank(sanctioned);
        usdc.approve(address(vault), 10_000e6);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceRegistry.ComplianceRegistry__AddressBlocked.selector, sanctioned)
        );
        vault.deposit(10_000e6, lpA);
        vm.stopPrank();
    }

    /// @notice A screened payer may fund another screened LP, and itself.
    function test_N03_aScreenedPayerFundsItselfOrAnotherScreenedLp() public {
        _whitelist(otherLp);
        _fund(otherLp, 30_000e6);

        vm.startPrank(otherLp);
        usdc.approve(address(vault), 30_000e6);
        assertGt(vault.deposit(10_000e6, otherLp), 0);
        assertGt(vault.deposit(20_000e6, lpA), 0);
        vm.stopPrank();
    }

    /// @notice A blocked LP collects nothing from the queue until it is unblocked.
    function test_N03_aBlockedLpCollectsNothingFromTheQueue() public {
        _queue(lpA, vault.balanceOf(lpA) / 6);
        vm.warp(block.timestamp + 7 days);
        _settle();

        _block(lpA, true);
        vm.prank(lpA);
        vm.expectRevert(abi.encodeWithSelector(RedemptionQueue.RQ__Blocked.selector, lpA));
        queue.claim(0);
        assertEq(usdc.balanceOf(lpA), 0);

        _block(lpA, false);
        vm.prank(lpA);
        (uint256 paid,) = queue.claim(0);
        assertApproxEqAbs(paid, LP_DEPOSIT / 6, 2);
    }

    // --- N-09 (payment): a blocked payee is not paid --------------------------------

    /// @notice A claim approved for a cedant the Sentinel blocks afterwards is not
    ///         paid while the block stands.
    function test_N09_aBlockedPayeeIsNotPaidAClaim() public {
        vm.prank(admin);
        claims.setParametricEligible(pid, true);
        vm.prank(cedant);
        uint256 id = claims.submitClaim(
            address(vault), pid, CLAIM, ClaimManager.ClaimType.PARAMETRIC, EVIDENCE, uint64(block.timestamp)
        );
        vm.warp(block.timestamp + claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
        vm.prank(committee);
        claims.approveClaim(id, CLAIM);

        _block(cedant, true);
        vm.expectRevert(abi.encodeWithSelector(ClaimManager.ClaimManager__PayeeBlocked.selector, cedant));
        claims.executeClaim(id);
        assertEq(usdc.balanceOf(cedant), 0);
        assertEq(uint8(claims.getClaim(id).status), uint8(ClaimManager.ClaimStatus.APPROVED), "still approved");

        _block(cedant, false);
        claims.executeClaim(id);
        assertEq(usdc.balanceOf(cedant), CLAIM);
    }

    // --- N-04: who gave notice is served first ---------------------------------------

    /// @notice N-04, the scenario of the review: one LP queues and waits the whole
    ///         epoch, another skips the queue and calls the vault one block before
    ///         settlement.
    function test_N04_whoGaveNoticeIsServedBeforeWhoSkipsTheQueue() public {
        _queueAll(lpA);

        // The allocator commits what it may: 700,000 USDC stay liquid.
        vm.prank(allocator);
        vault.allocateToPortfolio(pid, COVERAGE - ALLOCATION);
        vm.warp(block.timestamp + 7 days);

        // lpB never queued. Of the 700,000 liquid, 600,000 wait for the queue.
        assertEq(vault.maxWithdraw(lpB), 100_000e6, "only what the queue does not wait for");
        vm.prank(lpB);
        vm.expectRevert();
        vault.withdraw(100_000e6 + 1, lpB, lpB);
        vm.prank(lpB);
        vault.withdraw(100_000e6, lpB, lpB);

        _settle();
        (uint256 paid, uint256 sharesBack) = queue.previewClaim(0, lpA);
        assertApproxEqAbs(paid, LP_DEPOSIT, 2, "the LP who gave notice is paid in full");
        assertEq(sharesBack, 0);
    }

    /// @notice With nothing queued the buffer is open to direct exits, as before.
    function test_N04_withNothingQueued_directExitsUseTheWholeBuffer() public {
        assertEq(vault.maxWithdraw(lpA), LP_DEPOSIT);
        vm.prank(lpA);
        vault.withdraw(LP_DEPOSIT, lpA, lpA);
        assertEq(usdc.balanceOf(lpA), LP_DEPOSIT);
    }

    /// @notice A small request keeps only its own worth: the rest stays open.
    function test_N04_onlyWhatIsQueuedIsKept() public {
        uint256 sharesA = vault.balanceOf(lpA);
        _queue(lpA, sharesA / 6); // 100,000 USDC of 1,100,000 liquid

        assertEq(vault.maxWithdraw(lpB), LP_DEPOSIT, "lpB is not touched by a small request");
        assertApproxEqAbs(vault.maxWithdraw(lpA), LP_DEPOSIT - LP_DEPOSIT / 6, 2, "lpA keeps the rest of its own");
        assertApproxEqAbs(vault.maxWithdraw(address(queue)), LP_DEPOSIT / 6, 2, "the queue redeems its request");
    }

    /// @notice When the buffer is smaller than what is queued, all of it is for
    ///         the queue and a direct exit finds nothing.
    function test_N04_aShortBufferIsAllForTheQueue() public {
        _queueAll(lpA);
        _queueAll(lpB);

        _whitelist(otherLp);
        _fund(otherLp, 10_000e6);
        vm.startPrank(otherLp);
        usdc.approve(address(vault), 10_000e6);
        vault.deposit(10_000e6, otherLp);
        vm.stopPrank();

        // 1,110,000 liquid, 1,200,000 queued.
        assertEq(vault.maxWithdraw(otherLp), 0);
        assertEq(vault.maxRedeem(otherLp), 0);
    }

    /// @notice Whatever is queued and whatever a direct exit takes, the queue
    ///         never finds less than it would have found before that exit.
    function testFuzz_N04_aDirectExitNeverTakesWhatTheQueueWaitsFor(
        uint256 queuedSeed,
        uint256 lineSeed,
        uint256 directSeed
    ) public {
        _queue(lpA, bound(queuedSeed, 1, vault.balanceOf(lpA)));

        uint256 capacity = vault.underwritingCapacity();
        uint256 room = COVERAGE - ALLOCATION;
        uint256 line = bound(lineSeed, 0, capacity < room ? capacity : room);
        if (line != 0) {
            vm.prank(allocator);
            vault.allocateToPortfolio(pid, line);
        }

        uint256 forTheQueue = vault.maxWithdraw(address(queue));
        uint256 direct = bound(directSeed, 0, vault.maxWithdraw(lpB));
        if (direct != 0) {
            vm.prank(lpB);
            vault.withdraw(direct, lpB, lpB);
        }

        assertGe(vault.maxWithdraw(address(queue)) + 1, forTheQueue, "a direct exit took from the queue");
    }

    /// @notice Only governance binds a vault to its queue, and only to a queue
    ///         that is an approved venue and serves that very vault.
    function test_N04_onlyTheOwnerBindsAQueue_andOnlyItsOwn() public {
        address[4] memory others = [curator, sentinel, committee, lpA];
        for (uint256 i = 0; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectPartialRevert(ComplianceRegistry.ComplianceRegistry__UnauthorizedRole.selector);
            compliance.setExitQueue(address(vault), address(queue));
        }

        vm.startPrank(admin);
        // A queue that is not an approved venue.
        RedemptionQueue unapproved = new RedemptionQueue(address(roles), address(vault), 7 days);
        vm.expectRevert(ComplianceRegistry.ComplianceRegistry__InvalidParams.selector);
        compliance.setExitQueue(address(vault), address(unapproved));

        // An approved queue of this vault, offered to another vault.
        vm.expectRevert(ComplianceRegistry.ComplianceRegistry__InvalidParams.selector);
        compliance.setExitQueue(address(usdc), address(queue));

        vm.expectRevert(ComplianceRegistry.ComplianceRegistry__InvalidParams.selector);
        compliance.setExitQueue(address(0), address(queue));

        vm.expectEmit(true, true, false, true);
        emit ComplianceRegistry.ExitQueueSet(address(vault), address(0));
        compliance.setExitQueue(address(vault), address(0));
        assertEq(compliance.exitQueue(address(vault)), address(0));

        vm.expectEmit(true, true, false, true);
        emit ComplianceRegistry.ExitQueueSet(address(vault), address(queue));
        compliance.setExitQueue(address(vault), address(queue));
        assertEq(compliance.exitQueue(address(vault)), address(queue));
        vm.stopPrank();
    }

    /// @notice A queue the vault is not bound to takes no requests: notice given
    ///         there would earn no priority.
    function test_N04_anUnboundQueueTakesNoRequests() public {
        vm.prank(admin);
        compliance.setExitQueue(address(vault), address(0));

        uint256 shares = vault.balanceOf(lpA);
        vm.startPrank(lpA);
        vault.approve(address(queue), shares);
        vm.expectRevert(RedemptionQueue.RQ__NotBound.selector);
        queue.requestRedemption(shares);
        vm.stopPrank();

        vm.prank(admin);
        compliance.setExitQueue(address(vault), address(queue));
        vm.prank(lpA);
        queue.requestRedemption(shares);
        assertEq(vault.maxWithdraw(lpB), LP_DEPOSIT - 100_000e6, "the queue is served first again");
    }

    // --- The queue waits while the vault's exits are held -----------------------------

    /// @notice An epoch that matures while a claim awaits a decision is not settled
    ///         at zero: it waits, and those in it keep their place.
    function test_N04_settlementWaitsWhileAClaimHoldsTheExits() public {
        _queue(lpA, vault.balanceOf(lpA) / 6);
        vm.prank(cedant);
        uint256 id = claims.submitClaim(
            address(vault), pid, CLAIM, ClaimManager.ClaimType.NON_PARAMETRIC, EVIDENCE, uint64(block.timestamp)
        );
        vm.warp(block.timestamp + 7 days);

        assertTrue(queue.exitsHeld());
        vm.prank(allocator);
        vm.expectRevert(RedemptionQueue.RQ__ExitsHeld.selector);
        queue.settleEpoch();

        vm.prank(committee);
        claims.rejectClaim(id, "unfounded");
        assertFalse(queue.exitsHeld());

        _settle();
        (uint256 paid, uint256 sharesBack) = queue.previewClaim(0, lpA);
        assertApproxEqAbs(paid, LP_DEPOSIT / 6, 2);
        assertEq(sharesBack, 0);
    }

    /// @notice The same while the Sentinel holds the vault paused.
    function test_N04_settlementWaitsWhileTheVaultIsPaused() public {
        _queue(lpA, vault.balanceOf(lpA) / 6);
        vm.warp(block.timestamp + 7 days);

        vm.prank(sentinel);
        compliance.setVaultPaused(address(vault), true);
        assertTrue(queue.exitsHeld());
        vm.prank(allocator);
        vm.expectRevert(RedemptionQueue.RQ__ExitsHeld.selector);
        queue.settleEpoch();

        vm.prank(sentinel);
        compliance.setVaultPaused(address(vault), false);
        _settle();
        (uint256 paid,) = queue.previewClaim(0, lpA);
        assertApproxEqAbs(paid, LP_DEPOSIT / 6, 2);
    }
}

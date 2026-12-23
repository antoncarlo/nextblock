// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {ITreatyDesk} from "../../src/treaty/ITreatyDesk.sol";
import {TreatyDesk} from "../../src/treaty/TreatyDesk.sol";
import {VaultAllocator} from "../../src/VaultAllocator.sol";
import {TreatyBase} from "./TreatyBase.sol";

/// @title TreatyDeskTest
/// @author Anton Carlo Santoro
/// @notice The cover starts only on a full vault, everyone takes back its USDC when the
///         amount is not reached, and the capital leaves only once the treaty is closed.
contract TreatyDeskTest is TreatyBase {
    InsuranceVault internal v;
    RedemptionQueue internal q;
    uint256 internal id;
    uint256 internal pid;

    uint256 internal constant TARGET = 18_000_000e6;
    uint256 internal constant NEEDED = 20_000_000e6; // with the 10% buffer of the vault

    function setUp() public override {
        super.setUp();
        (v, q) = _treatyVault();
        (id, pid) = _open(v, TARGET, 30 days);
    }

    function _status(uint256 t) internal view returns (uint8) {
        return uint8(desk.statusOf(t));
    }

    /// @dev Full vault, line written, now one second into the cover.
    function _active() internal {
        _commit(v, lp1, 15 * M);
        _commit(v, lp2, 5 * M);
        _write(v, pid, TARGET);
        vm.warp(block.timestamp + 30 days + 1);
    }

    function _closeCover() internal {
        (,, uint64 expiry) = desk.datesOf(id);
        vm.warp(uint256(expiry) + claims.FILING_PERIOD() + 1);
    }

    // --- opening -------------------------------------------------------------

    function test_open_records_andSaysWhatIsMissing() public view {
        TreatyDesk.Treaty memory t = desk.getTreaty(id);
        assertEq(t.vault, address(v));
        assertEq(t.target, TARGET);
        assertEq(_status(id), uint8(ITreatyDesk.Status.Raising));
        assertEq(desk.raisingOf(address(v)), id);
        assertEq(desk.required(id), NEEDED, "the line plus the buffer");
        assertEq(desk.missing(id), NEEDED);
        assertEq(_status(99), uint8(ITreatyDesk.Status.None));
        assertEq(desk.required(99), 0);
    }

    function test_constructor_refusesZero() public {
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        new TreatyDesk(address(0), address(portfolios), address(allocator));
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        new TreatyDesk(address(vaultFactory), address(0), address(allocator));
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        new TreatyDesk(address(vaultFactory), address(portfolios), address(0));
    }

    function test_open_onlyCurator() public {
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__Unauthorized.selector, outsider));
        desk.open(address(v), pid, TARGET, uint64(block.timestamp + 1 days));
    }

    function test_open_refusesAVaultOfAnotherKind() public {
        uint64 inception = uint64(block.timestamp + 30 days);
        uint256 p = _portfolio(TARGET, inception, inception + uint64(YEAR));
        vm.startPrank(syndicate);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__WrongVault.selector, outsider));
        desk.open(outsider, p, TARGET, inception);
        // Not dedicated to the company.
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__WrongVault.selector, address(vaultA)));
        desk.open(address(vaultA), p, TARGET, inception);
        vm.stopPrank();
        // Not under this desk's allocator: the rules would not hold there.
        (InsuranceVault w,) = _treatyVault();
        vm.prank(admin);
        w.setVaultAllocator(keeper);
        vm.prank(syndicate);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__WrongVault.selector, address(w)));
        desk.open(address(w), p, TARGET, inception);
    }

    function test_open_refusesBadTerms() public {
        (InsuranceVault w,) = _treatyVault();
        uint64 inception = uint64(block.timestamp + 90 days);
        uint256 p = _portfolio(TARGET, inception, inception + uint64(YEAR));
        uint64[4] memory deadlines = [
            uint64(block.timestamp), uint64(block.timestamp + 61 days), inception + 1, uint64(block.timestamp + 10 days)
        ];
        uint256[4] memory targets = [TARGET, TARGET, TARGET, 0];
        vm.startPrank(syndicate);
        for (uint256 i = 0; i < 4; ++i) {
            vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
            desk.open(address(w), p, targets[i], deadlines[i]);
        }
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        desk.open(address(w), p, TARGET + 1, uint64(block.timestamp + 10 days));
        vm.stopPrank();
    }

    /// @dev A deadline after the start of the cover would let a loss come before the capital.
    function test_open_raiseEndsBeforeTheCoverStarts() public {
        (InsuranceVault w,) = _treatyVault();
        uint64 inception = uint64(block.timestamp + 5 days);
        uint256 p = _portfolio(TARGET, inception, inception + uint64(YEAR));
        vm.prank(syndicate);
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        desk.open(address(w), p, TARGET, inception + 1);
    }

    function test_open_oneRaiseAtATime() public {
        uint64 inception = uint64(block.timestamp + 30 days);
        uint256 p = _portfolio(TARGET, inception, inception + uint64(YEAR));
        vm.prank(syndicate);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__VaultBusy.selector, address(v)));
        desk.open(address(v), p, TARGET, inception);
    }

    function test_open_refusesAVaultAlreadyOnRisk() public {
        (InsuranceVault w,) = _treatyVault();
        _kycDeposit(w, lp1, 2 * M);
        uint64 inception = uint64(block.timestamp + 30 days);
        uint256 p = _portfolio(M, inception, inception + uint64(YEAR));
        _write(w, p, M);
        uint256 p2 = _portfolio(M, inception, inception + uint64(YEAR));
        vm.prank(syndicate);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__VaultBusy.selector, address(w)));
        desk.open(address(w), p2, M, inception);
        // A vault without a treaty keeps its own rules: the line can go at any time.
        _releaseLine(w, p);
    }

    function _kycDeposit(InsuranceVault w, address who, uint256 assets) internal {
        usdc.mint(who, assets);
        vm.startPrank(who);
        usdc.approve(address(w), assets);
        w.deposit(assets, who);
        vm.stopPrank();
    }

    // --- raising -------------------------------------------------------------

    function test_commit_keepsTheUsdcOutOfTheVault() public {
        _commit(v, lp1, 15 * M);
        assertEq(usdc.balanceOf(address(desk)), 15 * M);
        assertEq(v.totalAssets(), 0);
        assertEq(desk.pendingOf(address(v), lp1), 15 * M);
        assertEq(desk.missing(id), 5 * M);
        assertEq(desk.backersOf(id).length, 1);
        _commit(v, lp1, M);
        assertEq(desk.backersOf(id).length, 1, "the same backer once");
    }

    function test_commit_limits() public {
        usdc.mint(lp1, 100 * M);
        vm.startPrank(lp1);
        usdc.approve(address(desk), type(uint256).max);
        uint256 minimum = NEEDED / 32;
        vm.expectRevert(
            abi.encodeWithSelector(TreatyDesk.TreatyDesk__CommitmentOutOfRange.selector, minimum - 1, minimum, NEEDED)
        );
        desk.commit(address(v), minimum - 1);
        vm.expectRevert(
            abi.encodeWithSelector(TreatyDesk.TreatyDesk__CommitmentOutOfRange.selector, NEEDED + 1, minimum, NEEDED)
        );
        desk.commit(address(v), NEEDED + 1);
        // The last one takes whatever is left, however small.
        desk.commit(address(v), NEEDED - 1);
        desk.commit(address(v), 1);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__CommitmentOutOfRange.selector, 0, 0, 0));
        desk.commit(address(v), 0);
        vm.stopPrank();
    }

    function test_commit_onlyScreened_andOnlyWhileRaising() public {
        usdc.mint(outsider, M);
        vm.startPrank(outsider);
        usdc.approve(address(desk), M);
        vm.expectRevert();
        desk.commit(address(v), M);
        vm.stopPrank();
        vm.prank(lp1);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__WrongStatus.selector, 0, ITreatyDesk.Status.None));
        desk.commit(address(vaultA), M);
    }

    /// @notice If the amount is not reached by the deadline, everyone takes back its USDC, whole.
    function testFuzz_amountNotReached_everyoneTakesBackItsUsdc(uint256 a, uint256 b) public {
        a = bound(a, NEEDED / 32, NEEDED / 2);
        b = bound(b, NEEDED / 32, NEEDED / 2 - 1);
        _commit(v, lp1, a);
        _commit(v, lp2, b);
        // Not full: no cover, not even in part.
        uint256 prop = _propose(TARGET);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__NotFull.selector, id, NEEDED - a - b));
        allocator.executeAllocation(prop);
        // Not before the deadline.
        vm.prank(lp1);
        vm.expectRevert(
            abi.encodeWithSelector(TreatyDesk.TreatyDesk__WrongStatus.selector, id, ITreatyDesk.Status.Raising)
        );
        desk.refund(id);

        vm.warp(block.timestamp + 30 days + 1);
        assertEq(_status(id), uint8(ITreatyDesk.Status.Failed));
        assertEq(desk.raisingOf(address(v)), 0);
        vm.prank(lp1);
        desk.refund(id);
        vm.prank(lp2);
        desk.refund(id);
        assertEq(usdc.balanceOf(lp1), a);
        assertEq(usdc.balanceOf(lp2), b);
        assertEq(usdc.balanceOf(address(desk)), 0);
        assertFalse(v.underwrites(pid), "the vault never took the risk");
        vm.prank(lp1);
        vm.expectRevert(TreatyDesk.TreatyDesk__NothingToRefund.selector);
        desk.refund(id);
    }

    function _propose(uint256 amount) internal returns (uint256) {
        vm.prank(keeper);
        return allocator.proposeAllocation(address(v), pid, amount);
    }

    function test_afterAFailedRaise_theVaultCanRaiseAgain() public {
        _commit(v, lp1, M);
        vm.warp(block.timestamp + 30 days + 1);
        (uint256 again,) = _open(v, TARGET, 30 days);
        assertEq(desk.raisingOf(address(v)), again);
        // The first USDC is still there for its owner, and counts for nothing in the new raise.
        assertEq(desk.missing(again), NEEDED);
        vm.prank(lp1);
        (address where, uint256 back) = desk.refund(id);
        assertEq(where, address(v));
        assertEq(back, M);
    }

    function test_cancel_returnsTheUsdcAtOnce() public {
        _commit(v, lp1, M);
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__Unauthorized.selector, outsider));
        desk.cancel(id);
        vm.prank(syndicate);
        desk.cancel(id);
        vm.prank(lp1);
        desk.refund(id);
        assertEq(usdc.balanceOf(lp1), M);
        vm.prank(syndicate);
        vm.expectRevert(
            abi.encodeWithSelector(TreatyDesk.TreatyDesk__WrongStatus.selector, id, ITreatyDesk.Status.Failed)
        );
        desk.cancel(id);
    }

    function test_refund_notToABlockedAddress() public {
        _commit(v, lp1, M);
        vm.prank(syndicate);
        desk.cancel(id);
        vm.prank(sentinel);
        compliance.setBlocked(lp1, true);
        vm.prank(lp1);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__Unauthorized.selector, lp1));
        desk.refund(id);
    }

    // --- filling -------------------------------------------------------------

    function test_full_theLineIsWrittenAndTheBackersHoldTheShares() public {
        _commit(v, lp1, 15 * M);
        _commit(v, lp2, 5 * M);
        assertEq(desk.missing(id), 0);
        _write(v, pid, TARGET);
        assertEq(_status(id), uint8(ITreatyDesk.Status.Active));
        assertEq(desk.currentOf(address(v)), id);
        assertEq(v.portfolioAllocation(pid), TARGET);
        assertEq(v.convertToAssets(v.balanceOf(lp1)), 15 * M);
        assertEq(v.convertToAssets(v.balanceOf(lp2)), 5 * M);
        assertEq(usdc.balanceOf(address(desk)), 0);
        assertEq(desk.pendingOf(address(v), lp1), 0);
        // The capital on the line cannot leave: only the buffer can.
        assertEq(v.maxWithdraw(lp1), 2 * M);
        (,, uint64 expiry) = desk.datesOf(id);
        assertEq(desk.coverEnd(address(v), lp1), expiry);
        assertEq(desk.coverEnd(address(v), lp3), 0);
    }

    function test_line_wholeOrNothing() public {
        _commit(v, lp1, 20 * M);
        uint256 half = _propose(TARGET / 2);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__WholeLineOnly.selector, TARGET / 2, TARGET));
        allocator.executeAllocation(half);
    }

    function test_line_onlyOnThePortfolioOfTheTreaty() public {
        _commit(v, lp1, 20 * M);
        uint64 inception = uint64(block.timestamp + 30 days);
        uint256 other = _portfolio(TARGET, inception, inception + uint64(YEAR));
        vm.startPrank(keeper);
        uint256 prop = allocator.proposeAllocation(address(v), other, TARGET);
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        allocator.executeAllocation(prop);
        vm.stopPrank();
        // Nor a second line on the same vault once the first is written.
        _write(v, pid, TARGET);
        vm.startPrank(keeper);
        prop = allocator.proposeAllocation(address(v), other, M);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__WrongStatus.selector, 0, ITreatyDesk.Status.None));
        allocator.executeAllocation(prop);
        vm.stopPrank();
    }

    /// @dev One backer whose screening lapsed must not stop the others.
    function test_backerNoLongerScreened_isLeftOut_andPaidBack() public {
        _commit(v, lp1, 19 * M);
        _commit(v, lp2, M);
        vm.prank(admin);
        compliance.setKycExpiry(lp2, uint64(block.timestamp - 1));
        uint256 prop = _propose(TARGET);
        vm.prank(keeper);
        vm.expectRevert();
        allocator.executeAllocation(prop);

        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__BackerEligible.selector, lp1));
        desk.leaveOut(id, lp1);
        desk.leaveOut(id, lp2);
        assertEq(desk.missing(id), M, "its place is free");
        assertEq(desk.pendingOf(address(v), lp2), M);
        vm.prank(lp2);
        desk.refund(id);
        assertEq(usdc.balanceOf(lp2), M, "paid back though its screening lapsed");
        _commit(v, lp3, M);
        vm.prank(keeper);
        allocator.executeAllocation(prop);
        assertEq(_status(id), uint8(ITreatyDesk.Status.Active));
        assertEq(v.balanceOf(lp2), 0);
    }

    /// @dev During a pause nobody can receive shares: that is no reason to leave them out.
    function test_leaveOut_notWhileTheVaultIsPaused() public {
        _commit(v, lp1, M);
        vm.prank(sentinel);
        compliance.setVaultPaused(address(v), true);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__BackerEligible.selector, lp1));
        desk.leaveOut(id, lp1);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__BackerEligible.selector, lp3));
        desk.leaveOut(id, lp3);
    }

    function test_hooks_onlyTheAllocator() public {
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__Unauthorized.selector, address(this)));
        desk.beforeAllocation(address(v), pid, TARGET);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultAllocator.VaultAllocator__UnauthorizedRole.selector, address(this), allocator.OWNER_ROLE()
            )
        );
        allocator.setTreatyDesk(address(0));
    }

    // --- one dollar, one risk ------------------------------------------------

    function test_lineCannotBeReleasedBeforeTheTreatyIsClosed() public {
        _active();
        uint256 prop = _proposeRelease();
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__StillOpen.selector, id));
        allocator.executeAllocation(prop);
        // The cover is over, but losses can still be filed.
        (,, uint64 expiry) = desk.datesOf(id);
        vm.warp(uint256(expiry) + claims.FILING_PERIOD());
        prop = _proposeRelease();
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__StillOpen.selector, id));
        allocator.executeAllocation(prop);
        vm.warp(block.timestamp + 1);
        assertEq(_status(id), uint8(ITreatyDesk.Status.Closed));
        _releaseLine(v, pid);
        vm.startPrank(lp1);
        v.approve(address(q), type(uint256).max);
        v.redeem(v.balanceOf(lp1), lp1, lp1);
        vm.stopPrank();
        assertApproxEqAbs(usdc.balanceOf(lp1), 15 * M, 1);
    }

    function _proposeRelease() internal returns (uint256) {
        uint256 line = v.portfolioAllocation(pid);
        vm.prank(keeper);
        return allocator.proposeDeallocation(address(v), pid, line);
    }

    /// @notice Capital comes back only when the claims are closed: undecided, then unpaid.
    function test_openClaim_keepsTheTreatyOpen() public {
        _active();
        (,, uint64 expiry) = desk.datesOf(id);
        vm.warp(expiry);
        uint256 claim = _file(v, pid, 3 * M);
        vm.warp(uint256(expiry) + 60 days);
        assertEq(_status(id), uint8(ITreatyDesk.Status.Active), "undecided");
        vm.prank(committee);
        claims.approveClaim(claim, 3 * M);
        assertEq(_status(id), uint8(ITreatyDesk.Status.Active), "unpaid");
        claims.executeClaim(claim);
        assertEq(_status(id), uint8(ITreatyDesk.Status.Closed));
        assertEq(usdc.balanceOf(cedant), 3 * M);
    }

    // --- renewal -------------------------------------------------------------

    function test_renewal_needsNoticeFromTheCompany() public {
        _active();
        (,, uint64 expiry) = desk.datesOf(id);
        vm.warp(expiry - 89 days);
        vm.prank(cedant);
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        desk.requestRenewal(address(v));
        vm.warp(expiry - 30 days);
        uint64 inception = expiry + 20 days;
        uint256 p = _portfolio(TARGET, inception, inception + uint64(YEAR));
        vm.prank(syndicate);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__NoRenewalNotice.selector, id));
        desk.open(address(v), p, TARGET, inception);
    }

    function test_renewal_onlyItsCompany() public {
        _active();
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__Unauthorized.selector, outsider));
        desk.requestRenewal(address(v));
        vm.prank(cedant);
        desk.requestRenewal(address(v));
        assertTrue(desk.renewalAsked(id));
    }

    /// @dev lp1 stays with its 15 million, lp2 leaves, lp3 brings what is missing.
    function test_renewal_startsOnlyOnConfirmedCapital() public {
        _active();
        (,, uint64 expiry) = desk.datesOf(id);
        vm.warp(expiry - 90 days);
        vm.prank(cedant);
        desk.requestRenewal(address(v));
        vm.warp(expiry - 20 days);
        uint64 inception = expiry + 25 days;
        uint256 p2 = _portfolio(TARGET, inception, inception + uint64(YEAR));
        vm.prank(syndicate);
        uint256 next = desk.open(address(v), p2, TARGET, inception);

        assertEq(desk.missing(next), NEEDED, "nobody stays until it says so");
        uint256 shares = v.balanceOf(lp1);
        vm.prank(lp1);
        desk.stay(address(v), shares);
        assertEq(desk.missing(next), 5 * M);
        _commit(v, lp3, 5 * M);
        assertEq(desk.coverEnd(address(v), lp1), inception + uint64(YEAR));

        // Full, but the capital still answers for the year before.
        vm.startPrank(keeper);
        uint256 prop = allocator.proposeAllocation(address(v), p2, TARGET);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__StillOpen.selector, id));
        allocator.executeAllocation(prop);
        vm.stopPrank();

        _closeCover();
        // The old line goes first.
        vm.startPrank(keeper);
        prop = allocator.proposeAllocation(address(v), p2, TARGET);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__VaultBusy.selector, address(v)));
        allocator.executeAllocation(prop);
        vm.stopPrank();
        _releaseLine(v, pid);
        assertEq(desk.freeShares(address(v), lp1), 0, "it stays");
        assertEq(desk.freeShares(address(v), lp2), v.balanceOf(lp2), "it may go");

        _write(v, p2, TARGET);
        assertEq(uint8(desk.statusOf(next)), uint8(ITreatyDesk.Status.Active));
        assertEq(desk.currentOf(address(v)), next);
        assertApproxEqAbs(v.convertToAssets(v.balanceOf(lp3)), 5 * M, 1);
        // Who leaves can, out of what the new year does not use.
        uint256 out = v.maxWithdraw(lp2);
        assertApproxEqAbs(out, 5 * M, 1);
        vm.prank(lp2);
        v.withdraw(out, lp2, lp2);
    }

    /// @notice What a holder no longer has when the line is written does not count.
    function test_renewal_whoLeftAfterConfirmingDoesNotCount() public {
        _active();
        _closeCover();
        _releaseLine(v, pid);
        (uint256 next, uint256 p2) = _open(v, TARGET, 30 days);
        uint256 shares = v.balanceOf(lp1);
        vm.prank(lp1);
        desk.stay(address(v), shares);
        vm.prank(lp1);
        v.redeem(shares / 2, lp1, lp1);
        assertApproxEqAbs(desk.missing(next), NEEDED - 15 * M / 2, 1);
        vm.startPrank(keeper);
        uint256 prop = allocator.proposeAllocation(address(v), p2, TARGET);
        vm.expectRevert();
        allocator.executeAllocation(prop);
        vm.stopPrank();
    }

    /// @notice Capital frozen for a claim never backs the next year.
    function test_renewal_claimsOfTheOldYearAreNotCapitalOfTheNew() public {
        _active();
        uint256 claim = _file(v, pid, 6 * M);
        _approve(claim, 6 * M);
        claims.executeClaim(claim);
        _closeCover();
        _releaseLine(v, pid);
        (uint256 next,) = _open(v, TARGET, 30 days);
        uint256 shares = v.balanceOf(lp1);
        vm.prank(lp1);
        desk.stay(address(v), shares);
        // 15 of 20 million, less three quarters of the claim.
        assertApproxEqAbs(desk.missing(next), NEEDED - (15 * M - 45 * M / 10), 1);
    }

    function test_stay_limits() public {
        vm.prank(lp1);
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        desk.stay(address(v), 1); // a first year has nobody to stay
        _active();
        _closeCover();
        _releaseLine(v, pid);
        (uint256 next,) = _open(v, TARGET, 30 days);
        uint256 shares = v.balanceOf(lp1);
        vm.startPrank(lp1);
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        desk.stay(address(v), shares + 1);
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        desk.stay(address(v), shares / 1000);
        desk.stay(address(v), shares);
        desk.stay(address(v), shares / 2);
        vm.stopPrank();
        assertEq(desk.stayOf(next, lp1), shares / 2, "the last word counts");
        assertApproxEqAbs(desk.missing(next), NEEDED - 15 * M / 2, 1);
        assertEq(desk.freeShares(address(v), lp1), shares - shares / 2);
        assertEq(desk.freeShares(address(vaultA), lp1), 0);
    }

    // --- limits --------------------------------------------------------------

    function test_limits_onlyOwner_andBounded() public {
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.TreatyDesk__Unauthorized.selector, outsider));
        desk.setLimits(1 days, 1 days);
        vm.startPrank(admin);
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        desk.setLimits(0, 1 days);
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        desk.setLimits(181 days, 1 days);
        vm.expectRevert(TreatyDesk.TreatyDesk__InvalidParams.selector);
        desk.setLimits(1 days, 181 days);
        desk.setLimits(45 days, 60 days);
        vm.stopPrank();
        assertEq(desk.maxRaise(), 45 days);
        assertEq(desk.renewalNotice(), 60 days);
    }

    /// @notice The most backers a raise can have still fit in one transaction.
    function test_fill_costWithTheMostBackers() public {
        for (uint256 i = 0; i < 32; ++i) {
            address who = address(uint160(0x10000 + i));
            vm.prank(admin);
            compliance.setWhitelist(who, true);
            vm.prank(admin);
            compliance.setKycExpiry(who, uint64(block.timestamp + YEAR));
            _commit(v, who, NEEDED / 32);
        }
        assertEq(desk.missing(id), 0);
        uint256 prop = _propose(TARGET);
        vm.prank(keeper);
        uint256 before = gasleft();
        allocator.executeAllocation(prop);
        // 2^24 is the most gas one transaction may use (EIP-7825).
        assertLt(before - gasleft(), 1 << 24);
    }
}

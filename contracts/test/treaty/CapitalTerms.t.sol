// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {StrategyVault} from "../../src/strategy/StrategyVault.sol";
import {CapitalTerms} from "../../src/treaty/CapitalTerms.sol";
import {TreatyBase} from "./TreatyBase.sol";

/// @title CapitalTermsTest
/// @author Anton Carlo Santoro
/// @notice Who stays longer takes a larger part of the premium, a loss is shared by all, and
///         no treaty is left without its capital before its end.
contract CapitalTermsTest is TreatyBase {
    StrategyVault internal s;
    CapitalTerms internal terms;
    InsuranceVault internal v;
    RedemptionQueue internal q;

    function setUp() public override {
        super.setUp();
        (s, terms) = _strategyWithTerms(M);
        (v, q) = _treatyVault();
    }

    /// @dev Takes the strategy live and puts `capital` on a treaty of one year.
    function _treaty(uint256 capital) internal returns (uint256 id, uint256 pid) {
        if (s.status() == StrategyVault.Status.Funding) s.activate();
        uint256 line = capital * 9 / 10;
        (id, pid) = _open(v, line, 30 days);
        vm.prank(syndicate);
        s.allocate(address(v), capital, "");
        _write(v, pid, line);
        terms.sync(); // as the keeper does: from here on the year has its weight
    }

    /// @dev The company pays `amount`. Returns the part of the investors.
    function _payPremium(uint256 pid, uint256 amount) internal returns (uint256) {
        vm.prank(admin);
        distributor.setPortfolioVault(pid, address(v));
        usdc.mint(cedant, amount);
        vm.startPrank(cedant);
        usdc.approve(address(distributor), amount);
        distributor.receivePremium(pid, amount);
        vm.stopPrank();
        return distributor.getPremiumAccounting(pid).lpQuota;
    }

    // --- dividing the premium ------------------------------------------------

    /// @notice 10 million at any time and 40 for a year, on 3 million: 0.33 and 2.67.
    function test_premium_theExampleOfTheModel() public {
        uint256 free = _invest(terms, lp1, 10 * M, 0);
        uint256 year = _invest(terms, lp2, 40 * M, 4);
        _treaty(40 * M);
        _earn(s, 3 * M);
        assertApproxEqAbs(_worth(terms, free), 10 * M + 333_333_333_333, 1);
        assertApproxEqAbs(_worth(terms, year), 40 * M + 2_666_666_666_666, 1);
    }

    function test_premium_everyTermOnItsWeight() public {
        uint256[5] memory ids;
        for (uint8 t = 1; t < 5; ++t) {
            ids[t] = _invest(terms, lp2, 10 * M, t);
        }
        ids[0] = _invest(terms, lp1, 10 * M, 0);
        _treaty(8 * M);
        uint256 sum = 10_000 + 12_500 + 15_000 + 17_500 + 20_000;
        _earn(s, 750_000e6);
        uint256 total = 0;
        for (uint8 t = 0; t < 5; ++t) {
            uint256 gain = _worth(terms, ids[t]) - 10 * M;
            assertApproxEqAbs(gain, 750_000e6 * terms.weights(t) / sum, 2);
            total += gain;
        }
        assertApproxEqAbs(total, 750_000e6, 10);
    }

    /// @notice Until its cover starts, a 12-month deposit is paid like money without a term.
    function test_waitingDeposit_hasTheLowestWeight() public {
        uint256 free = _invest(terms, lp1, 10 * M, 0);
        uint256 year = _invest(terms, lp2, 10 * M, 4);
        _earn(s, 100_000e6);
        assertApproxEqAbs(_worth(terms, free), _worth(terms, year), 1);
        (,, bool waiting) = terms.refresh(year);
        assertTrue(waiting);
        _treaty(8 * M);
        (,, waiting) = terms.refresh(year);
        assertFalse(waiting, "the cover started");
    }

    /// @notice What the screens read: the record of a position and the buckets still open.
    function test_records_ofAPositionAndItsBucket() public {
        uint256 free = _invest(terms, lp1, 10 * M, 0);
        assertEq(terms.openBuckets().length, 0, "money without a term has no bucket");
        uint256 locked = _invest(terms, lp2, 5 * M, 1);
        uint256[] memory open = terms.openBuckets();
        assertEq(open.length, 1);
        assertEq(terms.getPosition(free).owner, lp1);
        assertEq(terms.getPosition(free).bucket, 0);
        assertEq(terms.getPosition(locked).owner, lp2);
        assertEq(terms.getPosition(locked).bucket, open[0]);
        (, uint64 unlock,) = terms.refresh(locked);
        assertEq(terms.getBucket(open[0]).unlock, unlock);
    }

    /// @notice What is distributed is what came in: the pools always add up to the strategy.
    function testFuzz_partsAddUpExactly(uint256[5] memory amounts, uint256 gain, uint256 again) public {
        for (uint8 t = 0; t < 5; ++t) {
            _invest(terms, lp1, bound(amounts[t], 1e6, 10 * M), t);
        }
        _earn(s, bound(gain, 1, 5 * M));
        terms.sync();
        _checkSum();
        _earn(s, bound(again, 1, 5 * M));
        terms.sync();
        _checkSum();
    }

    function _checkSum() internal view {
        CapitalTerms.Pool[6] memory pools = terms.pools();
        uint256 sum = 0;
        for (uint256 i = 0; i < 6; ++i) {
            sum += pools[i].value;
        }
        assertEq(sum, terms.totalValue());
        assertEq(sum, s.convertToAssets(terms.bookedShares()));
    }

    // --- losses --------------------------------------------------------------

    /// @notice A paid claim takes the same part from everyone, whatever the term.
    function test_loss_isSharedByAmount() public {
        uint256 free = _invest(terms, lp1, 10 * M, 0);
        uint256 year = _invest(terms, lp2, 40 * M, 4);
        (, uint256 pid) = _treaty(40 * M);
        vm.warp(block.timestamp + 40 days);
        uint256 claim = _file(v, pid, 10 * M);
        _approve(claim, 10 * M);
        claims.executeClaim(claim);
        assertApproxEqAbs(_worth(terms, free), 8 * M, 2);
        assertApproxEqAbs(_worth(terms, year), 32 * M, 2);
        // The loss is final: what is earned next goes by weight.
        _earn(s, 900_000e6);
        assertApproxEqAbs(_worth(terms, free), 8 * M + 100_000e6, 3);
    }

    /// @notice A reserve that comes back goes to those it was taken from, not by weight.
    function test_reserveReleased_leavesEveryoneAsBefore() public {
        uint256 free = _invest(terms, lp1, 10 * M, 0);
        uint256 year = _invest(terms, lp2, 40 * M, 4);
        (, uint256 pid) = _treaty(40 * M);
        vm.warp(block.timestamp + 40 days);
        uint256 claim = _file(v, pid, 10 * M);
        _approve(claim, 10 * M);
        assertApproxEqAbs(_worth(terms, free), 8 * M, 2);
        vm.prank(committee);
        claims.rejectClaim(claim, "not covered");
        assertApproxEqAbs(_worth(terms, free), 10 * M, 2);
        assertApproxEqAbs(_worth(terms, year), 40 * M, 2);
    }

    /// @notice With a claim undecided nobody leaves, not even who has no term.
    function test_openClaim_stopsEveryExit() public {
        uint256 free = _invest(terms, lp1, 10 * M, 0);
        _invest(terms, lp2, 40 * M, 4);
        (, uint256 pid) = _treaty(40 * M);
        vm.warp(block.timestamp + 40 days);
        uint256 claim = _file(v, pid, M);
        vm.prank(lp1);
        vm.expectRevert(abi.encodeWithSelector(CapitalTerms.CapitalTerms__CashTooLow.selector, 1e6, 0));
        terms.withdraw(free, 1e6);
        _approve(claim, M);
        claims.executeClaim(claim);
        vm.prank(lp1);
        assertEq(terms.withdraw(free, 1e6), 1e6);
    }

    // --- the rule on the dates -----------------------------------------------

    /// @notice 40 million on treaties and 10 in cash: 10 million may leave at any time, not more.
    function test_shortMoney_isAcceptedUpToTheCash() public {
        _invest(terms, lp2, 40 * M, 4);
        _invest(terms, lp1, 10 * M, 0);
        _treaty(40 * M);
        (uint256 mayLeave, uint256 available) = terms.coverageAt(uint64(block.timestamp + 200 days));
        assertEq(mayLeave, 10 * M);
        assertEq(available, 10 * M);
        // New money without a term brings its own cash: it is always covered.
        _invest(terms, lp1, 5 * M, 0);
    }

    /// @notice A treaty is refused when the money behind it may leave before its end.
    function test_treatyOnShortMoney_isRefused() public {
        _invest(terms, lp1, 30 * M, 3); // nine months
        _invest(terms, lp2, 20 * M, 4);
        s.activate();
        (, uint256 pid) = _open(v, 36 * M, 30 days);
        pid;
        (,, uint64 expiry) = desk.datesOf(desk.raisingOf(address(v)));
        vm.prank(syndicate);
        vm.expectRevert(
            abi.encodeWithSelector(CapitalTerms.CapitalTerms__TreatyUncovered.selector, expiry, 30 * M, 10 * M)
        );
        s.allocate(address(v), 40 * M, "");
        // With the 20 million that stay the year it is fine.
        vm.prank(syndicate);
        s.allocate(address(v), 20 * M, "");
    }

    /// @notice Money for nine months can back a treaty that ends sooner.
    function test_shortTreaty_onNineMonthMoney() public {
        _invest(terms, lp1, 40 * M, 3);
        _invest(terms, lp2, 10 * M, 0);
        s.activate();
        uint64 inception = uint64(block.timestamp + 10 days);
        uint256 pid = _portfolio(36 * M, inception, inception + 180 days);
        vm.prank(syndicate);
        desk.open(address(v), pid, 36 * M, inception);
        vm.prank(syndicate);
        s.allocate(address(v), 40 * M, "");
        _write(v, pid, 36 * M);
        assertEq(v.portfolioAllocation(pid), 36 * M);
    }

    /// @notice Once the premium has made the free money worth more than the cash, more of it
    ///         is refused, and money for a year is still welcome.
    function test_deposit_refusedWhenATreatyIsShort() public {
        _invest(terms, lp2, 40 * M, 4);
        _invest(terms, lp1, 10 * M, 0);
        (, uint256 pid) = _treaty(40 * M);
        _payPremium(pid, 36 * M / 10);
        vm.warp(block.timestamp + 100 days);
        usdc.mint(lp1, 2 * M);
        vm.startPrank(lp1);
        usdc.approve(address(terms), 2 * M);
        vm.expectPartialRevert(CapitalTerms.CapitalTerms__TreatyUncovered.selector);
        terms.deposit(M, 0);
        terms.deposit(M, 4);
        vm.stopPrank();
    }

    function test_twelveMonths_runFromTheCover() public {
        uint256 id = _invest(terms, lp1, 10 * M, 4);
        vm.warp(block.timestamp + 20 days);
        (uint256 treatyId,) = _treaty(8 * M);
        (,, uint64 expiry) = desk.datesOf(treatyId);
        (, uint64 unlock,) = terms.refresh(id);
        assertEq(unlock, expiry, "the lock ends with the treaty, not a year from the deposit");
        vm.warp(expiry - 1);
        vm.prank(lp1);
        vm.expectRevert(abi.encodeWithSelector(CapitalTerms.CapitalTerms__Locked.selector, id, expiry));
        terms.withdraw(id, 1);
        vm.warp(expiry);
        vm.prank(lp1);
        terms.withdraw(id, M);
        assertEq(usdc.balanceOf(lp1), M);
    }

    function test_shortTerms_unlockAfterTheirMonths() public {
        uint64[4] memory lengths = [uint64(0), 90 days, 180 days, 270 days];
        for (uint8 t = 1; t < 4; ++t) {
            uint256 id = _invest(terms, lp1, M, t);
            (, uint64 unlock,) = terms.refresh(id);
            assertGe(unlock, block.timestamp + lengths[t]);
            assertLt(unlock, block.timestamp + lengths[t] + 7 days);
        }
    }

    /// @notice A small treaty locks the oldest deposits it needs, not all those that wait.
    function test_smallTreaty_locksOnlyWhatItNeeds() public {
        uint256 first = _invest(terms, lp1, 10 * M, 4);
        vm.warp(block.timestamp + 14 days);
        uint256 second = _invest(terms, lp2, 10 * M, 4);
        (, uint64 before,) = terms.refresh(second);
        _treaty(8 * M);
        (,, bool waiting) = terms.refresh(first);
        assertFalse(waiting, "the first to come is on the treaty");
        uint64 unlock;
        (, unlock, waiting) = terms.refresh(second);
        assertTrue(waiting, "the other still waits");
        assertEq(unlock, before, "and keeps its way out");
    }

    // --- the wait ------------------------------------------------------------

    function test_wait_endsAfterSixtyDays() public {
        uint256 id = _invest(terms, lp1, 10 * M, 4);
        (, uint64 unlock,) = terms.refresh(id);
        assertLe(unlock, block.timestamp + 60 days);
        vm.warp(unlock);
        vm.prank(lp1);
        assertEq(terms.withdraw(id, type(uint256).max), 10 * M);
        assertEq(usdc.balanceOf(lp1), 10 * M);
    }

    /// @notice A raise that ends after the promised wait cannot hold the money that waits.
    function test_wait_isNotStretchedByALongerRaise() public {
        uint256 id = _invest(terms, lp1, 10 * M, 4);
        s.activate();
        (, uint64 unlock,) = terms.refresh(id);
        uint64 inception = uint64(block.timestamp + 60 days);
        assertGt(inception, unlock);
        uint256 pid = _portfolio(M, inception, inception + uint64(YEAR));
        vm.prank(syndicate);
        desk.open(address(v), pid, M, inception);
        vm.prank(syndicate);
        vm.expectRevert();
        s.allocate(address(v), M, "");
        (, uint64 still,) = terms.refresh(id);
        assertEq(still, unlock);
    }

    /// @notice The amount is not reached: the USDC comes back and the deposit waits again.
    function test_failedRaise_undoesTheLock() public {
        uint256 id = _invest(terms, lp1, 10 * M, 4);
        s.activate();
        (uint256 treatyId,) = _open(v, 18 * M, 10 days);
        vm.prank(syndicate);
        s.allocate(address(v), 8 * M, "");
        assertEq(s.totalAssets(), 10 * M, "money in a raise is worth what it is");
        assertEq(s.idleAssets(), 2 * M);
        (, uint64 locked, bool waiting) = terms.refresh(id);
        assertGt(locked, block.timestamp + 300 days);
        assertTrue(waiting, "not on the weight of the year before the cover");
        vm.warp(block.timestamp + 10 days + 1);
        assertEq(s.claimTreatyRefund(treatyId), 8 * M);
        assertEq(s.idleAssets(), 10 * M);
        assertEq(s.heldVaults().length, 0);
        (, uint64 unlock,) = terms.refresh(id);
        assertLe(unlock, 1_800_000_000 + 60 days);
        vm.warp(unlock);
        vm.prank(lp1);
        terms.withdraw(id, type(uint256).max);
        assertEq(usdc.balanceOf(lp1), 10 * M);
    }

    // --- end of the treaty ---------------------------------------------------

    function test_endOfTreaty_capitalComesBackAndGoesOnANewOne() public {
        uint256 id = _invest(terms, lp1, 10 * M, 4);
        vm.prank(lp1);
        terms.setRenewal(id, true);
        (uint256 treatyId, uint256 pid) = _treaty(8 * M);
        (,, uint64 expiry) = desk.datesOf(treatyId);
        vm.warp(expiry);
        vm.expectRevert(StrategyVault.Strategy__InvalidParams.selector);
        s.recallTreaty(address(v)); // claims can still be filed
        vm.warp(uint256(expiry) + claims.FILING_PERIOD() + 1);
        _releaseLine(v, pid);
        s.recallTreaty(address(v));
        _settleQueue(q);
        s.claimReduce(address(v));
        assertApproxEqAbs(s.idleAssets(), 10 * M, 1);
        assertEq(s.heldVaults().length, 0);

        (, uint64 unlock, bool waiting) = terms.refresh(id);
        assertTrue(waiting, "it asked to go on: it waits for the next cover");
        assertGt(unlock, block.timestamp);
        (InsuranceVault w,) = _treatyVault();
        (, uint256 p2) = _open(w, 72 * M / 10, 5 days);
        vm.prank(syndicate);
        s.allocate(address(w), 8 * M - 1e6, "");
        _commit(w, lp3, 1e6);
        _write(w, p2, 72 * M / 10);
        (,, waiting) = terms.refresh(id);
        assertFalse(waiting);
    }

    /// @notice The strategy stays in the same vault for the next year.
    function test_renewal_ofTheStrategy() public {
        uint256 id = _invest(terms, lp1, 10 * M, 4);
        vm.prank(lp1);
        terms.setRenewal(id, true);
        (uint256 treatyId, uint256 pid) = _treaty(8 * M);
        (,, uint64 expiry) = desk.datesOf(treatyId);
        vm.warp(uint256(expiry) + claims.FILING_PERIOD() + 1);
        _releaseLine(v, pid);
        (, uint256 p2) = _open(v, 7 * M, 10 days);
        uint256 shares = v.balanceOf(address(s));
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(StrategyVault.Strategy__Unauthorized.selector, outsider));
        s.stayInTreaty(address(v), shares);
        vm.startPrank(syndicate);
        vm.expectRevert(StrategyVault.Strategy__InvalidParams.selector);
        s.stayInTreaty(address(vaultA), 1);
        s.stayInTreaty(address(v), shares);
        vm.stopPrank();
        _write(v, p2, 7 * M);
        (, uint64 unlock, bool waiting) = terms.refresh(id);
        assertFalse(waiting);
        assertEq(unlock, desk.coverEnd(address(v), address(s)));
        vm.expectRevert(StrategyVault.Strategy__InvalidParams.selector);
        s.recallTreaty(address(v));
    }

    function test_endOfTerm_withoutRenewal_theMoneyHasNoTerm() public {
        uint256 id = _invest(terms, lp1, 10 * M, 1);
        uint256 other = _invest(terms, lp1, 10 * M, 1);
        vm.startPrank(lp1);
        terms.setRenewal(id, true);
        vm.expectRevert(CapitalTerms.CapitalTerms__InvalidParams.selector);
        terms.setRenewal(id, true);
        terms.setRenewal(id, false);
        terms.setRenewal(id, true);
        vm.stopPrank();
        (, uint64 unlock,) = terms.refresh(id);
        vm.warp(unlock);
        terms.sync();
        (uint256 worth, uint64 next,) = terms.refresh(id);
        assertEq(worth, 10 * M);
        assertGt(next, unlock, "three more months");
        (worth, next,) = terms.refresh(other);
        assertEq(worth, 10 * M);
        assertEq(next, 0, "free");
        vm.prank(lp1);
        vm.expectRevert(CapitalTerms.CapitalTerms__InvalidParams.selector);
        terms.setRenewal(other, true);
        vm.prank(lp1);
        terms.relock(other, 3);
        (, next,) = terms.refresh(other);
        assertGe(next, block.timestamp + 270 days);
    }

    function test_relock_limits() public {
        uint256 free = _invest(terms, lp1, M, 0);
        uint256 locked = _invest(terms, lp1, M, 2);
        vm.startPrank(lp1);
        vm.expectRevert(CapitalTerms.CapitalTerms__InvalidParams.selector);
        terms.relock(free, 0);
        vm.expectRevert(CapitalTerms.CapitalTerms__InvalidParams.selector);
        terms.relock(free, 5);
        vm.expectRevert();
        terms.relock(locked, 1);
        terms.withdraw(free, type(uint256).max);
        vm.expectRevert(CapitalTerms.CapitalTerms__InvalidParams.selector);
        terms.relock(free, 1); // empty
        vm.stopPrank();
        vm.prank(lp2);
        vm.expectRevert(abi.encodeWithSelector(CapitalTerms.CapitalTerms__Unauthorized.selector, lp2));
        terms.relock(free, 1);
    }

    /// @notice The strategy never raised its minimum: every position can leave at once.
    function test_failedFunding_freesEveryTerm() public {
        uint256 id = _invest(terms, lp1, M / 2, 3);
        uint256 year = _invest(terms, lp2, M / 4, 4);
        vm.prank(lp1);
        terms.setRenewal(id, true);
        vm.warp(block.timestamp + 31 days);
        s.expire();
        vm.prank(lp1);
        terms.withdraw(id, type(uint256).max);
        vm.prank(lp2);
        terms.withdraw(year, type(uint256).max);
        assertEq(usdc.balanceOf(lp1), M / 2);
        assertEq(usdc.balanceOf(lp2), M / 4);
    }

    // --- who may ---------------------------------------------------------------

    function test_onlyThroughTheTerms() public {
        usdc.mint(lp1, M);
        vm.startPrank(lp1);
        usdc.approve(address(s), M);
        vm.expectRevert();
        s.deposit(M, lp1);
        vm.stopPrank();
        assertEq(s.maxDeposit(lp1), 0);
        vm.startPrank(lp1);
        vm.expectRevert();
        s.requestDeposit(M, lp1);
        vm.expectRevert();
        s.mint(1e18, lp1);
        vm.stopPrank();
    }

    /// @notice Who comes in after everything was lost keeps what it puts in.
    function test_afterATotalLoss_newMoneyIsNotSharedWithTheOldShares() public {
        uint256 old = _invest(terms, lp1, 10 * M, 0);
        uint256 booked = terms.bookedShares();
        bytes4 convert = s.convertToAssets.selector;
        // A strategy left with nothing cannot be reached with real treaties: a fifth is cash.
        vm.mockCall(address(s), abi.encodeWithSelector(convert, booked), abi.encode(0));
        terms.sync();
        uint256 more = s.previewDeposit(M);
        vm.mockCall(address(s), abi.encodeWithSelector(convert, booked + more), abi.encode(M));
        uint256 fresh = _invest(terms, lp2, M, 0);
        assertEq(terms.bookedShares(), booked + more);
        assertApproxEqAbs(_worth(terms, fresh), M, 1);
        assertLe(_worth(terms, old), 1);
    }

    function test_afterATotalLoss_whatComesBackGoesByShares() public {
        uint256 a = _invest(terms, lp1, 10 * M, 0);
        uint256 b = _invest(terms, lp2, 30 * M, 3);
        vm.mockCall(address(s), abi.encodeWithSelector(s.convertToAssets.selector), abi.encode(0));
        terms.sync();
        assertEq(terms.totalValue(), 0);
        vm.clearMockedCalls();
        assertApproxEqAbs(_worth(terms, a), 10 * M, 1);
        assertApproxEqAbs(_worth(terms, b), 30 * M, 1);
    }

    /// @notice A unit of rounding left when everyone has gone does not stop who comes next.
    function test_emptyTerms_acceptNewMoney() public {
        vm.mockCall(address(s), abi.encodeWithSelector(s.convertToAssets.selector, 0), abi.encode(5));
        terms.sync();
        assertEq(terms.totalValue(), 5);
        uint256 id = _invest(terms, lp1, M, 0);
        assertApproxEqAbs(_worth(terms, id), M, 5);
    }

    function test_onlyScreened() public {
        vm.prank(outsider);
        vm.expectRevert();
        terms.deposit(M, 0);
        uint256 id = _invest(terms, lp1, M, 0);
        vm.prank(admin);
        compliance.setKycExpiry(lp1, uint64(block.timestamp - 1));
        vm.prank(lp1);
        terms.withdraw(id, M / 2); // a lapsed screening does not trap the money
        vm.prank(sentinel);
        compliance.setBlocked(lp1, true);
        vm.prank(lp1);
        vm.expectRevert(abi.encodeWithSelector(CapitalTerms.CapitalTerms__Unauthorized.selector, lp1));
        terms.withdraw(id, 1);
    }

    function test_investorLimit_countsTheMoneyHere() public {
        vm.prank(admin);
        compliance.setInvestorLimit(lp1, 2 * M);
        uint256 id = _invest(terms, lp1, 2 * M, 0);
        usdc.mint(lp1, M);
        vm.startPrank(lp1);
        usdc.approve(address(terms), M);
        vm.expectRevert(abi.encodeWithSelector(CapitalTerms.CapitalTerms__InvestorLimit.selector, 3 * M, 2 * M));
        terms.deposit(M, 0);
        terms.withdraw(id, M);
        terms.deposit(M, 0);
        vm.stopPrank();
        assertEq(terms.positionsOf(lp1).length, 2);
        assertEq(terms.getPosition(id).owner, lp1);
    }

    function test_badCalls() public {
        vm.startPrank(lp1);
        vm.expectRevert(CapitalTerms.CapitalTerms__InvalidParams.selector);
        terms.deposit(0, 0);
        vm.expectRevert(CapitalTerms.CapitalTerms__InvalidParams.selector);
        terms.deposit(M, 5);
        vm.expectRevert(abi.encodeWithSelector(CapitalTerms.CapitalTerms__Unauthorized.selector, lp1));
        terms.withdraw(1, 1);
        vm.expectRevert(abi.encodeWithSelector(CapitalTerms.CapitalTerms__Unauthorized.selector, lp1));
        terms.onCommit(address(v), 1);
        vm.stopPrank();
        vm.prank(address(0));
        vm.expectRevert(abi.encodeWithSelector(CapitalTerms.CapitalTerms__Unauthorized.selector, address(0)));
        terms.withdraw(77, 1);
        vm.expectRevert(CapitalTerms.CapitalTerms__InvalidParams.selector);
        new CapitalTerms(address(0), address(desk));
        vm.expectRevert(CapitalTerms.CapitalTerms__InvalidParams.selector);
        new CapitalTerms(address(s), address(0));
    }

    /// @notice nbST sent here from outside is nobody's: it moves no price.
    function test_sharesSentFromOutside_changeNothing() public {
        uint256 id = _invest(terms, lp1, M, 0);
        uint256 before = terms.totalValue();
        vm.prank(address(terms));
        s.transfer(treasury, 1e18);
        vm.prank(treasury);
        s.transfer(address(terms), 1e18);
        terms.sync();
        assertEq(terms.totalValue(), before);
        assertEq(_worth(terms, id), M);
    }

    // --- governance ------------------------------------------------------------

    function test_setTerms_applyFromNowOn() public {
        uint256 free = _invest(terms, lp1, 10 * M, 0);
        uint256 locked = _invest(terms, lp2, 10 * M, 3);
        _earn(s, 275_000e6); // on 1 and 1.75
        uint64[5] memory d = [uint64(0), 90 days, 180 days, 270 days, 365 days];
        uint256[5] memory w = [uint256(10_000), 10_000, 10_000, 10_000, 10_000];
        vm.prank(admin);
        terms.setTerms(d, w, 30 days);
        assertApproxEqAbs(_worth(terms, free), 10 * M + 100_000e6, 1, "divided on the weights it was earned under");
        assertApproxEqAbs(_worth(terms, locked), 10 * M + 175_000e6, 1);
        assertEq(terms.maxWait(), 30 days);
    }

    function test_setTerms_limits() public {
        uint64[5] memory d = [uint64(0), 90 days, 180 days, 270 days, 365 days];
        uint256[5] memory w = [uint256(10_000), 12_500, 15_000, 17_500, 20_000];
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(CapitalTerms.CapitalTerms__Unauthorized.selector, outsider));
        terms.setTerms(d, w, 60 days);
        vm.startPrank(admin);
        for (uint256 i = 0; i < 9; ++i) {
            uint64[5] memory d2 = [d[0], d[1], d[2], d[3], d[4]];
            uint256[5] memory w2 = [w[0], w[1], w[2], w[3], w[4]];
            uint64 wait = 60 days;
            if (i == 0) d2[0] = 1;
            if (i == 1) d2[1] = 1 days;
            if (i == 2) w2[0] = 0;
            if (i == 3) w2[4] = 50_001;
            if (i == 4) wait = 1 days;
            if (i == 5) wait = 181 days;
            if (i == 6) w2[2] = 12_000; // less for longer
            if (i == 7) d2[3] = 180 days;
            if (i == 8) d2[4] = 541 days;
            vm.expectRevert(CapitalTerms.CapitalTerms__InvalidParams.selector);
            terms.setTerms(d2, w2, wait);
        }
        vm.stopPrank();
    }

    // --- the strategy ------------------------------------------------------------

    function test_bind_once_byGovernance_beforeAnyShare() public {
        vm.startPrank(admin);
        vm.expectRevert(StrategyVault.Strategy__AlreadyBound.selector);
        s.bindTreaties(address(desk), address(terms));
        (StrategyVault plain,) = _plain();
        vm.expectRevert(StrategyVault.Strategy__InvalidParams.selector);
        plain.bindTreaties(address(0), address(0));
        vm.stopPrank();
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(StrategyVault.Strategy__Unauthorized.selector, outsider));
        plain.bindTreaties(address(desk), address(0));
        vm.expectRevert(StrategyVault.Strategy__InvalidParams.selector);
        plain.claimTreatyRefund(1);
        vm.expectRevert(StrategyVault.Strategy__InvalidParams.selector);
        plain.recallTreaty(address(v));
        _publish(plain);
        _deposit(plain, lp1, M / 5);
        vm.prank(admin);
        vm.expectRevert(StrategyVault.Strategy__AlreadyBound.selector);
        plain.bindTreaties(address(desk), address(0));
    }

    function _plain() internal returns (StrategyVault p, RedemptionQueue pq) {
        vm.stopPrank();
        (p, pq) = _create();
        vm.startPrank(admin);
    }

    function test_strategyWithTerms_buysOnlyTreaties() public {
        _invest(terms, lp1, 10 * M, 4);
        s.activate();
        vm.prank(syndicate);
        vm.expectRevert(abi.encodeWithSelector(StrategyVault.Strategy__NotRaising.selector, address(vaultA)));
        s.allocate(address(vaultA), M, "");
    }

    /// @notice A strategy without terms can back a treaty too, with one set of terms for all.
    function test_strategyWithoutTerms_backsATreaty() public {
        (StrategyVault p,) = _create();
        vm.prank(admin);
        p.bindTreaties(address(desk), address(0));
        _publish(p);
        _deposit(p, lp1, M / 5);
        p.activate();
        (, uint256 pid) = _open(v, 90_000e6, 30 days);
        vm.prank(syndicate);
        assertEq(p.allocate(address(v), 100_000e6, ""), 0);
        _write(v, pid, 90_000e6);
        assertEq(p.positionValue(address(v)), 100_000e6);
        assertEq(p.totalAssets(), M / 5);
        // And still buys ordinary vaults.
        vm.prank(syndicate);
        assertGt(p.allocate(address(vaultA), 10_000e6, ""), 0);
        vm.warp(block.timestamp + 800 days);
        _releaseLine(v, pid);
        (uint256 again,) = _open(v, 90_000e6, 30 days);
        again;
        uint256 shares = v.balanceOf(address(p));
        vm.prank(syndicate);
        p.stayInTreaty(address(v), shares);
    }

    /// @notice The premium of a real treaty, paid by the company, reaches the pools.
    function test_premiumOfATreaty_reachesTheInvestors() public {
        uint256 free = _invest(terms, lp1, 10 * M, 0);
        uint256 year = _invest(terms, lp2, 40 * M, 4);
        (uint256 treatyId, uint256 pid) = _treaty(40 * M);
        uint256 net = _payPremium(pid, 36 * M / 10);
        (,, uint64 expiry) = desk.datesOf(treatyId);
        vm.warp(expiry - 1);
        uint256 gainFree = _worth(terms, free) - 10 * M;
        uint256 gainYear = _worth(terms, year) - 40 * M;
        assertApproxEqRel(gainFree + gainYear, net, 1e12);
        assertApproxEqRel(gainYear, gainFree * 8, 1e12, "four times the money on twice the weight");
    }
}

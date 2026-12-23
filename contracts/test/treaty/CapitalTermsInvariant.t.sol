// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {ClaimManager} from "../../src/ClaimManager.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {StrategyVault} from "../../src/strategy/StrategyVault.sol";
import {CapitalTerms} from "../../src/treaty/CapitalTerms.sol";
import {ITreatyDesk} from "../../src/treaty/ITreatyDesk.sol";
import {TreatyBase} from "./TreatyBase.sol";

/// @title TermsHandler
/// @author Anton Carlo Santoro
/// @notice Years of a strategy with terms, in any order: money in and out, treaties raised,
///         filled, failed, hit by claims and closed.
contract TermsHandler is TreatyBase {
    StrategyVault public s;
    CapitalTerms public terms;

    struct Line {
        InsuranceVault v;
        RedemptionQueue q;
        uint256 treaty;
        uint256 pid;
        uint256 claim; // its id plus one, since ids start from zero
        uint256 asked;
    }

    Line[] internal lines;
    address[3] internal people;

    /// @notice USDC that came in and went out of the terms.
    uint256 public paidIn;
    uint256 public paidOut;
    /// @notice USDC of premium and gains that may have entered.
    uint256 public earned;
    /// @notice True when an update failed: it would stop every exit.
    bool public syncFailed;
    /// @notice True when a position left before its term.
    bool public leftEarly;
    /// @notice What the run reached.
    uint256 public filled;
    uint256 public claimsPaid;
    uint256 public closed;
    uint256 public withdrawals;

    function start() external {
        TreatyBase.setUp();
        (s, terms) = _strategyWithTerms(M);
        people = [lp1, lp2, treasury];
        paidIn = 5 * M;
        _invest(terms, lp1, 5 * M, 4);
        s.activate();
    }

    function lineCount() external view returns (uint256) {
        return lines.length;
    }

    function deposit(uint256 who, uint256 assets, uint8 term) external {
        address p = people[who % 3];
        assets = bound(assets, 1e6, 5 * M);
        usdc.mint(p, assets);
        vm.startPrank(p);
        usdc.approve(address(terms), assets);
        try terms.deposit(assets, term % 5) {
            paidIn += assets;
        } catch {}
        vm.stopPrank();
    }

    function withdraw(uint256 which, uint256 assets) external {
        uint256 id = _pick(which);
        address owner = terms.getPosition(id).owner;
        (uint256 worth, uint64 unlock,) = terms.refresh(id);
        assets = bound(assets, 1, worth + 1);
        vm.prank(owner);
        try terms.withdraw(id, assets) returns (uint256 paid) {
            paidOut += paid;
            withdrawals++;
            if (unlock != 0) leftEarly = true;
        } catch {}
    }

    function relock(uint256 which, uint8 term) external {
        uint256 id = _pick(which);
        address owner = terms.getPosition(id).owner;
        vm.prank(owner);
        try terms.relock(id, term % 5) {} catch {}
    }

    function setRenewal(uint256 which, bool renew) external {
        uint256 id = _pick(which);
        address owner = terms.getPosition(id).owner;
        vm.prank(owner);
        try terms.setRenewal(id, renew) {} catch {}
    }

    function openTreaty(uint256 size) external {
        if (lines.length == 6) return;
        size = bound(size, 100_000e6, 5 * M);
        (InsuranceVault v, RedemptionQueue q) = _treatyVault();
        (uint256 id, uint256 pid) = _open(v, size, 10 days);
        lines.push(Line({v: v, q: q, treaty: id, pid: pid, claim: 0, asked: 0}));
    }

    /// @dev The strategy takes what it can, another investor the rest.
    function fill(uint256 which, uint256 part) external {
        if (lines.length == 0) return;
        Line storage l = lines[which % lines.length];
        if (desk.statusOf(l.treaty) != ITreatyDesk.Status.Raising) return;
        uint256 missing = desk.missing(l.treaty);
        if (missing != 0) {
            vm.prank(syndicate);
            try s.allocate(address(l.v), bound(part, missing / 2, missing), "") {} catch {}
            _sync();
            if (part % 4 == 0) return; // a raise left to fail
            missing = desk.missing(l.treaty);
            if (missing != 0) _commit(l.v, lp3, missing);
        }
        _write(l.v, l.pid, desk.getTreaty(l.treaty).target);
        filled++;
        _sync();
    }

    function refund(uint256 which) external {
        if (lines.length == 0) return;
        try s.claimTreatyRefund(lines[which % lines.length].treaty) {} catch {}
        _sync();
    }

    function premium(uint256 which, uint256 amount) external {
        if (lines.length == 0) return;
        Line storage l = lines[which % lines.length];
        amount = bound(amount, 1e6, 500_000e6);
        vm.prank(admin);
        try distributor.setPortfolioVault(l.pid, address(l.v)) {} catch {}
        usdc.mint(cedant, amount);
        vm.startPrank(cedant);
        usdc.approve(address(distributor), amount);
        try distributor.receivePremium(l.pid, amount) {
            earned += amount;
        } catch {}
        vm.stopPrank();
    }

    function fileClaim(uint256 which, uint256 amount) external {
        if (lines.length == 0) return;
        Line storage l = lines[which % lines.length];
        if (l.claim != 0 || l.v.portfolioAllocation(l.pid) == 0) return;
        amount = bound(amount, 1e6, l.v.portfolioAllocation(l.pid) / 2);
        vm.prank(cedant);
        try claims.submitClaim(
            address(l.v), l.pid, amount, ClaimManager.ClaimType.PARAMETRIC, keccak256("loss"), uint64(block.timestamp)
        ) returns (
            uint256 id
        ) {
            l.claim = id + 1;
            l.asked = amount;
        } catch {}
        _sync();
    }

    /// @dev Reserve, then pay or refuse.
    function decide(uint256 which, bool pay) external {
        if (lines.length == 0) return;
        Line storage l = lines[which % lines.length];
        if (l.claim == 0) return;
        vm.warp(block.timestamp + claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
        vm.prank(committee);
        try claims.approveClaim(l.claim - 1, l.asked) {} catch {}
        _sync();
        if (pay) {
            try claims.executeClaim(l.claim - 1) {
                claimsPaid++;
            } catch {}
        } else {
            vm.prank(committee);
            try claims.rejectClaim(l.claim - 1, "no") {} catch {}
        }
        l.claim = 0;
        _sync();
    }

    /// @dev Ends a treaty: the line is released and the capital comes back.
    function close(uint256 which) external {
        if (lines.length == 0) return;
        Line storage l = lines[which % lines.length];
        if (desk.statusOf(l.treaty) != ITreatyDesk.Status.Closed) return;
        if (l.v.portfolioAllocation(l.pid) != 0) _releaseLine(l.v, l.pid);
        try s.recallTreaty(address(l.v)) {} catch {}
        _settleQueue(l.q);
        try s.claimReduce(address(l.v)) {
            closed++;
        } catch {}
        _sync();
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 1, 100_000e6);
        usdc.mint(address(s), amount);
        earned += amount;
        s.harvest();
    }

    function wait_(uint256 time) external {
        vm.warp(block.timestamp + bound(time, 1 hours, 60 days));
        _sync();
    }

    function _sync() internal {
        try terms.sync() {}
        catch {
            syncFailed = true;
        }
    }

    function _pick(uint256 which) internal view returns (uint256) {
        return which % terms.positionCount() + 1;
    }
}

/// @title CapitalTermsInvariantTest
/// @author Anton Carlo Santoro
/// @notice What must hold whatever the order of events.
contract CapitalTermsInvariantTest is Test {
    TermsHandler internal h;
    CapitalTerms internal terms;

    function setUp() public {
        h = new TermsHandler();
        h.start();
        terms = h.terms();
        targetContract(address(h));
        bytes4[] memory actions = new bytes4[](13);
        actions[0] = h.deposit.selector;
        actions[1] = h.withdraw.selector;
        actions[2] = h.relock.selector;
        actions[3] = h.setRenewal.selector;
        actions[4] = h.openTreaty.selector;
        actions[5] = h.fill.selector;
        actions[6] = h.refund.selector;
        actions[7] = h.premium.selector;
        actions[8] = h.fileClaim.selector;
        actions[9] = h.decide.selector;
        actions[10] = h.close.selector;
        actions[11] = h.donate.selector;
        actions[12] = h.wait_.selector;
        targetSelector(FuzzSelector({addr: address(h), selectors: actions}));
    }

    /// @notice The pools are always worth, to the unit, what the strategy says the money is
    ///         worth: every gain and every loss is given to somebody, whole.
    /// forge-config: default.invariant.runs = 40
    /// forge-config: default.invariant.depth = 80
    function invariant_everythingIsDivided() public {
        terms.sync();
        CapitalTerms.Pool[6] memory pools = terms.pools();
        uint256 sum = 0;
        for (uint256 i = 0; i < 6; ++i) {
            sum += pools[i].value;
        }
        assertEq(sum, terms.totalValue());
        assertEq(sum, h.s().convertToAssets(terms.bookedShares()));

        // The positions are worth the pools, less the rounding of each step, never more.
        uint256 owed = 0;
        uint256 n = terms.positionCount();
        for (uint256 id = 1; id <= n; ++id) {
            (uint256 worth,,) = terms.refresh(id);
            owed += worth;
        }
        assertLe(owed, sum, "never more than there is");
        assertApproxEqAbs(owed, sum, 1_000 + n * 100, "nothing is left to nobody");
        assertLe(terms.bookedShares(), h.s().balanceOf(address(terms)));
        assertFalse(h.syncFailed(), "an update always goes through");
        assertFalse(h.leftEarly(), "nobody leaves before its term");
        assertLe(h.paidOut(), h.paidIn() + h.earned(), "nothing from nothing");
    }

    /// @notice The handler reaches the states the invariant speaks about.
    function test_handlerReachesAWholeTreaty() public {
        h.openTreaty(3_000_000e6);
        h.fill(0, 4_000_001e6 + 1);
        assertEq(h.filled(), 1);
        h.wait_(20 days);
        h.premium(0, 300_000e6);
        h.wait_(30 days);
        h.fileClaim(0, 100_000e6);
        h.decide(0, true);
        assertEq(h.claimsPaid(), 1);
        for (uint256 i = 0; i < 7; ++i) {
            h.wait_(60 days);
        }
        h.close(0);
        assertEq(h.closed(), 1);
        h.withdraw(0, 1e6);
        assertEq(h.withdrawals(), 1);
        assertGt(terms.totalValue(), 0);
        invariant_everythingIsDivided();
    }
}

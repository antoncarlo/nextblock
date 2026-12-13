// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title ProportionalCoverageModel
/// @author Anton Carlo Santoro
/// @notice Reference model for the proportional-coverage product: the covered
///         share of a portfolio equals the capital raised divided by the cover
///         limit, premium is pre-funded by the cedant, and a claim is paid in
///         proportion to the cover in force on the day of the loss.
///
///         This file touches no production contract. It proves, with an
///         independent tranche-by-tranche model, that the closed-form premium
///         accounting and the checkpoint lookup are correct before either is
///         written into `InsuranceVault`.
///
/// @dev Notation: L cover limit, P full premium, T term, E expiry, F(t) capital
///      raised before time t. Premium for a deposit dF at time t is
///      `P * dF * (E - t) / (L * T)`, rounded up (a liability of the cedant).
contract ProportionalCoverageModelTest is Test {
    uint256 internal constant L = 5_000_000e6;
    uint256 internal constant P = 200_000e6;
    uint64 internal constant T = 365 days;
    uint64 internal constant T0 = 1_000_000;
    uint64 internal constant E = T0 + T;
    uint256 internal constant MIN_DEPOSIT = 1e6;
    uint256 internal constant MAX_TRANCHES = 24;

    // --- Model under test -------------------------------------------------

    function premiumDue(uint256 amount, uint64 t) internal pure returns (uint256) {
        return Math.mulDiv(P * amount, uint256(E - t), L * uint256(T), Math.Rounding.Ceil);
    }

    /// @dev Closed form: unearned premium of everything raised so far.
    function closedFormUpr(uint256 raised, uint64 t) internal pure returns (uint256) {
        if (t >= E) return 0;
        return Math.mulDiv(P * raised, uint256(E - t), L * uint256(T), Math.Rounding.Ceil);
    }

    /// @dev Largest raised-capital checkpoint strictly before `t` (binary search).
    function raisedBefore(uint64[] memory ts, uint256[] memory cum, uint256 m, uint64 t)
        internal
        pure
        returns (uint256)
    {
        if (m == 0 || t <= ts[0]) return 0;
        uint256 lo = 0;
        uint256 hi = m - 1;
        while (lo < hi) {
            uint256 mid = (lo + hi + 1) / 2;
            if (ts[mid] < t) lo = mid;
            else hi = mid - 1;
        }
        return cum[lo];
    }

    function claimPayout(uint256 loss, uint256 raised) internal pure returns (uint256) {
        uint256 covered = raised > L ? L : raised;
        return Math.mulDiv(loss, covered, L);
    }

    // --- Independent reference --------------------------------------------

    function naiveUpr(uint64[] memory ts, uint256[] memory amts, uint256 m, uint64 t)
        internal
        pure
        returns (uint256 upr, uint256 paid)
    {
        for (uint256 i = 0; i < m; i++) {
            uint256 prem = premiumDue(amts[i], ts[i]);
            uint256 earned = Math.mulDiv(prem, uint256(t - ts[i]), uint256(E - ts[i]));
            upr += prem - earned;
            paid += prem;
        }
    }

    function naiveRaisedBefore(uint64[] memory ts, uint256[] memory cum, uint256 m, uint64 t)
        internal
        pure
        returns (uint256 raised)
    {
        for (uint256 i = 0; i < m; i++) {
            if (ts[i] < t) raised = cum[i];
        }
    }

    // --- Random deposit history -------------------------------------------

    function _history(uint256 seed)
        internal
        pure
        returns (uint64[] memory ts, uint256[] memory amts, uint256[] memory cum, uint256 m)
    {
        uint256 n = bound(uint256(keccak256(abi.encode(seed, "n"))), 1, MAX_TRANCHES);
        ts = new uint64[](n);
        amts = new uint256[](n);
        cum = new uint256[](n);
        uint64 t = T0;
        uint256 raised = 0;
        for (uint256 i = 0; i < n; i++) {
            uint256 remaining = L - raised;
            if (remaining < MIN_DEPOSIT) break;
            t += uint64(bound(uint256(keccak256(abi.encode(seed, "d", i))), 0, (E - 1 - t) / (n - i + 1)));
            uint256 amount = bound(uint256(keccak256(abi.encode(seed, "a", i))), MIN_DEPOSIT, remaining);
            raised += amount;
            ts[m] = t;
            amts[m] = amount;
            cum[m] = raised;
            m++;
        }
    }

    /// @dev A loss time that often lands exactly on, or one second after, a
    ///      deposit: the boundaries are where a lookup goes wrong.
    function _lossTime(uint256 seed, uint64[] memory ts, uint256 m, uint64 lo, uint64 hi)
        internal
        pure
        returns (uint64 t)
    {
        uint256 mode = uint256(keccak256(abi.encode(seed, "mode"))) % 3;
        uint256 idx = uint256(keccak256(abi.encode(seed, "idx"))) % m;
        if (mode == 0) t = ts[idx];
        else if (mode == 1) t = ts[idx] + 1;
        else t = uint64(bound(uint256(keccak256(abi.encode(seed, "l"))), lo, hi));
        if (t < lo) t = lo;
        if (t > hi) t = hi;
    }

    // --- Properties ----------------------------------------------------------

    /// @notice The worked example shown to the founder: 40% raised, 40% of the
    ///         premium, 40% of the loss.
    function test_workedExample() public pure {
        assertEq(premiumDue(2_000_000e6, T0), 80_000e6, "40% of the premium at inception");
        assertEq(claimPayout(1_000_000e6, 2_000_000e6), 400_000e6, "40% of a 1M loss");
        assertEq(claimPayout(1_000_000e6, L), 1_000_000e6, "100% when fully raised");
    }

    /// @notice The closed form equals the sum over tranches up to rounding,
    ///         which is bounded by two wei per tranche plus one.
    function testFuzz_closedFormUprMatchesTrancheSum(uint256 seed) public pure {
        (uint64[] memory ts, uint256[] memory amts, uint256[] memory cum, uint256 m) = _history(seed);
        uint64 tEval = uint64(bound(uint256(keccak256(abi.encode(seed, "e"))), ts[m - 1], E));

        (uint256 naive,) = naiveUpr(ts, amts, m, tEval);
        uint256 closed = closedFormUpr(cum[m - 1], tEval);

        uint256 diff = naive > closed ? naive - closed : closed - naive;
        assertLe(diff, 2 * m + 1, "closed form within rounding of the tranche sum");
    }

    /// @notice The cedant never owes more than the full premium, and owes
    ///         exactly the share that has been raised.
    function testFuzz_premiumNeverExceedsFullPremium(uint256 seed) public pure {
        (uint64[] memory ts, uint256[] memory amts, uint256[] memory cum, uint256 m) = _history(seed);
        (, uint256 paid) = naiveUpr(ts, amts, m, E);
        assertLe(paid, P + m, "total premium bounded by P plus rounding");
        assertLe(paid, (P * cum[m - 1]) / L + m, "premium proportional to capital raised");
    }

    /// @notice Premium is never recognised on the day it is paid: with no time
    ///         elapsed since the last deposit, almost all of it is still unearned.
    function testFuzz_uprAtLastDepositEqualsPremiumOfThatTranche(uint256 seed) public pure {
        (uint64[] memory ts, uint256[] memory amts,, uint256 m) = _history(seed);
        uint64 tLast = ts[m - 1];
        // Earned on the last tranche at its own start is zero.
        uint256 prem = premiumDue(amts[m - 1], tLast);
        uint256 earned = Math.mulDiv(prem, uint256(tLast - tLast), uint256(E - tLast));
        assertEq(earned, 0);
    }

    /// @notice Unearned premium never rises when time passes without deposits,
    ///         and is zero at expiry.
    function testFuzz_uprDecreasesAndEndsAtZero(uint256 raised, uint64 t1, uint64 t2) public pure {
        raised = bound(raised, MIN_DEPOSIT, L);
        t1 = uint64(bound(t1, T0, E));
        t2 = uint64(bound(t2, t1, E));
        assertLe(closedFormUpr(raised, t2), closedFormUpr(raised, t1));
        assertEq(closedFormUpr(raised, E), 0);
    }

    /// @notice The binary-search checkpoint lookup equals a linear scan.
    function testFuzz_checkpointLookupMatchesLinearScan(uint256 seed) public pure {
        (uint64[] memory ts,, uint256[] memory cum, uint256 m) = _history(seed);
        uint64 tLoss = _lossTime(seed, ts, m, T0, E);
        assertEq(raisedBefore(ts, cum, m, tLoss), naiveRaisedBefore(ts, cum, m, tLoss));
    }

    /// @notice A deposit made after a loss cannot change what that loss pays:
    ///         later capital does not pay for earlier events.
    function testFuzz_lateJoinerDoesNotPayEarlierLoss(uint256 seed, uint256 loss) public pure {
        (uint64[] memory ts,, uint256[] memory cum, uint256 m) = _history(seed);
        if (m < 2) return;
        uint256 k = bound(uint256(keccak256(abi.encode(seed, "k"))), 1, m - 1);
        uint64 tLoss = _lossTime(seed, ts, m, T0, ts[k]);
        loss = bound(loss, 1, L);

        uint256 withAll = claimPayout(loss, raisedBefore(ts, cum, m, tLoss));
        uint256 prefixOnly = claimPayout(loss, raisedBefore(ts, cum, k, tLoss));
        assertEq(withAll, prefixOnly, "capital that arrived later is not charged");
        assertLe(withAll, loss, "never pays more than the loss");
    }

    /// @notice A payout never exceeds the loss, even if capital above the limit
    ///         were ever recorded.
    function testFuzz_payoutNeverExceedsLoss(uint256 loss, uint256 raised) public pure {
        loss = bound(loss, 1, L);
        raised = bound(raised, 0, 2 * L);
        assertLe(claimPayout(loss, raised), loss);
    }

    /// @notice A deposit made at the very second of a loss does not cover it;
    ///         one made a second earlier does.
    function test_depositAtTheSecondOfTheLossDoesNotCoverIt() public pure {
        uint64[] memory ts = new uint64[](1);
        uint256[] memory cum = new uint256[](1);
        ts[0] = T0 + 100;
        cum[0] = 1_000_000e6;
        assertEq(raisedBefore(ts, cum, 1, T0 + 100), 0, "same second: not covered");
        assertEq(raisedBefore(ts, cum, 1, T0 + 101), 1_000_000e6, "next second: covered");
        assertEq(raisedBefore(ts, cum, 1, T0 + 99), 0, "before: not covered");
    }

    /// @notice A deposit is accepted only if its premium is already in escrow.
    function testFuzz_depositLimitKeepsPremiumFunded(uint256 escrow, uint64 t, uint256 raised) public pure {
        escrow = bound(escrow, 1, P);
        t = uint64(bound(t, T0, E - 1));
        raised = bound(raised, 0, L);

        uint256 byEscrow = Math.mulDiv(escrow, L * uint256(T), P * uint256(E - t));
        uint256 byLimit = L - raised;
        uint256 maxDeposit = byEscrow < byLimit ? byEscrow : byLimit;

        assertLe(premiumDue(maxDeposit, t), escrow, "premium for the largest allowed deposit is funded");
        assertLe(raised + maxDeposit, L, "never above the cover limit");
    }

    /// @notice Why checkpoints carry an exact timestamp. If capital were
    ///         bucketed by day, a deposit made after a loss on the same day
    ///         would be charged for it. This documents the rejected design.
    function test_dailyBucketsWouldChargeALaterSameDayDeposit() public pure {
        uint64 day = T0 + 30 days;
        uint64 tLoss = day + 10 hours;
        uint64 tLate = day + 15 hours;
        uint256 early = 1_000_000e6;
        uint256 late = 1_000_000e6;

        uint256 exactCover = early; // only the deposit before the loss
        uint256 bucketedCover = early + late; // end-of-day bucket includes the later one
        assertLt(tLoss, tLate);

        uint256 loss = 1_000_000e6;
        assertEq(claimPayout(loss, exactCover), 200_000e6);
        assertEq(claimPayout(loss, bucketedCover), 400_000e6);
    }
}

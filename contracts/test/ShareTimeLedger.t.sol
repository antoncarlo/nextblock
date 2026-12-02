// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";

/// @title ShareTimeLedgerTest
/// @author Anton Carlo Santoro
/// @notice The arithmetic of the ledger, on its own.
///
///         The ledger keeps records per caller, and whoever calls the hook is the
///         vault of those records. Here the test contract is that caller: it
///         reports mints, burns and transfers exactly as a vault's hook does, so
///         the numbers can be driven to places a vault would take long to reach.
///         The ledger behind a real vault is in ShareTimeLedgerVault.t.sol.
///
///         The reference used by the fuzz tests is written here, independently:
///         for every stretch of time between two movements, a holder is owed
///         its shares, times the seconds, over the shares counted.
contract ShareTimeLedgerTest is Test {
    ShareTimeLedger internal ledger;

    address internal anna = makeAddr("anna");
    address internal bruno = makeAddr("bruno");
    address internal carla = makeAddr("carla");
    address internal dario = makeAddr("dario");

    uint256 internal constant SHARE = 1e18;
    /// @dev Written out, not read from the ledger: the reference is independent of it.
    uint256 internal constant SCALE = 1e48;
    uint256 internal start;
    uint256 internal unit;

    function setUp() public {
        ledger = new ShareTimeLedger();
        assertEq(ledger.SCALE(), SCALE);
        vm.warp(1_800_000_000);
        start = block.timestamp;
        unit = ledger.FRACTION_UNIT();
    }

    // --- The example the rule is judged by --------------------------------------------

    /// @notice Twelve months of cover. Anna holds 100 shares all year, Bruno 100
    ///         until the end of June, Carla 100 from October. 120,000 divided by
    ///         shares and time: Anna 75,000, Bruno 30,000, Carla 15,000.
    function test_annaBrunoCarla() public {
        _mint(anna, 100 * SHARE);
        _mint(bruno, 100 * SHARE);
        skip(180 days);
        _burn(bruno, 100 * SHARE);
        skip(90 days);
        _mint(carla, 100 * SHARE);
        skip(90 days);

        uint256 end = start + 360 days;
        assertEq(ledger.liveTimeBetween(address(this), start, end), 360 days);
        assertEq(_part(anna, start, end, 120_000e6), 75_000e6, "anna");
        assertEq(_part(bruno, start, end, 120_000e6), 30_000e6, "bruno");
        assertEq(_part(carla, start, end, 120_000e6), 15_000e6, "carla");

        // It does not matter when the question is asked: three months later
        // the answer about that year is the same.
        skip(90 days);
        assertEq(_part(anna, start, end, 120_000e6), 75_000e6, "anna, asked later");
        assertEq(_part(bruno, start, end, 120_000e6), 30_000e6, "bruno, asked later");
        assertEq(_part(carla, start, end, 120_000e6), 15_000e6, "carla, asked later");
    }

    // --- What the ledger says of the past ---------------------------------------------

    function test_beforeTheFirstShareNothingIsAnybodys() public {
        skip(10 days);
        _mint(anna, SHARE);
        skip(10 days);

        assertEq(ledger.liveTimeAt(address(this), start), 0);
        assertEq(ledger.liveTimeAt(address(this), start + 10 days), 0);
        assertEq(ledger.creditAt(address(this), anna, start + 5 days), 0);
        assertEq(ledger.liveTimeBetween(address(this), start, block.timestamp), 10 days, "only since the first share");
        assertEq(ledger.creditBetween(address(this), anna, start, block.timestamp), 10 days * unit);
        assertEq(ledger.creditAt(address(this), bruno, block.timestamp), 0, "an address that never held");
    }

    /// @notice Time during which no share was counted is nobody's: it is not live.
    function test_timeWithNoSharesIsNobodys() public {
        _mint(anna, SHARE);
        skip(10 days);
        _burn(anna, SHARE);
        skip(5 days);
        _mint(bruno, SHARE);
        skip(10 days);

        assertEq(ledger.liveTimeBetween(address(this), start, block.timestamp), 20 days);
        assertEq(ledger.liveTimeBetween(address(this), start + 10 days, start + 15 days), 0, "the empty stretch");
        assertEq(_part(anna, start + 10 days, start + 15 days, 1_000e6), 0, "nothing to divide there");
        assertEq(_part(anna, start, block.timestamp, 1_000e6), 500e6);
        assertEq(_part(bruno, start, block.timestamp, 1_000e6), 500e6);
    }

    /// @notice A past instant that falls between two movements is read off the
    ///         straight line from the movement before it.
    function test_anInstantBetweenTwoMovements() public {
        _mint(anna, 100 * SHARE);
        skip(10 days);
        _mint(bruno, 100 * SHARE);
        skip(10 days);

        assertEq(ledger.creditAt(address(this), anna, start + 5 days), 5 days * unit, "alone for five days");
        assertEq(ledger.creditAt(address(this), anna, start + 15 days), (10 days + 5 days / 2) * unit);
        assertEq(ledger.creditAt(address(this), bruno, start + 15 days), (5 days / 2) * unit);
        assertEq(ledger.liveTimeAt(address(this), start + 15 days), 15 days);
        assertEq(
            ledger.creditBetween(address(this), anna, start + 5 days, start + 15 days), (5 days + 5 days / 2) * unit
        );
    }

    /// @notice A transfer moves the shares from now on. What each had gathered stays its own.
    function test_aTransferMovesTheSharesNotThePast() public {
        _mint(anna, 100 * SHARE);
        skip(30 days);
        _transfer(anna, bruno, 100 * SHARE);
        skip(30 days);

        assertEq(_part(anna, start, block.timestamp, 600e6), 300e6);
        assertEq(_part(bruno, start, block.timestamp, 600e6), 300e6);
        assertEq(_part(anna, start + 30 days, block.timestamp, 600e6), 0, "nothing after the transfer");
        assertEq(ledger.countedSharesOf(address(this), anna), 0);
        assertEq(ledger.countedSharesOf(address(this), bruno), 100 * SHARE);
        assertEq(ledger.countedSupply(address(this)), 100 * SHARE);
    }

    function test_aTransferToOneselfChangesNothing() public {
        _mint(anna, 100 * SHARE);
        skip(1 days);
        _transfer(anna, anna, 40 * SHARE);
        skip(1 days);

        assertEq(ledger.countedSharesOf(address(this), anna), 100 * SHARE);
        assertEq(ledger.countedSupply(address(this)), 100 * SHARE);
        assertEq(ledger.creditAt(address(this), anna, block.timestamp), 2 days * unit);
    }

    /// @notice Two movements in the same second leave one point, the last.
    function test_movementsInTheSameSecondOverwriteThePoint() public {
        _mint(anna, 100 * SHARE);
        _mint(anna, 50 * SHARE);
        _mint(bruno, 150 * SHARE);
        assertEq(ledger.vaultPointCount(address(this)), 1);
        assertEq(ledger.holderPointCount(address(this), anna), 1);
        assertEq(ledger.countedSharesOf(address(this), anna), 150 * SHARE);

        skip(1);
        _burn(anna, 150 * SHARE);
        assertEq(ledger.vaultPointCount(address(this)), 2);
        assertEq(ledger.holderPointCount(address(this), anna), 2);
        // The second in which both held is divided between them.
        assertApproxEqAbs(ledger.creditAt(address(this), anna, block.timestamp), unit / 2, 1);
        assertApproxEqAbs(ledger.creditAt(address(this), bruno, block.timestamp), unit / 2, 1);
    }

    /// @notice Records are kept per caller: another caller's movements are another vault's.
    function test_recordsAreKeptPerCaller() public {
        _mint(anna, 100 * SHARE);
        vm.prank(dario);
        ledger.onShareUpdate(address(0), anna, 900 * SHARE);
        skip(1 days);

        assertEq(ledger.countedSupply(address(this)), 100 * SHARE);
        assertEq(ledger.countedSupply(dario), 900 * SHARE);
        assertEq(ledger.countedSharesOf(address(this), anna), 100 * SHARE);
        assertEq(ledger.creditAt(address(this), anna, block.timestamp), 1 days * unit);
    }

    // --- What it refuses --------------------------------------------------------------

    function test_anInstantThatHasNotHappenedIsRefused() public {
        _mint(anna, SHARE);
        uint256 nowTime = block.timestamp;
        vm.expectRevert(
            abi.encodeWithSelector(ShareTimeLedger.ShareTimeLedger__TimeInFuture.selector, nowTime + 1, nowTime)
        );
        ledger.liveTimeAt(address(this), nowTime + 1);
        vm.expectRevert(
            abi.encodeWithSelector(ShareTimeLedger.ShareTimeLedger__TimeInFuture.selector, nowTime + 1, nowTime)
        );
        ledger.creditAt(address(this), anna, nowTime + 1);
    }

    function test_anIntervalThatEndsBeforeItStartsIsRefused() public {
        _mint(anna, SHARE);
        skip(2 days);
        uint256 from = start + 1 days;
        vm.expectRevert(abi.encodeWithSelector(ShareTimeLedger.ShareTimeLedger__InvalidInterval.selector, from, start));
        ledger.liveTimeBetween(address(this), from, start);
        vm.expectRevert(abi.encodeWithSelector(ShareTimeLedger.ShareTimeLedger__InvalidInterval.selector, from, start));
        ledger.creditBetween(address(this), anna, from, start);
        vm.expectRevert(abi.encodeWithSelector(ShareTimeLedger.ShareTimeLedger__InvalidInterval.selector, from, start));
        ledger.shareOf(address(this), anna, from, start, 1e6);
    }

    /// @notice The stated bound of a holder's point: beyond 2^104 share units
    ///         (twenty thousand billion whole shares) the movement is refused
    ///         rather than recorded wrong.
    function test_moreSharesThanAPointHoldsAreRefused() public {
        uint256 tooMany = uint256(type(uint104).max) + 1;
        vm.expectRevert(abi.encodeWithSelector(SafeCast.SafeCastOverflowedUintDowncast.selector, 104, tooMany));
        ledger.onShareUpdate(address(0), anna, tooMany);

        _mint(anna, type(uint104).max);
        assertEq(ledger.countedSharesOf(address(this), anna), type(uint104).max);
    }

    // --- The cost of the hook ---------------------------------------------------------

    /// @notice The hook reads the last point and writes the next. Its cost is the
    ///         same after six hundred movements as after six.
    function test_theCostOfAMovementDoesNotGrowWithTheHistory() public {
        for (uint256 i = 0; i < 6; i++) {
            skip(1 hours);
            _mint(anna, SHARE);
            _transfer(anna, bruno, SHARE / 2);
        }
        skip(1 hours);
        uint256 early = _gasOfTransfer(anna, bruno, SHARE / 4);

        for (uint256 i = 0; i < 600; i++) {
            skip(1 hours);
            _mint(anna, SHARE);
            _transfer(anna, bruno, SHARE / 2);
        }
        skip(1 hours);
        uint256 late = _gasOfTransfer(anna, bruno, SHARE / 4);

        assertGt(ledger.vaultPointCount(address(this)), 600);
        assertApproxEqAbs(late, early, 200, "a movement costs what it cost at the start");
        emit log_named_uint("gas of one transfer through the hook, long history", late);
    }

    // --- Against an independent reference ---------------------------------------------

    struct Reference {
        uint256[4] balance;
        uint256[4] owed; // in rate-units: shares * seconds * SCALE / counted
        uint256 supply;
        uint256 live;
        uint256 stretches;
        uint256 largest;
    }

    struct Snapshot {
        uint256 time;
        uint256[4] credit;
        uint256 live;
    }

    Reference internal ref;
    Snapshot[] internal snapshots;

    /// @notice A random run of mints, burns, transfers and waits. What the ledger
    ///         says at the end is the reference, short of it by rounding only
    ///         and never above it; the parts add up to no more than the whole;
    ///         and every answer it gave along the way is still the answer.
    function testFuzz_agreesWithTheReference(uint256 seed, uint8 steps) public {
        address[4] memory who = [anna, bruno, carla, dario];
        uint256 n = bound(steps, 1, 40);

        for (uint256 i = 0; i < n; i++) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            _refWait(bound(seed >> 8, 0, 45 days));
            uint256 action = seed % 4;
            uint256 a = (seed >> 40) % 4;
            uint256 b = (seed >> 48) % 4;
            if (action == 0 || ref.supply == 0) {
                uint256 amount = bound(seed >> 64, 1, 1_000_000 * SHARE);
                _mint(who[a], amount);
                ref.balance[a] += amount;
                ref.supply += amount;
                if (ref.balance[a] > ref.largest) ref.largest = ref.balance[a];
            } else if (action == 1 && ref.balance[a] != 0) {
                uint256 amount = bound(seed >> 64, 1, ref.balance[a]);
                _burn(who[a], amount);
                ref.balance[a] -= amount;
                ref.supply -= amount;
            } else if (action == 2 && ref.balance[a] != 0) {
                uint256 amount = bound(seed >> 64, 1, ref.balance[a]);
                _transfer(who[a], who[b], amount);
                ref.balance[a] -= amount;
                ref.balance[b] += amount;
                if (ref.balance[b] > ref.largest) ref.largest = ref.balance[b];
            }
            _snapshot(who);
        }
        _refWait(bound(seed >> 100, 1, 45 days));

        uint256 scale = ledger.SCALE();
        uint256 creditUnit = ledger.CREDIT_UNIT();
        uint256 total;
        for (uint256 k = 0; k < 4; k++) {
            assertEq(ledger.countedSharesOf(address(this), who[k]), ref.balance[k], "shares");
            uint256 credit = ledger.creditAt(address(this), who[k], block.timestamp);
            total += credit;
            uint256 got = credit * creditUnit;
            assertLe(got, ref.owed[k], "never more than the reference");
            // Each stretch loses under one rate-unit per share, each point under one credit.
            assertLe(ref.owed[k] - got, (ref.stretches + 1) * (ref.largest + creditUnit), "short by rounding only");
        }
        assertEq(ledger.countedSupply(address(this)), ref.supply, "supply");
        assertEq(ledger.liveTimeAt(address(this), block.timestamp), ref.live, "live time");
        assertLe(total, ref.live * unit, "the parts never exceed the whole");
        assertLe(ref.live * scale - total * creditUnit, 4 * (ref.stretches + 1) * (ref.largest + creditUnit));

        for (uint256 s = 0; s < snapshots.length; s++) {
            Snapshot memory snap = snapshots[s];
            assertEq(ledger.liveTimeAt(address(this), snap.time), snap.live, "the past does not change: live");
            for (uint256 k = 0; k < 4; k++) {
                assertEq(ledger.creditAt(address(this), who[k], snap.time), snap.credit[k], "the past does not change");
            }
        }
    }

    /// @notice From one share unit to 10^30, from one second to ten years: a
    ///         lone holder is owed the whole, and receives it short of dust.
    function testFuzz_aLoneHolderIsOwedTheWhole(uint256 shares, uint256 elapsed, uint256 amount) public {
        shares = bound(shares, 1, 1e30);
        elapsed = bound(elapsed, 1, 3650 days);
        amount = bound(amount, 1, 1e18);

        _mint(anna, shares);
        skip(elapsed);

        assertEq(ledger.liveTimeBetween(address(this), start, block.timestamp), elapsed);
        uint256 part = _part(anna, start, block.timestamp, amount);
        assertLe(part, amount);
        // Of each second, at most one part in 10^18 is lost to rounding.
        assertLe(amount - part, 3, "short of dust only");
    }

    /// @notice Two holders at any sizes: together never more than the amount,
    ///         and each in proportion to its shares.
    function testFuzz_twoHoldersNeverTakeMoreThanTheWhole(uint256 a, uint256 b, uint256 elapsed, uint256 amount)
        public
    {
        a = bound(a, 1, 1e30);
        b = bound(b, 1, 1e30);
        elapsed = bound(elapsed, 1, 3650 days);
        amount = bound(amount, 1, 1e18);

        _mint(anna, a);
        _mint(bruno, b);
        skip(elapsed);

        uint256 partA = _part(anna, start, block.timestamp, amount);
        uint256 partB = _part(bruno, start, block.timestamp, amount);
        assertLe(partA + partB, amount, "never more than the whole");
        assertLe(partA, Math.mulDiv(amount, a, a + b), "rounded down");
        assertLe(partB, Math.mulDiv(amount, b, a + b), "rounded down");
        assertLe(amount - partA - partB, 5, "short of dust only");
    }

    // --- Helpers ----------------------------------------------------------------------

    function _mint(address to, uint256 value) internal {
        ledger.onShareUpdate(address(0), to, value);
    }

    function _burn(address from, uint256 value) internal {
        ledger.onShareUpdate(from, address(0), value);
    }

    function _transfer(address from, address to, uint256 value) internal {
        ledger.onShareUpdate(from, to, value);
    }

    function _gasOfTransfer(address from, address to, uint256 value) internal returns (uint256 used) {
        uint256 before = gasleft();
        ledger.onShareUpdate(from, to, value);
        used = before - gasleft();
    }

    function _part(address holder, uint256 from, uint256 to, uint256 amount) internal view returns (uint256) {
        return ledger.shareOf(address(this), holder, from, to, amount);
    }

    /// @dev Lets time pass, and owes each holder its stretch in the reference.
    function _refWait(uint256 elapsed) internal {
        if (elapsed == 0) return;
        skip(elapsed);
        if (ref.supply == 0) return;
        ref.live += elapsed;
        ref.stretches++;
        for (uint256 k = 0; k < 4; k++) {
            ref.owed[k] += Math.mulDiv(ref.balance[k] * elapsed, SCALE, ref.supply);
        }
    }

    function _snapshot(address[4] memory who) internal {
        Snapshot memory snap;
        snap.time = block.timestamp;
        snap.live = ledger.liveTimeAt(address(this), block.timestamp);
        for (uint256 k = 0; k < 4; k++) {
            snap.credit[k] = ledger.creditAt(address(this), who[k], block.timestamp);
        }
        snapshots.push(snap);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";

import {DeployStack} from "../../script/DeployStack.s.sol";
import {DeployRedemptionQueue} from "../../script/DeployRedemptionQueue.s.sol";
import {ComplianceRegistry} from "../../src/ComplianceRegistry.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {ShareTimeLedger} from "../../src/ShareTimeLedger.sol";
import {MockUSDC} from "../../src/MockUSDC.sol";

/// @title ShareTimeLedgerHandler
/// @author Anton Carlo Santoro
/// @notice Drives a real vault, with its ledger on the path of every share
///         movement: deposits, exits, transfers between investors, shares given
///         to the redemption queue, shares moved to and from a venue, a venue
///         approved or revoked with the ledger brought in step at once or late,
///         and time passing.
/// @dev Every action is guarded so that it does what its name says or does
///      nothing; the counters say which states were reached.
contract ShareTimeLedgerHandler is Test {
    InsuranceVault public vault;
    RedemptionQueue public queue;
    ShareTimeLedger public ledger;
    ComplianceRegistry public compliance;
    MockUSDC public usdc;
    address public governance;
    address public venue;
    address[] public lps;

    // --- What was reached ---
    uint256 public deposits;
    uint256 public exits;
    uint256 public transfers;
    uint256 public queued;
    uint256 public sharesToVenue;
    uint256 public sharesFromVenue;
    uint256 public venueTurnedOn;
    uint256 public venueTurnedOff;
    uint256 public syncs;
    /// @dev The venue held shares while the registry and the ledger disagreed.
    uint256 public outOfStepWhileHolding;
    /// @dev The venue held shares the ledger did not count.
    uint256 public uncountedWhileHolding;
    uint256 public sameSecondMovements;
    uint256 internal lastMovementAt;

    // --- What the ledger answered along the way ---
    struct Snapshot {
        uint256 time;
        uint256 live;
        uint256[6] credit;
    }

    Snapshot[] internal _snapshots;
    uint256 public constant MAX_SNAPSHOTS = 8;

    constructor(
        InsuranceVault vault_,
        RedemptionQueue queue_,
        ShareTimeLedger ledger_,
        ComplianceRegistry compliance_,
        MockUSDC usdc_,
        address governance_,
        address venue_,
        address[] memory lps_
    ) {
        vault = vault_;
        queue = queue_;
        ledger = ledger_;
        compliance = compliance_;
        usdc = usdc_;
        governance = governance_;
        venue = venue_;
        lps = lps_;
    }

    // --- Actions ---

    function deposit(uint256 who, uint256 amount) external {
        address lp = lps[who % lps.length];
        amount = bound(amount, 1e6, 2_000_000e6);
        if (amount > vault.maxDeposit(lp)) return;
        usdc.mint(lp, amount);
        vm.startPrank(lp);
        usdc.approve(address(vault), amount);
        vault.deposit(amount, lp);
        vm.stopPrank();
        deposits++;
        _moved();
    }

    function exit(uint256 who, uint256 shares) external {
        address lp = lps[who % lps.length];
        uint256 most = vault.maxRedeem(lp);
        if (most == 0) return;
        shares = bound(shares, 1, most);
        vm.prank(lp);
        vault.redeem(shares, lp, lp);
        exits++;
        _moved();
    }

    function transfer(uint256 from, uint256 to, uint256 shares) external {
        address a = lps[from % lps.length];
        address b = lps[to % lps.length];
        uint256 held = vault.balanceOf(a);
        if (held == 0) return;
        shares = bound(shares, 1, held);
        vm.prank(a);
        vault.transfer(b, shares);
        transfers++;
        _moved();
    }

    function giveNotice(uint256 who, uint256 shares) external {
        address lp = lps[who % lps.length];
        uint256 held = vault.balanceOf(lp);
        if (held == 0) return;
        shares = bound(shares, 1, held);
        vm.startPrank(lp);
        vault.approve(address(queue), shares);
        try queue.requestRedemption(shares) {
            queued++;
        } catch {}
        vm.stopPrank();
        _moved();
    }

    function toVenue(uint256 who, uint256 shares) external {
        if (!compliance.approvedVenue(venue)) return;
        address lp = lps[who % lps.length];
        uint256 held = vault.balanceOf(lp);
        if (held == 0) return;
        shares = bound(shares, 1, held);
        vm.prank(lp);
        vault.transfer(venue, shares);
        sharesToVenue++;
        _moved();
    }

    function fromVenue(uint256 who, uint256 shares) external {
        address lp = lps[who % lps.length];
        uint256 held = vault.balanceOf(venue);
        if (held == 0) return;
        shares = bound(shares, 1, held);
        vm.prank(venue);
        vault.transfer(lp, shares);
        sharesFromVenue++;
        _moved();
    }

    /// @dev Governance approves or revokes the venue. The ledger is brought in
    ///      step at once only some of the time: the rest is the late case.
    function setVenue(bool approved, bool syncAtOnce) external {
        if (compliance.approvedVenue(venue) == approved) return;
        vm.prank(governance);
        compliance.setApprovedVenue(venue, approved);
        if (approved) venueTurnedOn++;
        else venueTurnedOff++;
        if (syncAtOnce) {
            ledger.syncHolder(address(vault), venue);
            syncs++;
        }
        _observe();
    }

    function sync(uint256 who) external {
        address holder = who % 3 == 0 ? venue : lps[who % lps.length];
        ledger.syncHolder(address(vault), holder);
        syncs++;
        _observe();
    }

    function wait(uint256 elapsed) external {
        skip(bound(elapsed, 1, 30 days));
        _observe();
    }

    // --- Reading ---

    function holders() public view returns (address[6] memory all) {
        for (uint256 i = 0; i < 4; i++) {
            all[i] = lps[i];
        }
        all[4] = venue;
        all[5] = address(queue);
    }

    function snapshotCount() external view returns (uint256) {
        return _snapshots.length;
    }

    function snapshot(uint256 i) external view returns (Snapshot memory) {
        return _snapshots[i];
    }

    // --- Internal ---

    function _moved() internal {
        if (lastMovementAt == block.timestamp) sameSecondMovements++;
        lastMovementAt = block.timestamp;
        _observe();
    }

    function _observe() internal {
        if (vault.balanceOf(venue) != 0) {
            if (ledger.needsSync(address(vault), venue)) outOfStepWhileHolding++;
            if (!ledger.isCounted(address(vault), venue)) uncountedWhileHolding++;
        }
        if (_snapshots.length >= MAX_SNAPSHOTS) return;
        Snapshot memory snap;
        snap.time = block.timestamp;
        snap.live = ledger.liveTimeAt(address(vault), block.timestamp);
        address[6] memory all = holders();
        for (uint256 i = 0; i < 6; i++) {
            snap.credit[i] = ledger.creditAt(address(vault), all[i], block.timestamp);
        }
        _snapshots.push(snap);
    }
}

/// @title ShareTimeLedgerInvariantTest
/// @author Anton Carlo Santoro
/// @notice What must hold of the ledger behind a vault, whatever happens to the shares.
///
///         1. What the ledger counts for a holder is what the vault says it
///            holds, or nothing at all when it is marked as a venue.
///         2. What it counts in total is the sum of what it counts for each,
///            and never more than the vault has issued.
///         3. The parts of all holders together never exceed the time there was
///            to divide, and that time never exceeds the time that has passed.
///         4. The past does not change: what the ledger said of an instant when
///            it was the present, it still says.
///         5. The redemption queue, a venue from its deployment, gathers nothing.
/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 100
/// forge-config: default.invariant.fail-on-revert = true
contract ShareTimeLedgerInvariantTest is StdInvariant, Test {
    /// @dev Anvil default key #0: a publicly known test key.
    uint256 internal constant ANVIL_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    ShareTimeLedgerHandler internal handler;
    InsuranceVault internal vault;
    RedemptionQueue internal queue;
    ShareTimeLedger internal ledger;
    uint256 internal start;

    function setUp() public {
        vm.warp(1_800_000_000);
        start = block.timestamp;
        address governance = vm.addr(ANVIL_PK);
        address kycOperator = makeAddr("kycOperator");

        DeployRedemptionQueue deploy = new DeployRedemptionQueue();
        deploy.runWithRoles(
            ANVIL_PK,
            false,
            7 days,
            DeployStack.RoleConfig({
                owner: governance,
                curator: makeAddr("syndicate"),
                sentinel: makeAddr("sentinel"),
                committee: makeAddr("committee"),
                allocatorBot: makeAddr("allocatorKey"),
                oracleNode: makeAddr("oracleNode"),
                cedant: makeAddr("company"),
                kycOperator: kycOperator
            })
        );
        DeployStack stack = deploy.stack();
        vault = stack.vault();
        queue = deploy.queue();
        ledger = stack.shareLedger();
        ComplianceRegistry compliance = stack.compliance();

        address[] memory lps = new address[](4);
        vm.startPrank(kycOperator);
        for (uint256 i = 0; i < 4; i++) {
            lps[i] = makeAddr(string.concat("lp", vm.toString(i)));
            compliance.setWhitelist(lps[i], true);
            compliance.setKycExpiry(lps[i], uint64(block.timestamp + 36_500 days));
        }
        vm.stopPrank();

        handler = new ShareTimeLedgerHandler(
            vault, queue, ledger, compliance, stack.usdc(), governance, makeAddr("venue"), lps
        );

        bytes4[] memory selectors = new bytes4[](9);
        selectors[0] = handler.deposit.selector;
        selectors[1] = handler.exit.selector;
        selectors[2] = handler.transfer.selector;
        selectors[3] = handler.giveNotice.selector;
        selectors[4] = handler.toVenue.selector;
        selectors[5] = handler.fromVenue.selector;
        selectors[6] = handler.setVenue.selector;
        selectors[7] = handler.sync.selector;
        selectors[8] = handler.wait.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    function invariant_whatIsCountedIsWhatIsHeld() public view {
        address[6] memory all = handler.holders();
        uint256 sum;
        for (uint256 i = 0; i < 6; i++) {
            uint256 counted = ledger.countedSharesOf(address(vault), all[i]);
            if (ledger.isCounted(address(vault), all[i])) {
                assertEq(counted, vault.balanceOf(all[i]), "a counted holder is counted for what it holds");
            } else {
                assertEq(counted, 0, "a venue is counted for nothing");
            }
            sum += counted;
        }
        assertEq(ledger.countedSupply(address(vault)), sum, "the total is the sum of the parts");
        assertLe(sum, vault.totalSupply(), "never more than the vault has issued");
    }

    function invariant_thePartsNeverExceedTheWhole() public view {
        address[6] memory all = handler.holders();
        uint256 live = ledger.liveTimeAt(address(vault), block.timestamp);
        uint256 total;
        for (uint256 i = 0; i < 6; i++) {
            total += ledger.creditAt(address(vault), all[i], block.timestamp);
        }
        assertLe(total, live * ledger.FRACTION_UNIT(), "the parts never exceed the time there was");
        assertLe(live, block.timestamp - start, "and that time never exceeds the time that passed");
    }

    function invariant_thePastDoesNotChange() public view {
        address[6] memory all = handler.holders();
        uint256 n = handler.snapshotCount();
        for (uint256 s = 0; s < n; s++) {
            ShareTimeLedgerHandler.Snapshot memory snap = handler.snapshot(s);
            assertEq(ledger.liveTimeAt(address(vault), snap.time), snap.live, "live time of a past instant");
            for (uint256 i = 0; i < 6; i++) {
                assertEq(ledger.creditAt(address(vault), all[i], snap.time), snap.credit[i], "credit at a past instant");
            }
        }
    }

    function invariant_theQueueGathersNothing() public view {
        assertFalse(ledger.isCounted(address(vault), address(queue)));
        assertEq(ledger.creditAt(address(vault), address(queue), block.timestamp), 0);
    }

    /// @notice The invariants above say nothing about a world where the states
    ///         they are about never occur. This drives the handler by hand and
    ///         shows each of them is reached.
    function test_theHandlerReachesTheStatesTheInvariantsAreAbout() public {
        handler.deposit(0, 500_000e6);
        handler.deposit(1, 300_000e6);
        handler.wait(3 days);
        handler.transfer(0, 2, 1e24);
        handler.giveNotice(1, 1e23);
        handler.wait(2 days);

        // A venue approved with the ledger brought in step late: it holds shares
        // while the two disagree, then it is uncounted while still holding them.
        handler.setVenue(true, false);
        handler.toVenue(0, 1e23);
        handler.wait(1 days);
        handler.sync(0);
        handler.wait(1 days);
        handler.toVenue(2, 1e22);
        // Revoked, late again; then counted once more.
        handler.setVenue(false, false);
        handler.wait(1 days);
        handler.sync(0);
        handler.fromVenue(3, 1e22);
        handler.exit(2, 1e22);
        handler.deposit(3, 10e6);

        assertGt(handler.deposits(), 0, "deposits");
        assertGt(handler.exits(), 0, "exits");
        assertGt(handler.transfers(), 0, "transfers");
        assertGt(handler.queued(), 0, "shares given to the queue");
        assertGt(handler.sharesToVenue(), 0, "shares moved to a venue");
        assertGt(handler.sharesFromVenue(), 0, "shares moved back");
        assertGt(handler.venueTurnedOn(), 0);
        assertGt(handler.venueTurnedOff(), 0);
        assertGt(handler.outOfStepWhileHolding(), 0, "registry and ledger disagreed while the venue held shares");
        assertGt(handler.uncountedWhileHolding(), 0, "the venue held shares that were not counted");
        assertGt(handler.sameSecondMovements(), 0, "two movements in one second");
        assertGt(vault.balanceOf(address(queue)), 0, "the queue holds shares in escrow");

        invariant_whatIsCountedIsWhatIsHeld();
        invariant_thePartsNeverExceedTheWhole();
        invariant_thePastDoesNotChange();
        invariant_theQueueGathersNothing();
    }
}

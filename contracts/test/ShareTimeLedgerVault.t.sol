// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {DeployStack} from "../script/DeployStack.s.sol";
import {DeployRedemptionQueue} from "../script/DeployRedemptionQueue.s.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {PremiumDistributor} from "../src/PremiumDistributor.sol";
import {VaultAllocator} from "../src/VaultAllocator.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {VaultDeployer} from "../src/VaultDeployer.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {RedemptionQueue} from "../src/RedemptionQueue.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

/// @title ShareTimeLedgerVaultTest
/// @author Anton Carlo Santoro
/// @notice The ledger behind a real vault, on the stack the deployment scripts build.
///
///         Every vault reports each movement of its shares to the ledger, from
///         its first share. What the ledger counts is what the vault says each
///         investor holds; shares a venue holds for somebody else are left out,
///         except those waiting in the redemption queue, which keep counting
///         for the investor who lodged them until they are burned.
///         No vault and no factory can be created without a ledger.
contract ShareTimeLedgerVaultTest is Test, ProtocolRoleConstants {
    /// @dev Anvil default key #0: a publicly known test key.
    uint256 internal constant ANVIL_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    DeployRedemptionQueue internal deploy;
    DeployStack internal stack;
    ProtocolRoles internal roles;
    ComplianceRegistry internal compliance;
    VaultFactory internal factory;
    InsuranceVault internal vault;
    RedemptionQueue internal queue;
    ShareTimeLedger internal ledger;
    MockUSDC internal usdc;

    address internal governance;
    address internal syndicate = makeAddr("syndicate");
    address internal sentinel = makeAddr("sentinel");
    address internal committee = makeAddr("committee");
    address internal allocatorKey = makeAddr("allocatorKey");
    address internal oracleNode = makeAddr("oracleNode");
    address internal company = makeAddr("company");
    address internal kycOperator = makeAddr("kycOperator");
    address internal anna = makeAddr("anna");
    address internal bruno = makeAddr("bruno");
    address internal carla = makeAddr("carla");
    address internal venue = makeAddr("venue");
    address internal stranger = makeAddr("stranger");

    uint256 internal start;

    function setUp() public {
        vm.warp(1_800_000_000);
        governance = vm.addr(ANVIL_PK);
        deploy = new DeployRedemptionQueue();
        // The figures below are about premium and queue, checked to the unit: no fee.
        deploy.withoutFees();
        deploy.runWithRoles(
            ANVIL_PK,
            false,
            7 days,
            DeployStack.RoleConfig({
                owner: governance,
                curator: syndicate,
                sentinel: sentinel,
                committee: committee,
                allocatorBot: allocatorKey,
                oracleNode: oracleNode,
                cedant: company,
                kycOperator: kycOperator
            })
        );
        stack = deploy.stack();
        queue = deploy.queue();
        roles = stack.protocolRoles();
        compliance = stack.compliance();
        factory = stack.factory();
        vault = stack.vault();
        ledger = stack.shareLedger();
        usdc = stack.usdc();

        vm.startPrank(kycOperator);
        address[3] memory lps = [anna, bruno, carla];
        for (uint256 i = 0; i < lps.length; i++) {
            compliance.setWhitelist(lps[i], true);
            compliance.setKycExpiry(lps[i], uint64(block.timestamp + 3650 days));
        }
        vm.stopPrank();
        start = block.timestamp;
    }

    // --- No vault without a ledger ----------------------------------------------------

    function test_everyVaultOfTheFactoryReportsToTheOneLedger() public {
        assertEq(factory.shareLedger(), address(ledger));
        assertEq(address(vault.shareLedger()), address(ledger));

        vm.prank(syndicate);
        InsuranceVault curated = InsuranceVault(factory.createVault("B", "nbB", "B", syndicate, 2_000, 0));
        vm.startPrank(governance);
        InsuranceVault free = InsuranceVault(factory.createUnassignedVault("C", "nbC", "C", 2_000, 0));
        InsuranceVault dedicated = InsuranceVault(factory.createDedicatedVault("D", "nbD", "D", company, 2_000, 0));
        vm.stopPrank();

        assertEq(address(curated.shareLedger()), address(ledger));
        assertEq(address(free.shareLedger()), address(ledger));
        assertEq(address(dedicated.shareLedger()), address(ledger));
    }

    function test_aVaultCannotBeCreatedWithoutALedger() public {
        InsuranceVault.VaultInitParams memory p = InsuranceVault.VaultInitParams({
            asset: IERC20(address(usdc)),
            name: "No ledger",
            symbol: "nbNO",
            vaultName: "No ledger",
            owner: governance,
            vaultManager: syndicate,
            dedicatedCedant: address(0),
            shareLedger: address(0),
            bufferRatioBps: 2_000,
            managementFeeBps: 0,
            performanceFeeBps: 0,
            hurdleBps: 0,
            protocolRoles: address(roles),
            complianceRegistry: address(compliance),
            portfolioRegistry: address(stack.portfolioRegistry())
        });
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        new InsuranceVault(p);
    }

    function test_aFactoryCannotBeCreatedWithoutALedger() public {
        address deployer = address(new VaultDeployer());
        address usdc_ = address(usdc);
        address roles_ = address(roles);
        address compliance_ = address(compliance);
        address portfolios_ = address(stack.portfolioRegistry());
        address claims_ = address(stack.claimManager());
        vm.expectRevert(VaultFactory.VaultFactory__InvalidParams.selector);
        new VaultFactory(usdc_, roles_, compliance_, portfolios_, deployer, claims_, address(0));
    }

    // --- The ledger follows the vault -------------------------------------------------

    function test_theLedgerFollowsDepositsTransfersAndExits() public {
        _deposit(anna, 600_000e6);
        _deposit(bruno, 400_000e6);
        _assertInStep();

        skip(3 days);
        uint256 moved = vault.balanceOf(anna) / 4;
        vm.prank(anna);
        vault.transfer(bruno, moved);
        _assertInStep();

        skip(3 days);
        uint256 out = vault.balanceOf(bruno) / 2;
        vm.prank(bruno);
        vault.redeem(out, bruno, bruno);
        _assertInStep();

        assertEq(ledger.liveTimeBetween(address(vault), start, block.timestamp), 6 days);
    }

    /// @notice The example of the rule, with deposits and an exit on a real vault.
    function test_annaBrunoCarlaThroughTheVault() public {
        _deposit(anna, 100_000e6);
        _deposit(bruno, 100_000e6);
        skip(180 days);
        uint256 all = vault.balanceOf(bruno);
        vm.prank(bruno);
        vault.redeem(all, bruno, bruno);
        skip(90 days);
        _deposit(carla, 100_000e6);
        skip(90 days);

        assertEq(vault.balanceOf(carla), vault.balanceOf(anna), "same price, same shares");
        uint256 end = start + 360 days;
        assertApproxEqAbs(ledger.shareOf(address(vault), anna, start, end, 120_000e6), 75_000e6, 1, "anna");
        assertApproxEqAbs(ledger.shareOf(address(vault), bruno, start, end, 120_000e6), 30_000e6, 1, "bruno");
        assertApproxEqAbs(ledger.shareOf(address(vault), carla, start, end, 120_000e6), 15_000e6, 1, "carla");
        assertLe(
            ledger.shareOf(address(vault), anna, start, end, 120_000e6)
                + ledger.shareOf(address(vault), bruno, start, end, 120_000e6)
                + ledger.shareOf(address(vault), carla, start, end, 120_000e6),
            120_000e6
        );
    }

    function testFuzz_theLedgerMirrorsTheVault(uint256 seed, uint8 steps) public {
        address[3] memory lps = [anna, bruno, carla];
        uint256 n = bound(steps, 1, 25);
        for (uint256 i = 0; i < n; i++) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            skip(bound(seed >> 8, 0, 20 days));
            address a = lps[(seed >> 40) % 3];
            address b = lps[(seed >> 48) % 3];
            uint256 action = seed % 3;
            uint256 held = vault.balanceOf(a);
            if (action == 0 || held == 0) {
                _deposit(a, bound(seed >> 64, 1e6, 1_000_000e6));
            } else if (action == 1) {
                uint256 amount = bound(seed >> 64, 1, held);
                vm.prank(a);
                vault.transfer(b, amount);
            } else {
                uint256 amount = bound(seed >> 64, 1, held);
                if (amount <= vault.maxRedeem(a)) {
                    vm.prank(a);
                    vault.redeem(amount, a, a);
                }
            }
            _assertInStep();
        }
        uint256 total;
        for (uint256 k = 0; k < 3; k++) {
            total += ledger.creditAt(address(vault), lps[k], block.timestamp);
        }
        assertLe(total, ledger.liveTimeAt(address(vault), block.timestamp) * ledger.FRACTION_UNIT());
    }

    // --- Venues -----------------------------------------------------------------------

    /// @notice The redemption queue is marked as a venue by the script that
    ///         deploys it: what it holds is never its own. Shares lodged in it
    ///         keep counting for the investor who lodged them.
    function test_sharesInTheQueueKeepCountingForWhoLodgedThem() public {
        assertFalse(ledger.isCounted(address(vault), address(queue)));
        assertFalse(ledger.needsSync(address(vault), address(queue)));

        _deposit(anna, 100_000e6);
        _deposit(bruno, 100_000e6);
        uint256 half = vault.balanceOf(anna) / 2;
        _lodge(anna, half);

        assertEq(vault.balanceOf(address(queue)), half);
        assertEq(ledger.countedSharesOf(address(vault), address(queue)), 0, "not the queue's own");
        assertEq(ledger.countedSharesOf(address(vault), anna), vault.balanceOf(anna));
        assertEq(ledger.queuedSharesOf(address(vault), anna), half, "still hers");
        assertEq(ledger.queuedSupply(address(vault), address(queue)), half);
        assertEq(ledger.countedSupply(address(vault)), vault.totalSupply(), "nothing stopped counting");
        _assertInStep();

        uint256 lodgedAt = block.timestamp;
        skip(1 days);
        assertEq(ledger.creditAt(address(vault), address(queue), block.timestamp), 0, "the queue gathers nothing");
        uint256 hers = ledger.creditBetween(address(vault), anna, lodgedAt, block.timestamp);
        uint256 his = ledger.creditBetween(address(vault), bruno, lodgedAt, block.timestamp);
        assertLe(hers, his);
        assertApproxEqAbs(hers, his, 1, "as if she still held them all");
        assertEq(ledger.shareOf(address(vault), bruno, lodgedAt, block.timestamp, 1_000e6), 500e6);
    }

    /// @notice The requirement of the step. An investor who gives notice is owed
    ///         what it would have been owed holding the shares until they are
    ///         burned: here, exactly what an investor who held and left on the
    ///         day of the settlement is owed.
    function test_aQueuedInvestorIsOwedWhatAHolderIsUntilTheSharesAreBurned() public {
        _deposit(anna, 100_000e6);
        _deposit(bruno, 100_000e6);
        _deposit(carla, 100_000e6);
        skip(10 days);
        uint256 shares = vault.balanceOf(anna);
        _lodge(anna, shares);
        skip(7 days);

        _settle();
        (uint256 requested, uint256 burned,,,) = queue.epochs(0);
        assertEq(burned, requested, "the vault could free it all");
        vm.prank(bruno);
        vault.redeem(shares, bruno, bruno);
        uint256 settledAt = block.timestamp;

        assertEq(ledger.queuedSharesOf(address(vault), anna), 0, "burned: no longer hers");
        assertEq(ledger.countedSupply(address(vault)), vault.totalSupply());
        assertEq(ledger.countedSupply(address(vault)), vault.balanceOf(carla));

        skip(5 days);
        uint256 beforeClaim = ledger.creditAt(address(vault), anna, block.timestamp);
        uint256 atSettlement = ledger.creditAt(address(vault), anna, settledAt);
        assertEq(beforeClaim, atSettlement, "nothing gathered after the burn");
        vm.prank(anna);
        queue.claim(0);
        skip(5 days);

        uint256 hers = ledger.creditAt(address(vault), anna, block.timestamp);
        uint256 his = ledger.creditAt(address(vault), bruno, block.timestamp);
        assertEq(hers, beforeClaim, "the claim changes nothing of what she gathered");
        assertEq(ledger.creditAt(address(vault), anna, settledAt), atSettlement, "the past does not change");
        assertLe(hers, his);
        assertApproxEqAbs(hers, his, 1, "what a holder who left that day is owed");
        // Seventeen days in three, then ten days alone: Carla's part of the whole.
        uint256 whole = ledger.liveTimeAt(address(vault), block.timestamp) * ledger.FRACTION_UNIT();
        uint256 total = hers + his + ledger.creditAt(address(vault), carla, block.timestamp);
        assertLe(total, whole);
        assertApproxEqAbs(total, whole, 4);
        uint256 owed = ledger.shareOf(address(vault), anna, start, block.timestamp, 27_000e6);
        assertApproxEqAbs(owed, uint256(17_000e6) / 3, 1, "a third of seventeen days out of twenty-seven");
    }

    /// @notice When the vault can free only part of an epoch, everybody in it
    ///         keeps counting for the part of its shares that was not burned,
    ///         until it claims and has them back in its balance.
    function test_aPartialSettlementLeavesEachItsPartStillCounting() public {
        _deposit(anna, 100_000e6);
        _deposit(bruno, 100_000e6);
        _deposit(carla, 100_000e6);
        _commit(90_000e6);
        uint256 each = vault.balanceOf(anna);
        _lodge(anna, each);
        _lodge(bruno, each);
        _lodge(carla, each / 2);
        skip(7 days);
        _settle();

        (uint256 requested, uint256 burned,,,) = queue.epochs(0);
        assertGt(burned, 0);
        assertLt(burned, requested, "the vault could not free it all");
        uint256 left = each * (requested - burned) / requested;
        assertEq(ledger.queuedSharesOf(address(vault), anna), left);
        assertEq(ledger.queuedSharesOf(address(vault), carla), (each / 2) * (requested - burned) / requested);
        assertEq(ledger.countedSupply(address(vault)), vault.totalSupply(), "what was burned stopped counting");
        assertEq(ledger.queuedSupply(address(vault), address(queue)), vault.balanceOf(address(queue)));

        // Five days on, a premium for those days is hers for what she has left.
        uint256 settledAt = block.timestamp;
        skip(5 days);
        uint256 hers = ledger.shareOf(address(vault), anna, settledAt, block.timestamp, 1_000_000e6);
        assertApproxEqAbs(hers, 1_000_000e6 * left / vault.totalSupply(), 1);
        uint256 midway = ledger.creditAt(address(vault), anna, settledAt + 1 days);

        uint256 beforeClaim = ledger.creditAt(address(vault), anna, block.timestamp);
        assertGt(beforeClaim, midway, "what she has left kept gathering");
        vm.prank(anna);
        (, uint256 back) = queue.claim(0);
        assertEq(ledger.creditAt(address(vault), anna, block.timestamp), beforeClaim, "the claim takes nothing from it");
        assertApproxEqAbs(back, left, 1, "the queue gives back what the ledger counted");
        assertEq(ledger.queuedSharesOf(address(vault), anna), 0);
        assertEq(ledger.countedSharesOf(address(vault), anna), vault.balanceOf(anna));
        assertEq(ledger.creditAt(address(vault), anna, settledAt + 1 days), midway, "the past does not change");

        vm.prank(bruno);
        queue.claim(0);
        vm.prank(carla);
        queue.claim(0);
        // Each claim may leave one unit of rounding counted for nobody; never the reverse.
        uint256 parts = vault.balanceOf(anna) + vault.balanceOf(bruno) + vault.balanceOf(carla);
        assertGe(ledger.countedSupply(address(vault)), parts);
        assertLe(ledger.countedSupply(address(vault)) - parts, 3);
        assertLe(ledger.queuedSupply(address(vault), address(queue)), 3);

        skip(1 days);
        address[3] memory lps = [anna, bruno, carla];
        uint256 total;
        for (uint256 i = 0; i < 3; i++) {
            total += ledger.creditAt(address(vault), lps[i], block.timestamp);
        }
        assertLe(total, ledger.liveTimeAt(address(vault), block.timestamp) * ledger.FRACTION_UNIT());
    }

    /// @notice One open position at a time: an investor claims a settled epoch
    ///         before it gives notice again. The queue says so before taking a share.
    function test_anInvestorClaimsBeforeItGivesNoticeAgain() public {
        _deposit(anna, 100_000e6);
        uint256 third = vault.balanceOf(anna) / 3;
        _lodge(anna, third);
        _lodge(anna, third);
        assertEq(ledger.queuedSharesOf(address(vault), anna), 2 * third, "the same epoch takes more");
        skip(7 days);
        _settle();

        vm.startPrank(anna);
        vault.approve(address(queue), third);
        vm.expectRevert(abi.encodeWithSelector(RedemptionQueue.RQ__ClaimFirst.selector, 0));
        queue.requestRedemption(third);
        queue.claim(0);
        queue.requestRedemption(third);
        vm.stopPrank();
        assertEq(queue.lastRequestEpoch(anna), 1);
        assertEq(ledger.queuedSharesOf(address(vault), anna), third);
        _assertInStep();
    }

    /// @notice Only the queue the vault is bound to lodges shares. What anybody
    ///         else tells the ledger changes nothing; and even the queue cannot
    ///         open a second position or lodge into a settled epoch.
    function test_onlyTheBoundQueueIsListenedTo() public {
        _deposit(anna, 100_000e6);
        _lodge(anna, vault.balanceOf(anna) / 2);
        uint256 counted = ledger.countedSupply(address(vault));

        vm.startPrank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(ShareTimeLedger.ShareTimeLedger__NotTheExitQueue.selector, address(vault), stranger)
        );
        ledger.onRedemptionRequested(address(vault), stranger, 0, 1e30);
        ledger.onEpochSettled(address(vault), 0, 1e30);
        ledger.onRedemptionClaimed(address(vault), anna, 0);
        vm.stopPrank();
        assertEq(ledger.countedSupply(address(vault)), counted, "a stranger moved nothing");
        assertEq(ledger.queuedSharesOf(address(vault), anna), vault.balanceOf(address(queue)));

        vm.startPrank(address(queue));
        vm.expectRevert(abi.encodeWithSelector(ShareTimeLedger.ShareTimeLedger__ClaimFirst.selector, anna, 0));
        ledger.onRedemptionRequested(address(vault), anna, 1, 1);
        vm.stopPrank();

        skip(7 days);
        _settle();
        vm.prank(address(queue));
        vm.expectRevert(abi.encodeWithSelector(ShareTimeLedger.ShareTimeLedger__EpochSettled.selector, 0));
        ledger.onRedemptionRequested(address(vault), bruno, 0, 1);
    }

    /// @notice A queue governance has unbound takes no new notice, but still
    ///         settles and pays who is in it, and the ledger still follows.
    function test_aQueueNoLongerBoundStillLetsItsInvestorsOut() public {
        _deposit(anna, 100_000e6);
        _deposit(bruno, 100_000e6);
        _lodge(anna, vault.balanceOf(anna));
        vm.prank(governance);
        compliance.setExitQueue(address(vault), address(0));

        skip(7 days);
        _settle();
        vm.prank(anna);
        (uint256 paid,) = queue.claim(0);
        assertGt(paid, 0);
        assertEq(ledger.queuedSharesOf(address(vault), anna), 0);
        assertEq(ledger.queuedSupply(address(vault), address(queue)), 0);
        assertEq(ledger.countedSupply(address(vault)), vault.balanceOf(bruno));
    }

    /// @notice A queue bound by hand, of which nobody told the ledger, is learnt
    ///         to be a venue at the first notice: its shares are never its own.
    function test_aQueueNobodyToldTheLedgerOfIsLearntAtTheFirstNotice() public {
        vm.startPrank(governance);
        InsuranceVault other = InsuranceVault(factory.createUnassignedVault("Q", "nbQ", "Q", 2_000, 0));
        RedemptionQueue byHand = new RedemptionQueue(address(roles), address(other), 7 days);
        compliance.setApprovedVenue(address(byHand), true);
        compliance.setExitQueue(address(other), address(byHand));
        vm.stopPrank();
        assertTrue(ledger.needsSync(address(other), address(byHand)));

        usdc.mint(anna, 50_000e6);
        vm.startPrank(anna);
        usdc.approve(address(other), 50_000e6);
        other.deposit(50_000e6, anna);
        other.approve(address(byHand), type(uint256).max);
        byHand.requestRedemption(other.balanceOf(anna) / 4);
        vm.stopPrank();

        assertFalse(ledger.isCounted(address(other), address(byHand)));
        assertEq(ledger.countedSharesOf(address(other), address(byHand)), 0);
        assertEq(ledger.countedSupply(address(other)), other.totalSupply());
        assertEq(ledger.queuedSharesOf(address(other), anna), other.balanceOf(address(byHand)));
    }

    /// @notice A venue approved later is counted like anybody until the ledger is
    ///         brought in step, which anyone may do and which only copies the registry.
    function test_aVenueApprovedLaterIsBroughtInStepByAnyone() public {
        _deposit(anna, 100_000e6);
        vm.prank(governance);
        compliance.setApprovedVenue(venue, true);
        assertTrue(ledger.needsSync(address(vault), venue));

        uint256 moved = vault.balanceOf(anna) / 2;
        vm.prank(anna);
        vault.transfer(venue, moved);
        skip(2 days);
        assertEq(ledger.countedSharesOf(address(vault), venue), moved, "counted until in step");

        vm.expectEmit(true, true, false, true, address(ledger));
        emit ShareTimeLedger.HolderCountingSet(address(vault), venue, false);
        vm.prank(stranger);
        bool counted = ledger.syncHolder(address(vault), venue);

        assertFalse(counted);
        assertFalse(ledger.isCounted(address(vault), venue));
        assertFalse(ledger.needsSync(address(vault), venue));
        assertEq(ledger.countedSharesOf(address(vault), venue), 0);
        assertEq(ledger.countedSupply(address(vault)), vault.totalSupply() - moved);
        uint256 kept = ledger.creditAt(address(vault), venue, block.timestamp);
        assertEq(kept, 1 days * ledger.FRACTION_UNIT(), "what it had gathered is kept, and no more comes");

        // From now on the whole time is the other holders'.
        skip(4 days);
        assertEq(ledger.creditAt(address(vault), venue, block.timestamp), kept);
        assertEq(
            ledger.creditBetween(address(vault), anna, block.timestamp - 4 days, block.timestamp),
            4 days * ledger.FRACTION_UNIT()
        );
        // And its movements no longer touch the counted supply.
        vm.prank(venue);
        vault.transfer(anna, moved);
        assertEq(ledger.countedSharesOf(address(vault), anna), vault.balanceOf(anna));
        assertEq(ledger.countedSupply(address(vault)), vault.totalSupply());
    }

    /// @notice An address that stops being a venue is counted again, from then,
    ///         for the shares the vault says it holds.
    function test_anAddressThatIsNoLongerAVenueIsCountedAgain() public {
        _deposit(anna, 100_000e6);
        vm.prank(governance);
        compliance.setApprovedVenue(venue, true);
        ledger.syncHolder(address(vault), venue);
        uint256 moved = vault.balanceOf(anna) / 4;
        vm.prank(anna);
        vault.transfer(venue, moved);
        skip(2 days);

        vm.prank(governance);
        compliance.setApprovedVenue(venue, false);
        assertTrue(ledger.needsSync(address(vault), venue));
        vm.expectEmit(true, true, false, true, address(ledger));
        emit ShareTimeLedger.HolderCountingSet(address(vault), venue, true);
        assertTrue(ledger.syncHolder(address(vault), venue));

        assertEq(ledger.countedSharesOf(address(vault), venue), moved);
        assertEq(ledger.countedSupply(address(vault)), vault.totalSupply());
        assertEq(ledger.creditAt(address(vault), venue, block.timestamp), 0, "nothing for the time it was a venue");
        skip(4 days);
        assertEq(ledger.creditAt(address(vault), venue, block.timestamp), 1 days * ledger.FRACTION_UNIT());
    }

    function test_bringingInStepWhatAlreadyIsWritesNothing() public {
        _deposit(anna, 100_000e6);
        skip(1 days);
        uint256 points = ledger.vaultPointCount(address(vault));
        assertTrue(ledger.syncHolder(address(vault), anna));
        assertFalse(ledger.syncHolder(address(vault), address(queue)));
        assertEq(ledger.vaultPointCount(address(vault)), points);
        assertEq(ledger.countedSharesOf(address(vault), anna), vault.balanceOf(anna));
    }

    function test_theZeroAddressIsNotAHolder() public {
        vm.expectRevert(ShareTimeLedger.ShareTimeLedger__InvalidHolder.selector);
        ledger.syncHolder(address(vault), address(0));
    }

    // --- What the hook costs ----------------------------------------------------------

    /// @notice Printed, not asserted: the gas of a deposit, a transfer and an exit
    ///         with the ledger on their path.
    function test_gasOfDepositTransferAndExit() public {
        _deposit(anna, 100_000e6);
        _deposit(bruno, 100_000e6);
        skip(1 days);

        usdc.mint(anna, 50_000e6);
        vm.startPrank(anna);
        usdc.approve(address(vault), 50_000e6);
        uint256 g = gasleft();
        vault.deposit(50_000e6, anna);
        emit log_named_uint("gas: deposit", g - gasleft());

        skip(1 days);
        uint256 some = vault.balanceOf(anna) / 10;
        g = gasleft();
        vault.transfer(bruno, some);
        emit log_named_uint("gas: transfer", g - gasleft());

        skip(1 days);
        g = gasleft();
        vault.redeem(some, anna, anna);
        emit log_named_uint("gas: redeem", g - gasleft());
        vm.stopPrank();
    }

    // --- Helpers ----------------------------------------------------------------------

    function _deposit(address lp, uint256 amount) internal {
        usdc.mint(lp, amount);
        vm.startPrank(lp);
        usdc.approve(address(vault), amount);
        vault.deposit(amount, lp);
        vm.stopPrank();
    }

    /// @dev What the ledger counts is what the vault says the investors hold.
    function _assertInStep() internal view {
        address[3] memory lps = [anna, bruno, carla];
        uint256 counted;
        for (uint256 i = 0; i < lps.length; i++) {
            assertEq(ledger.countedSharesOf(address(vault), lps[i]), vault.balanceOf(lps[i]), "holder in step");
            counted += vault.balanceOf(lps[i]);
        }
        // Shares in the queue count for who lodged them, not for the queue.
        counted += ledger.queuedSupply(address(vault), address(queue));
        assertEq(ledger.countedSupply(address(vault)), counted, "supply in step");
        assertEq(ledger.queuedSupply(address(vault), address(queue)), vault.balanceOf(address(queue)));
        assertEq(ledger.countedSupply(address(vault)), vault.totalSupply());
    }

    function _lodge(address lp, uint256 shares) internal {
        vm.startPrank(lp);
        vault.approve(address(queue), shares);
        queue.requestRedemption(shares);
        vm.stopPrank();
    }

    function _settle() internal {
        vm.prank(allocatorKey);
        queue.settleEpoch();
    }

    /// @dev A line on an approved portfolio of the company: capital the vault cannot free.
    function _commit(uint256 amount) internal {
        PortfolioRegistry portfolios = stack.portfolioRegistry();
        vm.prank(company);
        uint256 id = portfolios.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "EU Property CAT",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Property CAT",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: 2_000_000e6,
                cededPremium: 20_000e6,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp + 365 days)
            })
        );
        vm.startPrank(syndicate);
        portfolios.startReview(id);
        portfolios.approvePortfolio(id, 6_500);
        vm.stopPrank();
        // Read first: a prank is spent on the next call, getters included.
        PremiumDistributor distributor = stack.distributor();
        VaultAllocator allocator = stack.allocator();
        vm.prank(governance);
        distributor.setPortfolioVault(id, address(vault));
        vm.startPrank(allocatorKey);
        uint256 proposal = allocator.proposeAllocation(address(vault), id, amount);
        allocator.executeAllocation(proposal);
        vm.stopPrank();
    }
}

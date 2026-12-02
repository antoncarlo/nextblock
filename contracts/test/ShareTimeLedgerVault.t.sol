// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {DeployStack} from "../script/DeployStack.s.sol";
import {DeployRedemptionQueue} from "../script/DeployRedemptionQueue.s.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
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
///         investor holds; shares a venue holds for somebody else are left out.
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
    ///         deploys it. Shares in escrow there are not counted as the queue's.
    function test_theQueueIsAVenueFromTheDeployment() public {
        assertFalse(ledger.isCounted(address(vault), address(queue)));
        assertFalse(ledger.needsSync(address(vault), address(queue)));

        _deposit(anna, 100_000e6);
        _deposit(bruno, 100_000e6);
        uint256 half = vault.balanceOf(anna) / 2;
        vm.startPrank(anna);
        vault.approve(address(queue), half);
        queue.requestRedemption(half);
        vm.stopPrank();

        assertEq(vault.balanceOf(address(queue)), half);
        assertEq(ledger.countedSharesOf(address(vault), address(queue)), 0, "not the queue's own");
        assertEq(ledger.countedSharesOf(address(vault), anna), vault.balanceOf(anna));
        assertEq(ledger.countedSupply(address(vault)), vault.totalSupply() - half);
        _assertInStep();

        skip(1 days);
        assertEq(ledger.creditAt(address(vault), address(queue), block.timestamp), 0, "a venue gathers nothing");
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
        assertEq(ledger.countedSupply(address(vault)), counted, "supply in step");
        assertEq(ledger.countedSupply(address(vault)), vault.totalSupply() - vault.balanceOf(address(queue)));
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

import {MockUSDC} from "../../src/MockUSDC.sol";
import {ShareTimeLedger} from "../../src/ShareTimeLedger.sol";
import {ClaimReceipt} from "../../src/ClaimReceipt.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {VaultDeployer} from "../../src/VaultDeployer.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {ProtocolRoles} from "../../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../../src/PortfolioRegistry.sol";
import {AIAssessor} from "../../src/AIAssessor.sol";
import {ClaimManager} from "../../src/ClaimManager.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {StrategyVault} from "../../src/strategy/StrategyVault.sol";
import {StrategyFactory} from "../../src/strategy/StrategyFactory.sol";

/// @title StrategyBase
/// @author Anton Carlo Santoro
/// @notice The protocol stack the strategies live in: real VaultFactory vaults
///         with their redemption queues, the ComplianceRegistry, the shared
///         ShareTimeLedger and the StrategyFactory.
abstract contract StrategyBase is Test {
    MockUSDC internal usdc;
    ProtocolRoles internal roles;
    ComplianceRegistry internal compliance;
    VaultFactory internal vaultFactory;
    StrategyFactory internal factory;
    address internal ledger;

    InsuranceVault internal vaultA;
    InsuranceVault internal vaultB;
    RedemptionQueue internal queueA;
    RedemptionQueue internal queueB;

    address internal admin = makeAddr("admin");
    address internal syndicate = makeAddr("syndicate");
    address internal attester = makeAddr("wavenureAttester");
    address internal keeper = makeAddr("keeper");
    address internal sentinel = makeAddr("sentinel");
    address internal treasury = makeAddr("treasury");
    address internal lp1 = makeAddr("lp1");
    address internal lp2 = makeAddr("lp2");
    address internal outsider = makeAddr("outsider");

    uint64 internal constant EPOCH = 7 days;

    function setUp() public virtual {
        vm.startPrank(admin);
        roles = new ProtocolRoles(admin);
        usdc = new MockUSDC();
        ClaimReceipt claimReceipt = new ClaimReceipt(address(roles));
        compliance = new ComplianceRegistry(address(roles));
        PortfolioRegistry portfolioRegistry = new PortfolioRegistry(address(roles));
        ClaimManager claimManager = new ClaimManager(
            address(roles), address(portfolioRegistry), address(new AIAssessor(address(roles))), address(claimReceipt)
        );
        VaultDeployer deployer = new VaultDeployer();
        ledger = address(new ShareTimeLedger());
        vaultFactory = new VaultFactory(
            address(usdc),
            address(roles),
            address(compliance),
            address(portfolioRegistry),
            address(deployer),
            address(claimManager),
            ledger
        );
        deployer.bindFactory(address(vaultFactory));

        roles.grantRole(roles.UNDERWRITING_CURATOR_ROLE(), admin);
        roles.grantRole(roles.UNDERWRITING_CURATOR_ROLE(), syndicate);
        roles.grantRole(roles.VAULT_FACTORY_ROLE(), address(vaultFactory));
        roles.grantRole(roles.KYC_OPERATOR_ROLE(), admin);
        roles.grantRole(roles.ALLOCATOR_ROLE(), keeper);
        roles.grantRole(roles.SENTINEL_ROLE(), sentinel);

        vaultA = InsuranceVault(vaultFactory.createVault("NextBlock A", "nbRV-A", "Vault A", admin, 2000, 0));
        vaultB = InsuranceVault(vaultFactory.createVault("NextBlock B", "nbRV-B", "Vault B", admin, 2000, 0));
        queueA = _bindQueue(address(vaultA));
        queueB = _bindQueue(address(vaultB));

        factory = new StrategyFactory(address(roles), address(usdc), address(compliance), ledger, address(vaultFactory));
        roles.grantRole(factory.SIMULATION_ATTESTER_ROLE(), attester);

        _kyc(lp1);
        _kyc(lp2);
        _kyc(treasury);
        vm.stopPrank();
    }

    // --- helpers ---

    function _kyc(address who) internal {
        compliance.setWhitelist(who, true);
        compliance.setKycExpiry(who, uint64(block.timestamp + 3650 days));
    }

    function _bindQueue(address v) internal returns (RedemptionQueue q) {
        q = new RedemptionQueue(address(roles), v, EPOCH);
        compliance.setApprovedVenue(address(q), true);
        compliance.setExitQueue(v, address(q));
    }

    function _mandate() internal pure returns (StrategyVault.Mandate memory m) {
        m = StrategyVault.Mandate({
            maxWeightBps: 5000,
            bufferFloorBps: 2000,
            maxVaults: 4,
            managementFeeBps: 100,
            performanceFeeBps: 1000,
            fundingPeriod: 30 days,
            softCap: 100_000e6,
            hardCap: 1_000_000e6,
            sheetHash: keccak256("strategy sheet v1")
        });
    }

    /// @dev Draft strategy, governance wiring done (KYC, exit queue).
    function _create() internal returns (StrategyVault s, RedemptionQueue q) {
        vm.prank(syndicate);
        s = StrategyVault(factory.createStrategy("NextBlock Balanced Strategy", "nbST-BAL", treasury, _mandate()));
        vm.startPrank(admin);
        _kyc(address(s));
        q = _bindQueue(address(s));
        vm.stopPrank();
    }

    function _publish(StrategyVault s) internal {
        vm.prank(attester);
        factory.attestSimulation(address(s), keccak256("wavenure report"));
        vm.prank(syndicate);
        factory.publish(address(s));
    }

    function _deposit(StrategyVault s, address who, uint256 assets) internal returns (uint256 shares) {
        usdc.mint(who, assets);
        vm.startPrank(who);
        usdc.approve(address(s), assets);
        shares = s.deposit(assets, who);
        vm.stopPrank();
    }

    function _live(uint256 raised) internal returns (StrategyVault s, RedemptionQueue q) {
        (s, q) = _create();
        _publish(s);
        _deposit(s, lp1, raised);
        s.activate();
    }
}

/// @title StrategyVaultTest
/// @author Anton Carlo Santoro
/// @notice Lifecycle, orders, exits, fees and the single-price rule of the strategy.
contract StrategyVaultTest is StrategyBase {
    // --- lifecycle ---

    function test_create_isDraft_andTakesNoDeposit() public {
        (StrategyVault s,) = _create();
        assertEq(uint8(s.status()), uint8(StrategyVault.Status.Draft));
        assertEq(s.syndicate(), syndicate);
        assertEq(s.maxDeposit(lp1), 0);
    }

    function test_create_onlyCurator() public {
        vm.prank(outsider);
        vm.expectRevert();
        factory.createStrategy("X", "X", treasury, _mandate());
    }

    function test_publish_withoutSimulation_reverts() public {
        (StrategyVault s,) = _create();
        vm.prank(syndicate);
        vm.expectRevert(abi.encodeWithSelector(StrategyFactory.StrategyFactory__SimulationMissing.selector, address(s)));
        factory.publish(address(s));
    }

    function test_attest_onlyAttester() public {
        (StrategyVault s,) = _create();
        vm.prank(syndicate);
        vm.expectRevert();
        factory.attestSimulation(address(s), keccak256("self-made report"));
    }

    function test_publish_onlySyndicate() public {
        (StrategyVault s,) = _create();
        vm.prank(attester);
        factory.attestSimulation(address(s), keccak256("r"));
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(StrategyFactory.StrategyFactory__NotSyndicate.selector, outsider));
        factory.publish(address(s));
    }

    function test_publish_opensFunding() public {
        (StrategyVault s,) = _create();
        _publish(s);
        assertEq(uint8(s.status()), uint8(StrategyVault.Status.Funding));
        assertEq(s.simulationReportHash(), keccak256("wavenure report"));
        assertEq(s.fundingDeadline(), block.timestamp + 30 days);
        vm.prank(attester);
        vm.expectRevert(abi.encodeWithSelector(StrategyFactory.StrategyFactory__NotDraft.selector, address(s)));
        factory.attestSimulation(address(s), keccak256("later"));
    }

    function test_activate_belowSoftCap_reverts() public {
        (StrategyVault s,) = _create();
        _publish(s);
        _deposit(s, lp1, 50_000e6);
        vm.expectRevert(StrategyVault.Strategy__FundingCondition.selector);
        s.activate();
    }

    function test_activate_atSoftCap_goesLive() public {
        (StrategyVault s,) = _live(100_000e6);
        assertEq(uint8(s.status()), uint8(StrategyVault.Status.Live));
        assertEq(s.totalAssets(), 100_000e6);
    }

    function test_expire_refundsEveryone() public {
        (StrategyVault s,) = _create();
        _publish(s);
        _deposit(s, lp1, 40_000e6);
        _deposit(s, lp2, 10_000e6);
        vm.expectRevert(StrategyVault.Strategy__FundingCondition.selector);
        s.expire();
        vm.warp(block.timestamp + 30 days + 1);
        assertEq(s.maxDeposit(lp1), 0, "no deposit after the deadline");
        s.expire();
        assertEq(uint8(s.status()), uint8(StrategyVault.Status.Refunding));
        uint256 s1 = s.balanceOf(lp1);
        uint256 s2 = s.balanceOf(lp2);
        vm.prank(lp1);
        s.redeem(s1, lp1, lp1);
        vm.prank(lp2);
        s.redeem(s2, lp2, lp2);
        assertEq(usdc.balanceOf(lp1), 40_000e6);
        assertEq(usdc.balanceOf(lp2), 10_000e6);
    }

    function test_hardCap_limitsDeposits() public {
        (StrategyVault s,) = _create();
        _publish(s);
        _deposit(s, lp1, 1_000_000e6);
        assertEq(s.maxDeposit(lp2), 0);
    }

    // --- compliance ---

    function test_deposit_unscreened_reverts() public {
        (StrategyVault s,) = _create();
        _publish(s);
        usdc.mint(outsider, 1e6);
        vm.startPrank(outsider);
        usdc.approve(address(s), 1e6);
        vm.expectRevert();
        s.deposit(1e6, outsider);
        vm.stopPrank();
    }

    function test_transfer_toUnscreened_reverts() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.prank(lp1);
        vm.expectRevert();
        s.transfer(outsider, 1);
    }

    // --- mandate ---

    function test_mandate_invalid_reverts() public {
        StrategyVault.Mandate memory m = _mandate();
        m.maxVaults = 11;
        vm.prank(syndicate);
        vm.expectRevert(StrategyVault.Strategy__InvalidParams.selector);
        factory.createStrategy("X", "X", treasury, m);
        m = _mandate();
        m.managementFeeBps = 201;
        vm.prank(syndicate);
        vm.expectRevert(StrategyVault.Strategy__InvalidParams.selector);
        factory.createStrategy("X", "X", treasury, m);
        m = _mandate();
        m.sheetHash = bytes32(0);
        vm.prank(syndicate);
        vm.expectRevert(StrategyVault.Strategy__InvalidParams.selector);
        factory.createStrategy("X", "X", treasury, m);
    }

    // --- Increase ---

    function test_allocate_buysNbRV_navUnchanged() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.prank(syndicate);
        uint256 shares = s.allocate(address(vaultA), 40_000e6, "");
        assertEq(vaultA.balanceOf(address(s)), shares);
        assertEq(s.idleAssets(), 60_000e6);
        assertApproxEqAbs(s.totalAssets(), 100_000e6, 1);
        assertEq(s.heldVaults().length, 1);
    }

    function test_allocate_onlySyndicate() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(StrategyVault.Strategy__Unauthorized.selector, outsider));
        s.allocate(address(vaultA), 1e6, "");
    }

    function test_allocate_notAVault_reverts() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.prank(syndicate);
        vm.expectRevert(abi.encodeWithSelector(StrategyVault.Strategy__NotAVault.selector, outsider));
        s.allocate(outsider, 1e6, "");
    }

    function test_allocate_overMaxWeight_reverts() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.prank(syndicate);
        vm.expectRevert();
        s.allocate(address(vaultA), 50_001e6, "");
    }

    function test_allocate_belowBufferFloor_reverts() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.startPrank(syndicate);
        s.allocate(address(vaultA), 50_000e6, "");
        vm.expectRevert();
        s.allocate(address(vaultB), 30_001e6, "");
        s.allocate(address(vaultB), 30_000e6, "");
        vm.stopPrank();
        assertEq(s.idleAssets(), 20_000e6);
    }

    function test_allocate_inFunding_reverts() public {
        (StrategyVault s,) = _create();
        _publish(s);
        _deposit(s, lp1, 50_000e6);
        vm.prank(syndicate);
        vm.expectRevert(
            abi.encodeWithSelector(StrategyVault.Strategy__WrongStatus.selector, StrategyVault.Status.Funding)
        );
        s.allocate(address(vaultA), 1e6, "");
    }

    function test_allocate_overrideReason_isDisclosed() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.expectEmit(true, false, false, true, address(s));
        emit StrategyVault.AllocationOverride(
            address(vaultA), 10_000e6, "PML above sheet, accepted for diversification"
        );
        vm.prank(syndicate);
        s.allocate(address(vaultA), 10_000e6, "PML above sheet, accepted for diversification");
    }

    // --- Reduce / Exit ---

    function test_reduce_throughVaultQueue_roundTrip() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.prank(syndicate);
        uint256 shares = s.allocate(address(vaultA), 40_000e6, "");
        vm.prank(syndicate);
        s.requestReduce(address(vaultA), shares);
        assertApproxEqAbs(s.totalAssets(), 100_000e6, 1, "queued shares still counted");

        vm.warp(block.timestamp + EPOCH + 1);
        vm.prank(keeper);
        queueA.settleEpoch();
        assertApproxEqAbs(s.totalAssets(), 100_000e6, 1, "settled, unclaimed, still counted");

        (uint256 assets,) = s.claimReduce(address(vaultA));
        assertApproxEqAbs(assets, 40_000e6, 1);
        assertApproxEqAbs(s.idleAssets(), 100_000e6, 1);
        assertEq(s.heldVaults().length, 0, "vault released");
    }

    function test_reduce_secondRequestBeforeClaim_reverts() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.startPrank(syndicate);
        uint256 shares = s.allocate(address(vaultA), 40_000e6, "");
        s.requestReduce(address(vaultA), shares / 2);
        vm.expectRevert(abi.encodeWithSelector(StrategyVault.Strategy__RequestOpen.selector, address(vaultA), 0));
        s.requestReduce(address(vaultA), shares / 4);
        vm.stopPrank();
    }

    function test_reduce_sentinelMayReduceRisk() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.prank(syndicate);
        uint256 shares = s.allocate(address(vaultA), 40_000e6, "");
        vm.prank(sentinel);
        s.requestReduce(address(vaultA), shares);
        vm.prank(outsider);
        vm.expectRevert();
        s.requestReduce(address(vaultB), 1);
    }

    // --- LP exits ---

    function test_lpExit_cappedAtCash_thenThroughOwnQueue() public {
        (StrategyVault s, RedemptionQueue q) = _live(100_000e6);
        vm.prank(syndicate);
        s.allocate(address(vaultA), 50_000e6, "");
        assertEq(s.maxWithdraw(lp1), 50_000e6, "instant exit = idle cash");

        uint256 all = s.balanceOf(lp1);
        vm.startPrank(lp1);
        s.approve(address(q), all);
        q.requestRedemption(all);
        vm.stopPrank();
        vm.warp(block.timestamp + EPOCH + 1);
        vm.prank(keeper);
        q.settleEpoch();
        vm.prank(lp1);
        (uint256 paid, uint256 back) = q.claim(0);
        assertApproxEqAbs(paid, 50_000e6, 1, "the cash, pro-rata");
        assertGt(back, 0, "the rest comes back as nbST");
    }

    // --- one price only (Hylo, 11 Dec 2026) ---

    function test_donation_doesNotMoveThePrice() public {
        (StrategyVault s,) = _live(100_000e6);
        uint256 before = s.convertToAssets(1e18);
        usdc.mint(address(s), 50_000e6);
        assertEq(s.convertToAssets(1e18), before, "outside USDC is not in the price");
        s.harvest();
        assertEq(s.convertToAssets(1e18), before, "locked, not yet released");
        vm.warp(block.timestamp + 7 days / 2);
        assertGt(s.convertToAssets(1e18), before);
        vm.warp(block.timestamp + 7 days);
        assertApproxEqRel(s.totalAssets(), 150_000e6, 0.02e18);
    }

    /// @notice An attacker who sees late premium about to be paid to the strategy
    ///         enters just before, triggers the payment and harvest, and leaves at
    ///         once: he takes nothing.
    function test_attack_enterBeforeJump_leaveAfter_takesNothing() public {
        (StrategyVault s,) = _live(100_000e6);
        address attacker = makeAddr("attacker");
        vm.startPrank(admin);
        _kyc(attacker);
        vm.stopPrank();
        uint256 shares = _deposit(s, attacker, 900_000e6);
        usdc.mint(address(s), 30_000e6); // the jump
        s.harvest();
        uint256 r = shares < s.maxRedeem(attacker) ? shares : s.maxRedeem(attacker);
        vm.prank(attacker);
        uint256 out = s.redeem(r, attacker, attacker);
        assertLe(out, 900_000e6 * r / shares + 1, "no profit in the same block");
    }

    function test_heldVaultPaused_freezesEntriesExitsAndBuys() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.prank(syndicate);
        s.allocate(address(vaultA), 30_000e6, "");
        vm.prank(sentinel);
        compliance.setVaultPaused(address(vaultA), true);
        assertTrue(s.exitsHeld());
        assertEq(s.maxWithdraw(lp1), 0);
        assertEq(s.maxDeposit(lp2), 0);
        vm.prank(syndicate);
        vm.expectRevert(abi.encodeWithSelector(StrategyVault.Strategy__ExitsHeld.selector, address(vaultA)));
        s.allocate(address(vaultA), 1e6, "");
    }

    // --- fees ---

    function test_managementFee_oneYear() public {
        (StrategyVault s,) = _live(100_000e6);
        vm.warp(block.timestamp + 365 days);
        s.accrueFees();
        uint256 feeValue = s.convertToAssets(s.balanceOf(treasury));
        assertApproxEqRel(feeValue, 1_000e6, 0.01e18, "1% of NAV");
    }

    function test_performanceFee_onlyAboveHighWaterMark() public {
        (StrategyVault s,) = _create();
        StrategyVault.Mandate memory m = s.mandate();
        assertEq(m.performanceFeeBps, 1000);
        _publish(s);
        _deposit(s, lp1, 100_000e6);
        s.activate();
        usdc.mint(address(s), 10_000e6);
        s.harvest();
        vm.warp(block.timestamp + 7 days);
        s.accrueFees();
        uint256 feeValue = s.convertToAssets(s.balanceOf(treasury));
        // ~10% of the 10k gain plus ~1%/yr for a week on ~110k.
        assertApproxEqRel(feeValue, 1_000e6 + 21e6, 0.05e18);
        uint256 hwm = s.highWaterMark();
        s.accrueFees();
        assertEq(s.highWaterMark(), hwm);
    }

    // --- fuzz ---

    function testFuzz_depositRedeem_neverProfits(uint256 assets) public {
        assets = bound(assets, 1e6, 800_000e6);
        (StrategyVault s,) = _live(100_000e6);
        uint256 shares = _deposit(s, lp2, assets);
        vm.prank(lp2);
        uint256 out = s.redeem(shares, lp2, lp2);
        assertLe(out, assets);
    }

    function testFuzz_jump_neverPaysSameBlockEntrant(uint256 entry, uint256 jump) public {
        entry = bound(entry, 1e6, 800_000e6);
        jump = bound(jump, 1, 5_000_000e6);
        (StrategyVault s,) = _live(100_000e6);
        uint256 shares = _deposit(s, lp2, entry);
        usdc.mint(address(s), jump);
        s.harvest();
        uint256 r = shares < s.maxRedeem(lp2) ? shares : s.maxRedeem(lp2);
        vm.prank(lp2);
        uint256 out = s.redeem(r, lp2, lp2);
        assertLe(out, entry * r / shares + 1);
    }

    function testFuzz_allocate_respectsMandate(uint256 a, uint256 b) public {
        (StrategyVault s,) = _live(200_000e6);
        a = bound(a, 1, 200_000e6);
        b = bound(b, 1, 200_000e6);
        vm.startPrank(syndicate);
        try s.allocate(address(vaultA), a, "") {} catch {}
        try s.allocate(address(vaultB), b, "") {} catch {}
        vm.stopPrank();
        uint256 nav = s.totalAssets();
        assertLe(s.positionValue(address(vaultA)), nav * 5000 / 10_000 + 1);
        assertLe(s.positionValue(address(vaultB)), nav * 5000 / 10_000 + 1);
        assertGe(s.idleAssets() + 1, nav * 2000 / 10_000);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {PolicyRegistry} from "../src/PolicyRegistry.sol";
import {ClaimReceipt} from "../src/ClaimReceipt.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {VaultDeployer} from "../src/VaultDeployer.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {ProtocolRoles} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {AIAssessor} from "../src/AIAssessor.sol";
import {ClaimManager} from "../src/ClaimManager.sol";

contract VaultFactoryTest is Test {
    MockUSDC public usdc;
    PolicyRegistry public registry;
    ClaimReceipt public claimReceipt;
    VaultFactory public factory;
    ProtocolRoles public protocolRoles;
    ComplianceRegistry public compliance;
    PortfolioRegistry public portfolioRegistry;

    address public admin = makeAddr("admin");
    address public managerA = makeAddr("managerA");
    address public managerB = makeAddr("managerB");
    address public notAdmin = makeAddr("notAdmin");

    function setUp() public {
        vm.startPrank(admin);

        protocolRoles = new ProtocolRoles(admin);
        usdc = new MockUSDC();
        registry = new PolicyRegistry(address(protocolRoles));
        claimReceipt = new ClaimReceipt(address(protocolRoles));
        compliance = new ComplianceRegistry(address(protocolRoles));
        portfolioRegistry = new PortfolioRegistry(address(protocolRoles));
        ClaimManager claimManager = new ClaimManager(
            address(protocolRoles),
            address(portfolioRegistry),
            address(new AIAssessor(address(protocolRoles))),
            address(claimReceipt)
        );

        VaultDeployer vaultDeployer = new VaultDeployer();
        factory = new VaultFactory(
            address(usdc),
            address(protocolRoles),
            address(compliance),
            address(portfolioRegistry),
            address(vaultDeployer),
            address(claimManager),
            address(new ShareTimeLedger())
        );
        vaultDeployer.bindFactory(address(factory));

        // Underwriting Curators: admin (creates vaults in tests) + managers
        protocolRoles.grantRole(protocolRoles.UNDERWRITING_CURATOR_ROLE(), admin);
        protocolRoles.grantRole(protocolRoles.UNDERWRITING_CURATOR_ROLE(), managerA);
        protocolRoles.grantRole(protocolRoles.UNDERWRITING_CURATOR_ROLE(), managerB);

        // Mark the factory as the canonical vault deployer
        protocolRoles.grantRole(protocolRoles.VAULT_FACTORY_ROLE(), address(factory));

        vm.stopPrank();
    }

    function test_createVault() public {
        vm.prank(admin);
        address vault = factory.createVault(
            "NextBlock Balanced Core",
            "nxbBAL",
            "Balanced Core",
            managerA,
            2000, // 20% buffer
            50 // 0.5% fee
        );

        assertTrue(vault != address(0));
        assertTrue(factory.isVault(vault));
        assertEq(factory.getVaultCount(), 1);
    }

    function test_createVault_correctConfig() public {
        vm.prank(admin);
        address vault = factory.createVault("NextBlock Balanced Core", "nxbBAL", "Balanced Core", managerA, 2000, 50);

        InsuranceVault v = InsuranceVault(vault);
        assertEq(v.vaultManager(), managerA);
        assertEq(v.bufferRatioBps(), 2000);
        assertEq(v.managementFeeBps(), 50);
        assertEq(v.owner(), admin); // Owner is msg.sender (admin called via prank)
    }

    function test_createVault_requiresCuratorRole() public {
        // Vault creation is permissioned: caller without UNDERWRITING_CURATOR_ROLE reverts
        bytes32 curatorRole = protocolRoles.UNDERWRITING_CURATOR_ROLE();
        vm.prank(notAdmin);
        vm.expectRevert(
            abi.encodeWithSelector(VaultFactory.VaultFactory__UnauthorizedRole.selector, notAdmin, curatorRole)
        );
        factory.createVault("Community Vault", "nxbCOM", "Community", managerA, 2000, 50);
    }

    function test_createVault_curatorNonOwnerCanCreate() public {
        // A curator that is not the factory owner can create; vault owner = caller
        vm.prank(managerA);
        address vault = factory.createVault("Curator Vault", "nxbCUR", "Curator Vault", managerA, 2000, 50);

        assertTrue(vault != address(0));
        assertTrue(factory.isVault(vault));

        InsuranceVault v = InsuranceVault(vault);
        assertEq(v.owner(), managerA); // Vault owner is the caller, not factory owner
    }

    function test_createVault_managerNotCurator_reverts() public {
        // The designated vault manager must hold UNDERWRITING_CURATOR_ROLE
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.VaultFactory__ManagerNotCurator.selector, notAdmin));
        factory.createVault("Test", "TEST", "Test Vault", notAdmin, 2000, 50);
    }

    function test_createVault_multiple() public {
        vm.startPrank(admin);

        address vaultAAddr =
            factory.createVault("NextBlock Balanced Core", "nxbBAL", "Balanced Core", managerA, 2000, 50);

        address vaultBAddr = factory.createVault("NextBlock DeFi Alpha", "nxbALPHA", "DeFi Alpha", managerB, 1500, 100);

        vm.stopPrank();

        assertEq(factory.getVaultCount(), 2);
        assertTrue(factory.isVault(vaultAAddr));
        assertTrue(factory.isVault(vaultBAddr));

        address[] memory vaults = factory.getVaults();
        assertEq(vaults.length, 2);
        assertEq(vaults[0], vaultAAddr);
        assertEq(vaults[1], vaultBAddr);
    }

    /// @notice A vault mints no claim receipt: only the claim manager does. The
    ///         factory used to register every vault it created as a minter.
    function test_createVault_doesNotMakeTheVaultAReceiptMinter() public {
        vm.prank(admin);
        address vault = factory.createVault("NextBlock Balanced Core", "nxbBAL", "Balanced Core", managerA, 2000, 50);

        assertFalse(claimReceipt.authorizedMinters(vault));
        assertEq(claimReceipt.registrar(), address(0), "the factory holds no power over the receipts");
    }

    function test_createVault_invalidManager() public {
        vm.prank(admin);
        vm.expectRevert(VaultFactory.VaultFactory__InvalidParams.selector);
        factory.createVault("Test", "TEST", "Test Vault", address(0), 2000, 50);
    }

    function test_createVault_invalidBufferRatio() public {
        vm.prank(admin);
        vm.expectRevert(VaultFactory.VaultFactory__InvalidParams.selector);
        factory.createVault(
            "Test",
            "TEST",
            "Test Vault",
            managerA,
            10001,
            50 // > 100%
        );
    }

    function test_getVaults_empty() public view {
        address[] memory vaults = factory.getVaults();
        assertEq(vaults.length, 0);
    }

    function test_getVaultCount() public {
        assertEq(factory.getVaultCount(), 0);

        vm.prank(admin);
        factory.createVault("V1", "V1", "V1", managerA, 2000, 50);
        assertEq(factory.getVaultCount(), 1);
    }

    function test_immutables() public view {
        assertEq(factory.asset(), address(usdc));
    }

    function test_constructor_invalidParams() public {
        vm.startPrank(admin);

        vm.expectRevert(VaultFactory.VaultFactory__InvalidParams.selector);
        new VaultFactory(
            address(0),
            address(protocolRoles),
            address(compliance),
            address(portfolioRegistry),
            address(1),
            address(1),
            address(new ShareTimeLedger())
        );

        vm.expectRevert(VaultFactory.VaultFactory__InvalidParams.selector);
        new VaultFactory(
            address(usdc),
            address(0),
            address(compliance),
            address(portfolioRegistry),
            address(1),
            address(1),
            address(new ShareTimeLedger())
        );

        vm.expectRevert(VaultFactory.VaultFactory__InvalidParams.selector);
        new VaultFactory(
            address(usdc),
            address(protocolRoles),
            address(0),
            address(portfolioRegistry),
            address(1),
            address(1),
            address(new ShareTimeLedger())
        );

        vm.expectRevert(VaultFactory.VaultFactory__InvalidParams.selector);
        new VaultFactory(
            address(usdc),
            address(protocolRoles),
            address(compliance),
            address(0),
            address(1),
            address(1),
            address(new ShareTimeLedger())
        );

        vm.stopPrank();
    }

    function test_event_vaultCreated() public {
        vm.prank(admin);
        vm.expectEmit(false, true, false, true);
        emit VaultFactory.VaultCreated(
            address(0), // We don't know the address yet
            "NextBlock Balanced Core",
            "nxbBAL",
            "Balanced Core",
            managerA,
            2000,
            50
        );
        factory.createVault("NextBlock Balanced Core", "nxbBAL", "Balanced Core", managerA, 2000, 50);
    }
    // =========== VAULT DEPLOYER (EIP-170 split) ===========

    function test_vaultDeployer_onlyBoundFactory() public {
        VaultDeployer dep = factory.vaultDeployer();

        // Direct deploy bypassing the factory's curator gate: rejected.
        InsuranceVault.VaultInitParams memory params = _dummyParams();
        vm.prank(notAdmin);
        vm.expectRevert(abi.encodeWithSelector(VaultDeployer.VaultDeployer__NotFactory.selector, notAdmin));
        dep.deploy(params);

        // Re-binding to a different "factory": rejected (one-shot).
        vm.prank(admin);
        vm.expectRevert(VaultDeployer.VaultDeployer__AlreadyBound.selector);
        dep.bindFactory(notAdmin);
    }

    function test_vaultDeployer_bindGates() public {
        VaultDeployer fresh = new VaultDeployer(); // admin = this test contract

        vm.prank(notAdmin);
        vm.expectRevert(abi.encodeWithSelector(VaultDeployer.VaultDeployer__NotAdmin.selector, notAdmin));
        fresh.bindFactory(notAdmin);

        vm.expectRevert(VaultDeployer.VaultDeployer__InvalidParams.selector);
        fresh.bindFactory(address(0));

        // Unbound deployer: nobody can deploy.
        InsuranceVault.VaultInitParams memory params = _dummyParams();
        vm.expectRevert(abi.encodeWithSelector(VaultDeployer.VaultDeployer__NotFactory.selector, address(this)));
        fresh.deploy(params);
    }

    function _dummyParams() internal returns (InsuranceVault.VaultInitParams memory) {
        return InsuranceVault.VaultInitParams({
            asset: IERC20(address(usdc)),
            name: "X",
            symbol: "X",
            vaultName: "X",
            owner: admin,
            vaultManager: managerA,
            dedicatedCedant: address(0),
            shareLedger: address(new ShareTimeLedger()),
            bufferRatioBps: 2000,
            managementFeeBps: 0,
            protocolRoles: address(protocolRoles),
            complianceRegistry: address(compliance),
            portfolioRegistry: address(portfolioRegistry)
        });
    }

    // --- Vaults provisioned without a syndicate ---

    function test_createUnassignedVaultLeavesTheManagerSlotEmpty() public {
        vm.prank(admin);
        address vault = factory.createUnassignedVault("NextBlock Open Capacity", "nxbOPEN", "Open Capacity", 2000, 0);

        assertTrue(factory.isVault(vault), "tracked like any other vault");
        assertEq(InsuranceVault(vault).vaultManager(), address(0), "no syndicate");
        assertTrue(InsuranceVault(vault).isAwaitingCuration(), "claimable");
    }

    function test_unassignedVaultAppearsInTheVaultList() public {
        uint256 before = factory.getVaultCount();
        vm.prank(admin);
        address vault = factory.createUnassignedVault("Open", "nxbOPEN", "Open", 2000, 0);

        assertEq(factory.getVaultCount(), before + 1);
        address[] memory all = factory.getVaults();
        assertEq(all[all.length - 1], vault, "listed for everyone to see");
    }

    function test_onlyOwnerCanProvisionAnUnassignedVault() public {
        // A curator can create a vault it manages, but cannot mint free capacity
        // for someone else to claim.
        vm.prank(managerA);
        vm.expectRevert();
        factory.createUnassignedVault("Open", "nxbOPEN", "Open", 2000, 0);
    }

    function test_provisionedVaultCanBeTakenIntoCurationAndOnlyOnce() public {
        vm.prank(admin);
        address vault = factory.createUnassignedVault("Open", "nxbOPEN", "Open", 2000, 0);

        vm.prank(admin);
        InsuranceVault(vault).assignSyndicate(managerA);
        assertEq(InsuranceVault(vault).vaultManager(), managerA);

        // The slot is spent: a second syndicate cannot displace the first.
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__AlreadyCurated.selector, managerA));
        InsuranceVault(vault).assignSyndicate(managerB);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {DeployStack} from "../script/DeployStack.s.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {PremiumDistributor} from "../src/PremiumDistributor.sol";
import {VaultAllocator} from "../src/VaultAllocator.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

/// @notice A contract that is not a vault and says it is one: it names whoever asks
///         as its Syndicate and keeps whatever premium it is sent.
contract FakeVaultAttacker {
    address public vaultManager;
    IERC20 internal immutable usdc;

    constructor(address syndicate, IERC20 usdc_) {
        vaultManager = syndicate;
        usdc = usdc_;
    }

    function recordPortfolioPremium(uint256, uint256 amount) external {
        usdc.transferFrom(msg.sender, address(this), amount);
    }
}

/// @title PremiumRouteBindingTest
/// @author Anton Carlo Santoro
/// @notice Who may say which vault receives the premium of a portfolio.
///
///         Binding a portfolio to a vault decides where the providers' share of
///         its premium goes. Any holder of the curator role could bind any
///         portfolio to any address: to a vault somebody else manages, or to a
///         contract that is no vault at all and simply keeps the money.
///
///         Rule: a portfolio is bound only to a vault the factory created, and
///         only by the Syndicate of that vault. Once bound it stays with that
///         vault; moving it, while no premium has been paid, is governance's
///         decision. Governance may also bind, so that a vault with no
///         Syndicate is not left without premium.
contract PremiumRouteBindingTest is Test, ProtocolRoleConstants {
    /// @dev Anvil default key #0: a publicly known test key.
    uint256 internal constant ANVIL_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    DeployStack internal deploy;
    ProtocolRoles internal roles;
    ComplianceRegistry internal compliance;
    PortfolioRegistry internal portfolios;
    PremiumDistributor internal distributor;
    VaultAllocator internal allocator;
    VaultFactory internal factory;
    InsuranceVault internal vaultA;
    InsuranceVault internal vaultB;
    MockUSDC internal usdc;

    address internal governance;
    address internal syndicateA = makeAddr("syndicateA");
    address internal syndicateB = makeAddr("syndicateB");
    address internal sentinel = makeAddr("sentinel");
    address internal committee = makeAddr("committee");
    address internal allocatorKey = makeAddr("allocatorKey");
    address internal oracleNode = makeAddr("oracleNode");
    address internal cedant = makeAddr("cedant");
    address internal kycOperator = makeAddr("kycOperator");
    address internal lp = makeAddr("lp");

    uint256 internal pid;

    function setUp() public {
        governance = vm.addr(ANVIL_PK);
        deploy = new DeployStack();
        deploy.runWithRoles(
            ANVIL_PK,
            false,
            address(0),
            DeployStack.RoleConfig({
                owner: governance,
                curator: syndicateA,
                sentinel: sentinel,
                committee: committee,
                allocatorBot: allocatorKey,
                oracleNode: oracleNode,
                cedant: cedant,
                kycOperator: kycOperator
            })
        );
        roles = deploy.protocolRoles();
        compliance = deploy.compliance();
        portfolios = deploy.portfolioRegistry();
        distributor = deploy.distributor();
        allocator = deploy.allocator();
        factory = deploy.factory();
        vaultA = deploy.vault();
        usdc = deploy.usdc();

        // A second Syndicate with a vault of its own, made by the same factory.
        vm.prank(governance);
        roles.grantRole(UNDERWRITING_CURATOR_ROLE, syndicateB);
        vm.prank(syndicateB);
        vaultB = InsuranceVault(factory.createVault("Vault B", "nbB", "Vault B", syndicateB, 2000, 0));

        pid = _approvedPortfolio();
    }

    function _approvedPortfolio() internal returns (uint256 id) {
        vm.prank(cedant);
        id = portfolios.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "EU Property CAT",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Property CAT",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: 500_000e6,
                cededPremium: 20_000e6,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp + 365 days)
            })
        );
        vm.startPrank(syndicateA);
        portfolios.startReview(id);
        portfolios.approvePortfolio(id, 6_500);
        vm.stopPrank();
    }

    // --- The Syndicate of the vault, and nobody else ----------------------------------

    function test_theDeploymentWiresTheFactoryIntoTheDistributor() public view {
        assertEq(address(distributor.vaultFactory()), address(factory));
        assertEq(vaultA.vaultManager(), syndicateA);
        assertEq(vaultB.vaultManager(), syndicateB);
    }

    function test_theSyndicateOfTheVaultBindsAPortfolioToIt() public {
        vm.expectEmit(true, true, false, false, address(distributor));
        emit PremiumDistributor.PortfolioVaultSet(pid, address(vaultA));
        vm.prank(syndicateA);
        distributor.setPortfolioVault(pid, address(vaultA));

        assertEq(distributor.portfolioVault(pid), address(vaultA));
    }

    /// @notice The scenario of the finding: a curator in good standing binds a
    ///         portfolio to a vault that another Syndicate manages.
    function test_anotherCuratorCannotBindToAVaultItDoesNotManage() public {
        vm.prank(syndicateB);
        vm.expectRevert(
            abi.encodeWithSelector(
                PremiumDistributor.PremiumDistributor__NotVaultSyndicate.selector, syndicateB, address(vaultA)
            )
        );
        distributor.setPortfolioVault(pid, address(vaultA));
    }

    /// @notice Being named in the vault is not enough: the role must still be held.
    function test_aSyndicateThatLostTheCuratorRoleCannotBind() public {
        vm.prank(governance);
        roles.revokeRole(UNDERWRITING_CURATOR_ROLE, syndicateA);

        vm.prank(syndicateA);
        vm.expectRevert(
            abi.encodeWithSelector(
                PremiumDistributor.PremiumDistributor__NotVaultSyndicate.selector, syndicateA, address(vaultA)
            )
        );
        distributor.setPortfolioVault(pid, address(vaultA));
    }

    /// @notice Whoever is neither the Syndicate of the vault nor governance is refused.
    function testFuzz_onlyTheSyndicateOrGovernanceBinds(address caller) public {
        vm.assume(caller != syndicateA && caller != governance);

        vm.prank(caller);
        vm.expectRevert(
            abi.encodeWithSelector(
                PremiumDistributor.PremiumDistributor__NotVaultSyndicate.selector, caller, address(vaultA)
            )
        );
        distributor.setPortfolioVault(pid, address(vaultA));
    }

    // --- Only to a vault the factory created ------------------------------------------

    /// @notice The worse half of the finding: the target is no vault. It names the
    ///         caller as its Syndicate and would keep the premium it is sent.
    function test_noBindingToAContractThatOnlySaysItIsAVault() public {
        FakeVaultAttacker fake = new FakeVaultAttacker(syndicateB, IERC20(address(usdc)));

        vm.prank(syndicateB);
        vm.expectRevert(
            abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__VaultNotRegistered.selector, address(fake))
        );
        distributor.setPortfolioVault(pid, address(fake));
    }

    /// @notice A real vault deployed outside the factory is refused too: the
    ///         factory's list is what makes an address a vault of the protocol.
    function test_aVaultTheFactoryNeverMadeIsRefused() public {
        InsuranceVault outside = new InsuranceVault(
            InsuranceVault.VaultInitParams({
                asset: IERC20(address(usdc)),
                name: "Outside",
                symbol: "nbOUT",
                vaultName: "Outside",
                owner: syndicateB,
                vaultManager: syndicateB,
                dedicatedCedant: address(0),
                shareLedger: address(new ShareTimeLedger()),
                bufferRatioBps: 2_000,
                managementFeeBps: 0,
                performanceFeeBps: 0,
                hurdleBps: 0,
                protocolRoles: address(roles),
                complianceRegistry: address(compliance),
                portfolioRegistry: address(portfolios)
            })
        );

        vm.prank(syndicateB);
        vm.expectRevert(
            abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__VaultNotRegistered.selector, address(outside))
        );
        distributor.setPortfolioVault(pid, address(outside));
    }

    /// @notice Until governance has named the factory, nothing is a vault.
    function test_withoutAFactoryNothingBinds() public {
        PremiumDistributor fresh = new PremiumDistributor(address(usdc), address(roles), address(portfolios));

        vm.prank(syndicateA);
        vm.expectRevert(
            abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__VaultNotRegistered.selector, address(vaultA))
        );
        fresh.setPortfolioVault(pid, address(vaultA));
    }

    function test_setVaultFactory_onlyGovernance() public {
        PremiumDistributor fresh = new PremiumDistributor(address(usdc), address(roles), address(portfolios));

        vm.prank(syndicateA);
        vm.expectRevert(
            abi.encodeWithSelector(
                PremiumDistributor.PremiumDistributor__UnauthorizedRole.selector, syndicateA, OWNER_ROLE
            )
        );
        fresh.setVaultFactory(address(factory));

        vm.prank(governance);
        vm.expectRevert(PremiumDistributor.PremiumDistributor__InvalidParams.selector);
        fresh.setVaultFactory(address(0));

        vm.expectEmit(true, false, false, false, address(fresh));
        emit PremiumDistributor.VaultFactorySet(address(factory));
        vm.prank(governance);
        fresh.setVaultFactory(address(factory));
        assertEq(address(fresh.vaultFactory()), address(factory));
    }

    // --- A bound portfolio stays where it is ---------------------------------------------

    function test_aBoundPortfolioIsNotTakenByAnotherSyndicate() public {
        vm.prank(syndicateA);
        distributor.setPortfolioVault(pid, address(vaultA));

        vm.prank(syndicateB);
        vm.expectRevert(
            abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__AlreadyBound.selector, pid, address(vaultA))
        );
        distributor.setPortfolioVault(pid, address(vaultB));

        assertEq(distributor.portfolioVault(pid), address(vaultA));
    }

    function test_governanceMovesABindingWhileNoPremiumWasPaid() public {
        vm.prank(syndicateA);
        distributor.setPortfolioVault(pid, address(vaultA));

        vm.prank(governance);
        distributor.setPortfolioVault(pid, address(vaultB));

        assertEq(distributor.portfolioVault(pid), address(vaultB));
    }

    /// @notice A vault with no Syndicate can be bound by governance and by nobody else.
    function test_governanceBindsWhereThereIsNoSyndicate() public {
        vm.prank(governance);
        address open = factory.createUnassignedVault("Open", "nbOPEN", "Open", 2000, 0);

        vm.prank(syndicateA);
        vm.expectRevert(
            abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__NotVaultSyndicate.selector, syndicateA, open)
        );
        distributor.setPortfolioVault(pid, open);

        vm.prank(governance);
        distributor.setPortfolioVault(pid, open);
        assertEq(distributor.portfolioVault(pid), open);
    }

    /// @notice Governance, too, binds only to a vault of the factory.
    function test_governanceCannotBindToAnUnregisteredAddress() public {
        FakeVaultAttacker fake = new FakeVaultAttacker(governance, IERC20(address(usdc)));

        vm.prank(governance);
        vm.expectRevert(
            abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__VaultNotRegistered.selector, address(fake))
        );
        distributor.setPortfolioVault(pid, address(fake));
    }

    // --- End to end: the premium reaches the vault of the Syndicate that bound it ---------

    function test_thePremiumReachesTheVaultThatWasBound_andThenNothingMovesIt() public {
        vm.prank(syndicateA);
        portfolios.activatePortfolio(pid);
        vm.prank(syndicateA);
        distributor.setPortfolioVault(pid, address(vaultA));

        // Capital, then a line: the vault takes premium only where it holds one.
        vm.startPrank(kycOperator);
        compliance.setWhitelist(lp, true);
        compliance.setKycExpiry(lp, uint64(block.timestamp + 365 days));
        vm.stopPrank();
        usdc.mint(lp, 200_000e6);
        vm.startPrank(lp);
        usdc.approve(address(vaultA), 200_000e6);
        vaultA.deposit(200_000e6, lp);
        vm.stopPrank();
        vm.startPrank(allocatorKey);
        allocator.executeAllocation(allocator.proposeAllocation(address(vaultA), pid, 50_000e6));
        vm.stopPrank();

        usdc.mint(cedant, 20_000e6);
        vm.startPrank(cedant);
        usdc.approve(address(distributor), 20_000e6);
        distributor.receivePremium(pid, 20_000e6);
        vm.stopPrank();

        (, uint256 lpQuota,,) = distributor.premiumAccounting(pid);
        assertGt(lpQuota, 0);
        assertEq(vaultA.portfolioPremium(pid), lpQuota, "the providers' share reached the bound vault");
        assertEq(vaultB.portfolioPremium(pid), 0);

        // Paid: the binding is final, for governance as for anyone.
        vm.prank(governance);
        vm.expectRevert(
            abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__VaultChangeAfterFunding.selector, pid)
        );
        distributor.setPortfolioVault(pid, address(vaultB));
    }
}

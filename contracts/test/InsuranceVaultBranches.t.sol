// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ProtocolRoles} from "../src/ProtocolRoles.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";

/// @title InsuranceVaultBranchesTest
/// @author Anton Carlo Santoro
/// @notice Targeted branch coverage for guard paths the main suites do not
///         exercise: constructor params, zero-amount reverts on every
///         premium/allocation/claim entry point and claim-reserve underflows.
contract InsuranceVaultBranchesTest is Test {
    ProtocolRoles public protocolRoles;
    ComplianceRegistry public compliance;
    PortfolioRegistry public portfolioRegistry;
    MockUSDC public usdc;
    InsuranceVault public vault;

    address public admin = makeAddr("admin");
    address public managerA = makeAddr("managerA");
    address public allocator = makeAddr("allocator");
    address public cedant = makeAddr("cedant");
    address public claimMgr = makeAddr("claimManager");
    address public lp = makeAddr("institutionalLP");

    uint256 constant BUFFER_2000 = 2000; // 20%
    uint256 constant FEE_50 = 50; // 0.5%

    function setUp() public {
        vm.startPrank(admin);
        protocolRoles = new ProtocolRoles(admin);
        usdc = new MockUSDC();
        compliance = new ComplianceRegistry(address(protocolRoles));
        portfolioRegistry = new PortfolioRegistry(address(protocolRoles));

        protocolRoles.grantRole(protocolRoles.UNDERWRITING_CURATOR_ROLE(), managerA);
        protocolRoles.grantRole(protocolRoles.UNDERWRITING_CURATOR_ROLE(), admin);
        protocolRoles.grantRole(protocolRoles.ALLOCATOR_ROLE(), allocator);
        protocolRoles.grantRole(protocolRoles.AUTHORIZED_CEDANT_ROLE(), cedant);
        protocolRoles.grantRole(protocolRoles.PREMIUM_DEPOSITOR_ROLE(), admin);
        protocolRoles.grantRole(protocolRoles.KYC_OPERATOR_ROLE(), admin);

        compliance.setWhitelist(lp, true);
        compliance.setKycExpiry(lp, uint64(block.timestamp + 3650 days));

        vault = new InsuranceVault(_params(address(protocolRoles)));
        vault.setVaultAllocator(allocator);
        vault.setClaimManager(claimMgr);

        usdc.mint(lp, 1_000_000e6);
        usdc.mint(admin, 1_000_000e6);
        vm.stopPrank();
    }

    function _params(address roles_) internal returns (InsuranceVault.VaultInitParams memory) {
        return InsuranceVault.VaultInitParams({
            asset: IERC20(address(usdc)),
            name: "NextBlock Balanced Core",
            symbol: "nbUSDC-BAL",
            vaultName: "Balanced Core",
            owner: admin,
            vaultManager: managerA,
            dedicatedCedant: address(0),
            shareLedger: address(new ShareTimeLedger()),
            bufferRatioBps: BUFFER_2000,
            managementFeeBps: FEE_50,
            performanceFeeBps: 0,
            hurdleBps: 0,
            protocolRoles: roles_,
            complianceRegistry: address(compliance),
            portfolioRegistry: address(portfolioRegistry)
        });
    }

    function _approvedPortfolio() internal returns (uint256 pid) {
        vm.prank(cedant);
        pid = portfolioRegistry.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "EU Property CAT QS 2026",
                metadataURI: "ipfs://QmDocs",
                documentHash: keccak256("docs"),
                lineOfBusiness: "Property CAT",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: 100_000e6,
                cededPremium: 10_000e6,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp + 365 days)
            })
        );
        vm.prank(admin);
        portfolioRegistry.startReview(pid);
        vm.prank(admin);
        portfolioRegistry.approvePortfolio(pid, 6_500);
    }

    function _deposit(address who, uint256 amount) internal {
        vm.startPrank(who);
        usdc.approve(address(vault), amount);
        vault.deposit(amount, who);
        vm.stopPrank();
    }

    // --- Constructor ---

    function test_constructor_revertsOnZeroProtocolRoles() public {
        InsuranceVault.VaultInitParams memory p = _params(address(0));
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        new InsuranceVault(p);
    }

    // --- maxMint ---

    function test_maxMint_unlimitedWithoutCap_thenFiniteWithCap() public {
        assertEq(vault.maxMint(lp), type(uint256).max, "uncapped maxMint is unlimited");

        vm.prank(admin);
        vault.setDepositCap(100_000e6);
        assertLt(vault.maxMint(lp), type(uint256).max, "capped maxMint converts to shares");
    }

    // --- Zero-amount guards on premium and allocation entry points ---

    function test_allocateToPortfolio_revertsOnZeroAmount() public {
        vm.prank(allocator);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        vault.allocateToPortfolio(1, 0);
    }

    function test_deallocateFromPortfolio_revertsOnZeroAmount() public {
        vm.prank(allocator);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        vault.deallocateFromPortfolio(1, 0);
    }

    function test_recordPortfolioPremium_revertsOnZeroAmount() public {
        vm.prank(admin);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        vault.recordPortfolioPremium(1, 0);
    }

    function test_recordPortfolioPremium_revertsWhenNotAllocatable() public {
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__PortfolioNotAllocatable.selector, 999));
        vault.recordPortfolioPremium(999, 1_000e6);
    }

    // --- Claim reserve guards (claim manager only paths) ---

    function test_reservePortfolioClaim_revertsOnZeroAmount() public {
        vm.prank(claimMgr);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        vault.reservePortfolioClaim(1, 1, 0);
    }

    function test_releasePortfolioClaimReserve_revertsOnZeroAmount() public {
        vm.prank(claimMgr);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        vault.releasePortfolioClaimReserve(1, 1, 0);
    }

    function test_releasePortfolioClaimReserve_revertsOnUnderflow() public {
        vm.prank(claimMgr);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__ClaimReserveUnderflow.selector, 5, 0));
        vault.releasePortfolioClaimReserve(1, 1, 5);
    }

    function test_payPortfolioClaim_revertsOnZeroRecipient() public {
        vm.prank(claimMgr);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        vault.payPortfolioClaim(1, 1, address(0), 5);
    }

    function test_payPortfolioClaim_revertsOnZeroAmount() public {
        vm.prank(claimMgr);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        vault.payPortfolioClaim(1, 1, cedant, 0);
    }

    function test_payPortfolioClaim_revertsOnUnderflow() public {
        vm.prank(claimMgr);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__ClaimReserveUnderflow.selector, 5, 0));
        vault.payPortfolioClaim(1, 1, cedant, 5);
    }

    // --- Portfolio unearned premium with zero recorded premium ---

    function test_totalAssets_skipsPortfoliosWithoutPremium() public {
        uint256 deposit_ = 100_000e6;
        _deposit(lp, deposit_);
        uint256 portfolioId = _approvedPortfolio();

        vm.prank(allocator);
        vault.allocateToPortfolio(portfolioId, 10_000e6);

        // No premium recorded for the portfolio: unearned must be zero and
        // totalAssets must still equal the LP deposit.
        assertEq(vault.totalAssets(), deposit_, "no phantom premium in NAV");
    }
}

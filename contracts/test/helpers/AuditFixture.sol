// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ProtocolRoles} from "../../src/ProtocolRoles.sol";
import {ShareTimeLedger} from "../../src/ShareTimeLedger.sol";
import {ComplianceRegistry} from "../../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../../src/PortfolioRegistry.sol";
import {PolicyRegistry} from "../../src/PolicyRegistry.sol";
import {ClaimReceipt} from "../../src/ClaimReceipt.sol";
import {MockUSDC} from "../../src/MockUSDC.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {AIAssessor} from "../../src/AIAssessor.sol";
import {ClaimManager} from "../../src/ClaimManager.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";

/// @title AuditFixture
/// @author Anton Carlo Santoro
/// @notice One vault with its registries, claim manager and redemption queue, two
///         Liquidity Providers with 600,000 USDC each deposited, and an active
///         portfolio with a 500,000 USDC cover on which the vault holds a
///         100,000 USDC line. The regression tests of the pre-mainnet review
///         start from here.
abstract contract AuditFixture is Test {
    ProtocolRoles internal roles;
    ComplianceRegistry internal compliance;
    PortfolioRegistry internal portfolios;
    PolicyRegistry internal policies;
    ClaimReceipt internal receipts;
    MockUSDC internal usdc;
    AIAssessor internal assessor;
    ClaimManager internal claims;
    InsuranceVault internal vault;
    RedemptionQueue internal queue;

    address internal admin = makeAddr("admin");
    address internal curator = makeAddr("curator");
    address internal committee = makeAddr("committee");
    address internal allocator = makeAddr("allocator");
    address internal sentinel = makeAddr("sentinel");
    address internal cedant = makeAddr("cedant");
    address internal lpA = makeAddr("lpA");
    address internal lpB = makeAddr("lpB");
    address internal stranger = makeAddr("stranger");
    address internal sanctioned = makeAddr("sanctioned");

    uint256 internal pid;

    uint256 internal constant COVERAGE = 500_000e6;
    uint256 internal constant ALLOCATION = 100_000e6;
    uint256 internal constant LP_DEPOSIT = 600_000e6;
    bytes32 internal constant EVIDENCE = keccak256("loss");

    function setUp() public virtual {
        vm.startPrank(admin);
        roles = new ProtocolRoles(admin);
        usdc = new MockUSDC();
        policies = new PolicyRegistry(address(roles));
        receipts = new ClaimReceipt(address(roles));
        compliance = new ComplianceRegistry(address(roles));
        portfolios = new PortfolioRegistry(address(roles));
        assessor = new AIAssessor(address(roles));
        claims = new ClaimManager(address(roles), address(portfolios), address(assessor), address(receipts));

        roles.grantRole(roles.UNDERWRITING_CURATOR_ROLE(), curator);
        roles.grantRole(roles.UNDERWRITING_CURATOR_ROLE(), admin);
        roles.grantRole(roles.AUTHORIZED_CEDANT_ROLE(), cedant);
        roles.grantRole(roles.CLAIMS_COMMITTEE_ROLE(), committee);
        roles.grantRole(roles.KYC_OPERATOR_ROLE(), admin);
        roles.grantRole(roles.SENTINEL_ROLE(), sentinel);
        roles.grantRole(roles.ALLOCATOR_ROLE(), allocator);

        vault = new InsuranceVault(
            InsuranceVault.VaultInitParams({
                asset: IERC20(address(usdc)),
                name: "nbUSDC",
                symbol: "nbUSDC",
                vaultName: "Audit",
                owner: admin,
                vaultManager: curator,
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
        vault.setClaimManager(address(claims));
        vault.setVaultAllocator(allocator);
        receipts.setAuthorizedMinter(address(claims), true);

        queue = new RedemptionQueue(address(roles), address(vault), 7 days);
        compliance.setApprovedVenue(address(queue), true);
        compliance.setExitQueue(address(vault), address(queue));

        address[2] memory lps = [lpA, lpB];
        for (uint256 i = 0; i < lps.length; i++) {
            compliance.setWhitelist(lps[i], true);
            compliance.setKycExpiry(lps[i], uint64(block.timestamp + 3650 days));
            usdc.mint(lps[i], LP_DEPOSIT);
        }
        usdc.mint(stranger, LP_DEPOSIT);
        vm.stopPrank();

        vm.prank(sentinel);
        compliance.setBlocked(sanctioned, true);

        vm.prank(cedant);
        pid = portfolios.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "EU Property CAT",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Property CAT",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: COVERAGE,
                cededPremium: 20_000e6,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp + 365 days)
            })
        );
        vm.startPrank(admin);
        portfolios.startReview(pid);
        portfolios.approvePortfolio(pid, 6_500);
        portfolios.activatePortfolio(pid);
        vm.stopPrank();

        for (uint256 i = 0; i < lps.length; i++) {
            vm.startPrank(lps[i]);
            usdc.approve(address(vault), LP_DEPOSIT);
            vault.deposit(LP_DEPOSIT, lps[i]);
            vm.stopPrank();
        }

        // The vault takes a 100k line on a 500k portfolio.
        vm.prank(allocator);
        vault.allocateToPortfolio(pid, ALLOCATION);
    }

    function _whitelist(address who) internal {
        vm.startPrank(admin);
        compliance.setWhitelist(who, true);
        compliance.setKycExpiry(who, uint64(block.timestamp + 3650 days));
        vm.stopPrank();
    }

    function _fund(address who, uint256 amount) internal {
        vm.prank(admin);
        usdc.mint(who, amount);
    }
}

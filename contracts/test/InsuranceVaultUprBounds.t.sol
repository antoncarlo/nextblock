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

/// @title InsuranceVaultUprBoundsTest
/// @author Anton Carlo Santoro
/// @notice The unearned-premium sum is bounded: the vault iterates at most
///         MAX_PREMIUM_PORTFOLIOS portfolios, a portfolio past its cover leaves
///         the iterated set and frees its slot, and the unearned premium never
///         exceeds the premium received.
contract InsuranceVaultUprBoundsTest is Test {
    ProtocolRoles internal protocolRoles;
    ComplianceRegistry internal compliance;
    PortfolioRegistry internal portfolioRegistry;
    MockUSDC internal usdc;
    InsuranceVault internal vault;

    address internal admin = makeAddr("admin");
    address internal managerA = makeAddr("managerA");
    address internal allocator = makeAddr("allocator");
    address internal cedant = makeAddr("cedant");
    address internal lp = makeAddr("institutionalLP");

    uint256 internal constant COVERAGE = 50_000e6;
    uint256 internal constant LINE = 1_000e6;
    uint256 internal constant PREMIUM = 2_500e6;
    uint256 internal constant NINETY_DAYS = 90 days;

    function setUp() public {
        vm.startPrank(admin);
        protocolRoles = new ProtocolRoles(admin);
        usdc = new MockUSDC();
        compliance = new ComplianceRegistry(address(protocolRoles));
        portfolioRegistry = new PortfolioRegistry(address(protocolRoles));

        protocolRoles.grantRole(protocolRoles.UNDERWRITING_CURATOR_ROLE(), managerA);
        protocolRoles.grantRole(protocolRoles.UNDERWRITING_CURATOR_ROLE(), admin);
        protocolRoles.grantRole(protocolRoles.AUTHORIZED_CEDANT_ROLE(), cedant);
        protocolRoles.grantRole(protocolRoles.PREMIUM_DEPOSITOR_ROLE(), admin);
        protocolRoles.grantRole(protocolRoles.KYC_OPERATOR_ROLE(), admin);
        compliance.setWhitelist(lp, true);
        compliance.setKycExpiry(lp, uint64(block.timestamp + 3650 days));

        vault = new InsuranceVault(
            InsuranceVault.VaultInitParams({
                asset: IERC20(address(usdc)),
                name: "NextBlock Balanced Core",
                symbol: "nbUSDC-BAL",
                vaultName: "Balanced Core",
                owner: admin,
                vaultManager: managerA,
                dedicatedCedant: address(0),
                shareLedger: address(new ShareTimeLedger()),
                bufferRatioBps: 2000,
                managementFeeBps: 50,
                protocolRoles: address(protocolRoles),
                complianceRegistry: address(compliance),
                portfolioRegistry: address(portfolioRegistry)
            })
        );
        vault.setVaultAllocator(allocator);
        usdc.mint(admin, 100_000_000e6);
        usdc.approve(address(vault), type(uint256).max);
        usdc.mint(lp, 10_000_000e6);
        vm.stopPrank();

        // Capital for the lines: a premium is taken only where the vault holds one.
        vm.startPrank(lp);
        usdc.approve(address(vault), 10_000_000e6);
        vault.deposit(10_000_000e6, lp);
        vm.stopPrank();
    }

    /// @dev An approved 90-day portfolio on which the vault holds a line.
    function _newPortfolioWithLine() internal returns (uint256 pid) {
        vm.prank(cedant);
        pid = portfolioRegistry.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "Commercial Fire",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Property",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: COVERAGE,
                cededPremium: PREMIUM,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp + NINETY_DAYS)
            })
        );
        vm.startPrank(admin);
        portfolioRegistry.startReview(pid);
        portfolioRegistry.approvePortfolio(pid, 6_500);
        vm.stopPrank();
        vm.prank(allocator);
        vault.allocateToPortfolio(pid, LINE);
    }

    function _fund(uint256 pid, uint256 amount) internal {
        vm.prank(admin);
        vault.recordPortfolioPremium(pid, amount);
    }

    function _upr() internal view returns (uint256 upr) {
        (, upr,,,,,,) = vault.getVaultAccounting();
    }

    // --- Bound enforcement ---

    /// @notice The set of portfolios earning premium holds MAX_PREMIUM_PORTFOLIOS and
    ///         no more: the premium of one further portfolio is refused.
    function test_recordPremium_revertsWhenQueueFull() public {
        uint256 max = vault.MAX_PREMIUM_PORTFOLIOS();
        uint256 first = _newPortfolioWithLine();
        _fund(first, PREMIUM);
        for (uint256 i = 1; i < max; i++) {
            _fund(_newPortfolioWithLine(), PREMIUM);
        }

        uint256 overflow = _newPortfolioWithLine();
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__PremiumQueueFull.selector, max));
        vault.recordPortfolioPremium(overflow, PREMIUM);

        // A portfolio already in the set is not a new entry: its premium is taken.
        _fund(first, PREMIUM);
    }

    /// @notice The cap is on portfolios earning premium AT THE SAME TIME, not on
    ///         those of a lifetime: once the covers have ended their slots are
    ///         freed, and as many again are accepted.
    function test_activeCap_rolloverBeyondTheCapOverALifetime() public {
        uint256 max = vault.MAX_PREMIUM_PORTFOLIOS();
        for (uint256 i = 0; i < max; i++) {
            _fund(_newPortfolioWithLine(), PREMIUM);
        }
        uint256 blocked = _newPortfolioWithLine();
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__PremiumQueueFull.selector, max));
        vault.recordPortfolioPremium(blocked, PREMIUM);

        vm.warp(block.timestamp + NINETY_DAYS + 1);
        assertEq(_upr(), 0, "every cover has ended: nothing is left to earn");

        // The next state change prunes the ended covers; a full fresh batch goes in.
        for (uint256 i = 0; i < max; i++) {
            _fund(_newPortfolioWithLine(), PREMIUM);
        }

        assertEq(_upr(), max * PREMIUM, "only the fresh batch is unearned");
        assertEq(vault.getAllocatedPortfolios().length, 2 * max + 1, "the record keeps every portfolio written on");
    }

    // --- Accumulator ---

    function test_totalPremiumReceived_accumulates() public {
        uint256 pid = _newPortfolioWithLine();
        _fund(pid, PREMIUM);
        assertEq(vault.totalPremiumReceived(), PREMIUM, "premium accumulated");
        _fund(pid, PREMIUM);
        assertEq(vault.totalPremiumReceived(), 2 * PREMIUM, "second collection accumulated");
    }

    /// @notice The unearned premium is the conservative liability and never exceeds
    ///         the premium received, at any point of the cover.
    function test_upr_neverExceedsPremiumReceived() public {
        uint256 pid = _newPortfolioWithLine();
        _fund(pid, PREMIUM);

        uint256 upr0 = _upr();
        assertEq(upr0, PREMIUM, "a premium just collected is wholly unearned");

        vm.warp(block.timestamp + 45 days);
        uint256 uprMid = _upr();
        assertLe(uprMid, vault.totalPremiumReceived(), "upr <= received mid-cover");
        assertApproxEqAbs(uprMid, PREMIUM / 2, 1, "half the cover, half the premium");
    }

    // --- Pruning: a portfolio past its cover leaves the set ---

    function test_expiredPortfolio_prunedAndUprZero() public {
        uint256 pid = _newPortfolioWithLine();
        _fund(pid, PREMIUM);

        vm.warp(block.timestamp + NINETY_DAYS + 1);
        assertEq(_upr(), 0, "the ended cover contributes nothing, pruned or not");

        // A state-changing call prunes it; only the fresh premium remains unearned.
        _fund(_newPortfolioWithLine(), PREMIUM);

        assertEq(_upr(), PREMIUM, "only the running cover's premium is unearned");
        assertLe(_upr(), vault.totalPremiumReceived(), "upr <= received after the prune");
    }

    // --- Fuzz: the unearned premium stays within [0, premium received] ---

    function testFuzz_uprBoundedAcrossTime(uint256 fundAmount, uint256 warpSecs) public {
        fundAmount = bound(fundAmount, 1e6, 1_000_000e6);
        warpSecs = bound(warpSecs, 0, 200 days);

        uint256 pid = _newPortfolioWithLine();
        _fund(pid, fundAmount);

        vm.warp(block.timestamp + warpSecs);

        uint256 upr = _upr();
        assertLe(upr, vault.totalPremiumReceived(), "upr never exceeds received");
        assertLe(upr, fundAmount, "upr never exceeds the single premium");
        if (warpSecs >= NINETY_DAYS) assertEq(upr, 0, "nothing is unearned once the cover has ended");
    }
}

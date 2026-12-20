// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {ProtocolRoles} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title InsuranceVaultTest
/// @author Anton Carlo Santoro
/// @notice The vault's own behaviour, on the only path it has: capital comes in from
///         Liquidity Providers, a line is written on a ceded portfolio, the premium
///         of that portfolio is collected and earned over the cover, and fees accrue
///         with time.
/// @dev The fixture: a seed provider holds 100,000 USDC in the vault, the vault holds
///      a 50,000 USDC line on a one-year portfolio, and 6,100 USDC of premium was
///      collected as the cover began, so all of it is still unearned.
contract InsuranceVaultTest is Test {
    uint256 internal constant SEED = 100_000e6;
    uint256 internal constant LINE = 50_000e6;
    uint256 internal constant PREMIUM = 6_100e6;
    uint256 internal constant COVER = 365 days;

    MockUSDC public usdc;
    InsuranceVault public vaultA;
    ProtocolRoles public protocolRoles;
    ComplianceRegistry public compliance;
    PortfolioRegistry public portfolioRegistry;

    address public admin = makeAddr("admin");
    address public managerA = makeAddr("managerA");
    address public allocator = makeAddr("allocator");
    address public seedLp = makeAddr("seedLp");
    address public investor = makeAddr("investor");
    address public nobody = makeAddr("nobody");

    uint256 internal pid;
    uint256 internal inception;

    function setUp() public {
        vm.startPrank(admin);

        protocolRoles = new ProtocolRoles(admin);
        usdc = new MockUSDC();
        compliance = new ComplianceRegistry(address(protocolRoles));
        portfolioRegistry = new PortfolioRegistry(address(protocolRoles));

        protocolRoles.grantRole(protocolRoles.KYC_OPERATOR_ROLE(), admin);
        protocolRoles.grantRole(protocolRoles.UNDERWRITING_CURATOR_ROLE(), managerA);
        protocolRoles.grantRole(protocolRoles.UNDERWRITING_CURATOR_ROLE(), admin);
        protocolRoles.grantRole(protocolRoles.AUTHORIZED_CEDANT_ROLE(), admin);
        protocolRoles.grantRole(protocolRoles.PREMIUM_DEPOSITOR_ROLE(), admin);

        vaultA = _newVault();
        vaultA.setVaultAllocator(allocator);

        address[2] memory lps = [seedLp, investor];
        for (uint256 i = 0; i < lps.length; i++) {
            compliance.setWhitelist(lps[i], true);
            compliance.setKycExpiry(lps[i], uint64(block.timestamp + 3650 days));
        }

        inception = block.timestamp;
        pid = _submitPortfolio();
        portfolioRegistry.startReview(pid);
        portfolioRegistry.approvePortfolio(pid, 6_500);
        portfolioRegistry.activatePortfolio(pid);

        usdc.mint(seedLp, SEED);
        usdc.mint(investor, 100_000e6);
        usdc.mint(admin, PREMIUM);
        vm.stopPrank();

        vm.startPrank(seedLp);
        usdc.approve(address(vaultA), SEED);
        vaultA.deposit(SEED, seedLp);
        vm.stopPrank();

        vm.prank(allocator);
        vaultA.allocateToPortfolio(pid, LINE);

        vm.startPrank(admin);
        usdc.approve(address(vaultA), PREMIUM);
        vaultA.recordPortfolioPremium(pid, PREMIUM);
        vm.stopPrank();
    }

    /// @dev A one-year portfolio with a 500,000 USDC cover, submitted by the caller.
    function _submitPortfolio() internal returns (uint256) {
        return portfolioRegistry.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "EU Property CAT",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Property CAT",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: 500_000e6,
                cededPremium: PREMIUM,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp + COVER)
            })
        );
    }

    function _newVault() internal returns (InsuranceVault) {
        return new InsuranceVault(
            InsuranceVault.VaultInitParams({
                asset: IERC20(address(usdc)),
                name: "NextBlock Balanced Core",
                symbol: "nxbBAL",
                vaultName: "Balanced Core",
                owner: admin,
                vaultManager: managerA,
                dedicatedCedant: address(0),
                shareLedger: address(new ShareTimeLedger()),
                bufferRatioBps: 2000, // 20% buffer
                managementFeeBps: 50, // 0.5% management fee
                performanceFeeBps: 0,
                hurdleBps: 0,
                protocolRoles: address(protocolRoles),
                complianceRegistry: address(compliance),
                portfolioRegistry: address(portfolioRegistry)
            })
        );
    }

    function _upr() internal view returns (uint256 upr) {
        (, upr,,,,,,) = vaultA.getVaultAccounting();
    }

    function _investorDeposits(uint256 amount) internal returns (uint256 shares) {
        vm.startPrank(investor);
        usdc.approve(address(vaultA), amount);
        shares = vaultA.deposit(amount, investor);
        vm.stopPrank();
    }

    // =========== DEPOSIT / WITHDRAW ===========

    function test_deposit() public {
        uint256 shares = _investorDeposits(10_000e6);

        assertGt(shares, 0);
        assertEq(vaultA.balanceOf(investor), shares);
    }

    /// @notice A deposit raises the net assets by what was deposited: the premium in
    ///         the vault is unearned, and belongs to nobody yet.
    function test_deposit_sharePrice() public {
        _investorDeposits(10_000e6);

        assertApproxEqAbs(vaultA.totalAssets(), SEED + 10_000e6, 10);
    }

    function test_withdraw() public {
        _investorDeposits(10_000e6);

        uint256 maxW = vaultA.maxWithdraw(investor);
        assertGt(maxW, 0);

        uint256 balBefore = usdc.balanceOf(investor);
        vm.prank(investor);
        vaultA.withdraw(maxW, investor, investor);

        assertEq(usdc.balanceOf(investor) - balBefore, maxW);
    }

    /// @notice What may be withdrawn never reaches the unearned premium, nor the
    ///         capital committed to a line.
    function test_maxWithdraw_bufferEnforcement() public {
        _investorDeposits(10_000e6);

        uint256 maxW = vaultA.maxWithdraw(investor);
        uint256 upr = _upr();
        assertEq(upr, PREMIUM, "the premium is wholly unearned as the cover begins");
        assertEq(vaultA.totalPortfolioAllocated(), LINE);
        assertLe(maxW, usdc.balanceOf(address(vaultA)) - upr - LINE);
        assertGt(maxW, 0);
    }

    function test_withdraw_exceedsBuffer_reverts() public {
        _investorDeposits(10_000e6);
        uint256 maxW = vaultA.maxWithdraw(investor);

        vm.prank(investor);
        vm.expectRevert();
        vaultA.withdraw(maxW + 1, investor, investor);
    }

    /// @notice With `_decimalsOffset = 12`, the virtual shares keep the first deposit
    ///         of an empty vault priced at one share per USDC, however small it is.
    function test_firstDeposit_inflationAttack() public {
        vm.prank(admin);
        InsuranceVault fresh = _newVault();

        vm.startPrank(investor);
        usdc.approve(address(fresh), 1e6);
        uint256 shares = fresh.deposit(1e6, investor);
        vm.stopPrank();

        assertApproxEqRel(shares, 1e18, 0.01e18);
    }

    function test_decimalsOffset_firstDeposit() public {
        vm.prank(admin);
        InsuranceVault fresh = _newVault();

        vm.startPrank(investor);
        usdc.approve(address(fresh), 10_000e6);
        uint256 shares = fresh.deposit(10_000e6, investor);
        vm.stopPrank();

        assertApproxEqRel(shares, 10_000e18, 0.01e18);
    }

    // =========== PREMIUM ===========

    /// @notice As the cover begins nothing of the premium is earned: the net assets
    ///         are the capital of the providers and nothing more.
    function test_unearnedPremium_day0() public view {
        assertEq(vaultA.totalAssets(), SEED);
        assertEq(usdc.balanceOf(address(vaultA)), SEED + PREMIUM);
    }

    /// @notice Half the cover gone, half the premium is earned, less the fee accrued.
    function test_unearnedPremium_halfCover() public {
        vm.warp(inception + COVER / 2);

        uint256 assets = vaultA.totalAssets();
        assertGt(assets, SEED);
        assertLe(assets, SEED + PREMIUM / 2);
        // The fee on half a year at 0.5% of about 100,000 is about 250.
        assertApproxEqAbs(assets, SEED + PREMIUM / 2, 300e6);
    }

    function test_totalAssets_increasesWithTime() public {
        uint256 assetsBefore = vaultA.totalAssets();

        vm.warp(inception + 30 days);

        assertGt(vaultA.totalAssets(), assetsBefore);
    }

    /// @notice Collecting a premium is open to the role, and to the role alone.
    function test_recordPortfolioPremium_onlyTheRole() public {
        address depositor = makeAddr("depositor");
        vm.prank(admin);
        usdc.mint(depositor, 1_000e6);

        vm.startPrank(depositor);
        usdc.approve(address(vaultA), 1_000e6);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__UnauthorizedCaller.selector, depositor));
        vaultA.recordPortfolioPremium(pid, 1_000e6);
        vm.stopPrank();

        // The role id is read first: it is itself an external call, and would
        // otherwise consume the prank meant for grantRole.
        bytes32 depositorRole = protocolRoles.PREMIUM_DEPOSITOR_ROLE();
        vm.prank(admin);
        protocolRoles.grantRole(depositorRole, depositor);

        vm.prank(depositor);
        vaultA.recordPortfolioPremium(pid, 1_000e6);

        assertEq(vaultA.portfolioPremium(pid), PREMIUM + 1_000e6, "premium booked once the role is held");
    }

    /// @notice No premium is taken for a portfolio the vault holds no line on, even
    ///         an approved one: premium without a line would buy no cover.
    function test_recordPortfolioPremium_withoutALine_reverts() public {
        vm.startPrank(admin);
        uint256 other = _submitPortfolio();
        portfolioRegistry.startReview(other);
        portfolioRegistry.approvePortfolio(other, 6_500);
        usdc.mint(admin, 1_000e6);
        usdc.approve(address(vaultA), 1_000e6);

        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__NoLineOnPortfolio.selector, other));
        vaultA.recordPortfolioPremium(other, 1_000e6);
        vm.stopPrank();
    }

    /// @notice Nor for a portfolio that does not exist.
    function test_recordPortfolioPremium_unknownPortfolio_reverts() public {
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__PortfolioNotAllocatable.selector, 999));
        vaultA.recordPortfolioPremium(999, 1_000e6);
    }

    // =========== FEES ===========

    /// @notice Fees run on the time of the chain, from the creation of the vault.
    function test_lastFeeTimestamp_initialized() public {
        vm.warp(block.timestamp + 17 days);
        vm.prank(admin);
        InsuranceVault fresh = _newVault();

        assertEq(fresh.lastFeeTimestamp(), block.timestamp);
    }

    /// @notice A year at 0.5% on about 100,000 USDC of net assets is about 500 USDC,
    ///         and it comes out of the value of the shares.
    function test_accruedFees_reducesNAV() public {
        vm.warp(inception + COVER);

        uint256 balance = usdc.balanceOf(address(vaultA));
        uint256 assets = vaultA.totalAssets();
        // The premium is wholly earned by now, so only the fee separates the two.
        assertLt(assets, balance);
        assertApproxEqAbs(balance - assets, 500e6, 40e6);
    }

    function test_claimFees_transfersUSDC() public {
        vm.warp(inception + COVER);

        uint256 adminBalBefore = usdc.balanceOf(admin);
        vm.prank(admin);
        vaultA.claimFees(admin);

        assertApproxEqAbs(usdc.balanceOf(admin) - adminBalBefore, 500e6, 40e6);
        assertEq(vaultA.accumulatedFees(), 0);
    }

    function test_claimFees_noFees_reverts() public {
        vm.prank(admin);
        InsuranceVault fresh = _newVault();

        vm.prank(admin);
        vm.expectRevert(InsuranceVault.InsuranceVault__NoFeesToClaim.selector);
        fresh.claimFees(admin);
    }

    // =========== VIEWS ===========

    /// @notice The summary keeps its shape: who the vault is.
    /// @dev The name is also read from the vault's own getter, and the two must
    ///      agree. That second read is not only an assertion: with a single place
    ///      decoding a string, solc 0.8.24 inlines the decoder into the ten-value
    ///      one and runs out of stack, here and in every other read of the summary.
    function test_getVaultInfo_identity() public view {
        (string memory name, address manager,,,,,,,,) = vaultA.getVaultInfo();
        assertEq(name, vaultA.vaultName());
        assertEq(name, "Balanced Core");
        assertEq(manager, managerA);
    }

    /// @notice The summary keeps its shape: what it holds.
    function test_getVaultInfo_figures() public {
        _investorDeposits(10_000e6);
        (,, uint256 assets, uint256 shares,,,,,,) = vaultA.getVaultInfo();
        assertApproxEqAbs(assets, SEED + 10_000e6, 100);
        assertGt(shares, 0);
    }

    /// @notice The summary keeps its shape: its terms and what is free.
    function test_getVaultInfo_terms() public view {
        (,,,,, uint256 bufferBps, uint256 feeBps, uint256 availableBuffer,,) = vaultA.getVaultInfo();
        assertEq(bufferBps, 2000);
        assertEq(feeBps, 50);
        assertEq(availableBuffer, SEED - LINE);
    }

    /// @notice The last two slots of the summary carry the capital committed to
    ///         lines and the number of portfolios written on.
    function test_getVaultInfo_lastSlotsCarryThePortfolioFigures() public view {
        (,,,,,,,, uint256 deployedCapital, uint256 portfolioCount) = vaultA.getVaultInfo();
        assertEq(deployedCapital, LINE, "the capital committed to lines");
        assertEq(portfolioCount, 1, "the portfolios the vault has written a line on");
    }

    /// @notice The slot that measured the removed per-policy path is zero, and the
    ///         committed capital is the portfolio figure beside it.
    function test_getVaultAccounting_theRetiredSlotIsZero() public view {
        {
            (uint256 balance, uint256 unearned, uint256 pending, uint256 retired,,,,) = vaultA.getVaultAccounting();
            assertEq(balance, SEED + PREMIUM);
            assertEq(unearned, PREMIUM);
            assertEq(pending, 0);
            assertEq(retired, 0);
        }
        {
            (,,,, uint256 portfolioAllocated, uint256 availableBuffer,,) = vaultA.getVaultAccounting();
            assertEq(portfolioAllocated, LINE);
            assertEq(availableBuffer, SEED - LINE);
        }
        {
            (,,,,,, uint256 capacity, uint256 cap) = vaultA.getVaultAccounting();
            assertEq(capacity, vaultA.underwritingCapacity());
            assertEq(cap, 0);
        }
    }

    /// @notice A portfolio whose line was taken back still counts: the vault stays on
    ///         risk for the losses that happened while it held the line.
    function test_getVaultInfo_countsAPortfolioAfterItsLineIsReleased() public {
        vm.prank(allocator);
        vaultA.deallocateFromPortfolio(pid, LINE);

        (,,,,,,,, uint256 deployedCapital, uint256 portfolioCount) = vaultA.getVaultInfo();
        assertEq(deployedCapital, 0);
        assertEq(portfolioCount, 1);
    }

    // =========== FUZZ ===========

    /// @notice Whatever time has passed, the net assets can be read, and they are
    ///         never more than the cash in the vault.
    function testFuzz_totalAssets_neverReverts(uint256 timeElapsed) public {
        timeElapsed = bound(timeElapsed, 0, 3650 days);
        vm.warp(inception + timeElapsed);

        assertLe(vaultA.totalAssets(), usdc.balanceOf(address(vaultA)));
    }

    /// @notice Depositing and leaving at once never returns more than was put in.
    function testFuzz_depositWithdraw_roundTrip(uint256 amount) public {
        amount = bound(amount, 1e6, 50_000e6);

        uint256 before = usdc.balanceOf(investor);
        _investorDeposits(amount);

        uint256 maxW = vaultA.maxWithdraw(investor);
        assertGt(maxW, 0);
        vm.prank(investor);
        vaultA.withdraw(maxW, investor, investor);

        assertLe(usdc.balanceOf(investor), before);
        assertApproxEqAbs(usdc.balanceOf(investor), before, 2);
    }
}

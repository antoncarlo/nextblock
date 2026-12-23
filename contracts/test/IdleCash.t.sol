// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

import {DeployStack} from "../script/DeployStack.s.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {PremiumDistributor} from "../src/PremiumDistributor.sol";
import {VaultAllocator} from "../src/VaultAllocator.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {NavOracle} from "../src/NavOracle.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {NavShareOracle} from "../src/lending/NavShareOracle.sol";
import {LendingMarket} from "../src/lending/LendingMarket.sol";
import {LendingSupplyVault} from "../src/lending/LendingSupplyVault.sol";

/// @title IdleCashTest
/// @author Anton Carlo Santoro
/// @notice Free cash of a vault is lent in the lending market and earns what the
///         borrowers pay. Only free cash goes: what backs a line, a claim reserve,
///         unearned premium or a fee stays in the vault as USDC, and comes back from
///         the market first whenever the vault needs it. The vault whose shares are
///         the market's collateral never lends there, and only vaults lend at all.
abstract contract IdleCashSetup is Test, ProtocolRoleConstants {
    /// @dev Anvil default key #0: a publicly known test key.
    uint256 internal constant ANVIL_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    DeployStack internal deploy;
    ProtocolRoles internal roles;
    ComplianceRegistry internal compliance;
    PortfolioRegistry internal portfolios;
    PremiumDistributor internal distributor;
    VaultAllocator internal allocator;
    VaultFactory internal factory;
    NavOracle internal navOracle;
    InsuranceVault internal collateralVault;
    InsuranceVault internal vault;
    MockUSDC internal usdc;
    NavShareOracle internal shareOracle;
    LendingMarket internal market;
    LendingSupplyVault internal venue;

    address internal governance;
    address internal syndicate = makeAddr("syndicate");
    address internal sentinel = makeAddr("sentinel");
    address internal committee = makeAddr("committee");
    address internal allocatorKey = makeAddr("allocatorKey");
    address internal oracleNode = makeAddr("oracleNode");
    address internal company = makeAddr("company");
    address internal kycOperator = makeAddr("kycOperator");
    address internal lp = makeAddr("lp");
    address internal borrower = makeAddr("borrower");
    address internal stranger = makeAddr("stranger");

    uint256 internal constant CAPITAL = 1_000_000e6;
    uint256 internal constant COVERAGE = 2_000_000e6;
    uint256 internal constant PREMIUM = 20_000e6;
    uint256 internal constant LINE = 500_000e6;
    uint256 internal constant MAX_BPS = 8_000;

    uint256 internal pid;
    /// @dev The stack's ClaimManager, the only caller of the claim path.
    address internal claimDesk;

    function setUp() public virtual {
        governance = vm.addr(ANVIL_PK);
        deploy = new DeployStack();
        // The figures below are about idle cash and leverage, checked to the unit: no fee.
        deploy.withoutFees();
        deploy.runWithRoles(
            ANVIL_PK,
            false,
            address(0),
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
        roles = deploy.protocolRoles();
        compliance = deploy.compliance();
        portfolios = deploy.portfolioRegistry();
        distributor = deploy.distributor();
        allocator = deploy.allocator();
        factory = deploy.factory();
        navOracle = deploy.navOracle();
        collateralVault = deploy.vault();
        usdc = deploy.usdc();

        vm.startPrank(governance);
        vault = InsuranceVault(factory.createDedicatedVault("Company Re", "nbCO", "Company Re", company, 2_000, 0));
        vault.setVaultAllocator(address(allocator));
        vault.setClaimManager(address(deploy.claimManager()));
        vm.stopPrank();
        claimDesk = address(deploy.claimManager());

        shareOracle = new NavShareOracle(address(navOracle), address(collateralVault));
        market = new LendingMarket(
            LendingMarket.MarketParams({
                loanToken: address(usdc),
                collateralToken: address(collateralVault),
                oracle: address(shareOracle),
                protocolRoles: address(roles),
                compliance: address(compliance),
                lltvBps: 7000,
                liqLtvBps: 8000,
                liqIncentiveBps: 500,
                protocolFeeBps: 1000,
                supplyCap: 0,
                borrowCap: 0,
                feeRecipient: makeAddr("feeRecipient"),
                baseRatePerSecondWad: 0,
                slopePerSecondWad: 1e10
            })
        );
        venue = new LendingSupplyVault(market, address(factory));

        _whitelist(lp);
        _whitelist(borrower);
        _whitelist(address(venue));
        vm.prank(governance);
        compliance.setApprovedVenue(address(market), true);

        vm.prank(governance);
        vault.setIdleVenue(address(venue), MAX_BPS);

        pid = _approvedPortfolio();
        vm.prank(governance);
        distributor.setPortfolioVault(pid, address(vault));
        _fund(vault, lp, CAPITAL);
        _line(LINE);
    }

    // --- Helpers ---

    function _whitelist(address who) internal {
        vm.startPrank(kycOperator);
        compliance.setWhitelist(who, true);
        compliance.setKycExpiry(who, uint64(block.timestamp + 3650 days));
        vm.stopPrank();
    }

    function _approvedPortfolio() internal returns (uint256 id) {
        vm.prank(company);
        id = portfolios.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "EU Property CAT",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Property CAT",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: COVERAGE,
                cededPremium: PREMIUM,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp + 365 days)
            })
        );
        vm.startPrank(syndicate);
        portfolios.startReview(id);
        portfolios.approvePortfolio(id, 6_500);
        vm.stopPrank();
    }

    function _fund(InsuranceVault v, address who, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.startPrank(who);
        usdc.approve(address(v), amount);
        v.deposit(amount, who);
        vm.stopPrank();
    }

    function _line(uint256 amount) internal {
        vm.startPrank(allocatorKey);
        uint256 proposal = allocator.proposeAllocation(address(vault), pid, amount);
        allocator.executeAllocation(proposal);
        vm.stopPrank();
    }

    function _invest(uint256 amount) internal {
        vm.prank(allocatorKey);
        vault.investIdle(amount);
    }

    /// @dev The borrower buys shares of the collateral vault, posts them and borrows.
    function _borrow(uint256 amount) internal {
        uint256 collateralUsdc = amount * 2;
        _fund(collateralVault, borrower, collateralUsdc);
        uint256 shares = collateralVault.balanceOf(borrower);
        uint256 nav = collateralVault.totalAssets();
        vm.prank(oracleNode);
        navOracle.publishNav(address(collateralVault), nav, 9000, keccak256("nav"));
        vm.startPrank(borrower);
        collateralVault.approve(address(market), shares);
        market.depositCollateral(shares);
        market.borrow(amount, borrower);
        vm.stopPrank();
    }
}

/// @title IdleCashTest
/// @author Anton Carlo Santoro
/// @notice Each rule of lending free cash, shown by breaking it.
contract IdleCashTest is IdleCashSetup {
    // --- Only free cash goes, and the value of the vault does not move ---

    function test_onlyFreeCashIsLent() public {
        // 1M in, 500k on a line: 500k free, of which 80% may be lent.
        assertEq(vault.idleRoom(), 400_000e6, "80% of the free 500k");
        uint256 before = vault.totalAssets();

        _invest(400_000e6);

        assertEq(usdc.balanceOf(address(vault)), 600_000e6, "the line and a fifth of the free cash stay");
        assertApproxEqAbs(vault.idleInvested(), 400_000e6, 1, "the position is worth what went in");
        assertApproxEqAbs(vault.totalAssets(), before, 1, "lending moves value, it does not change it");
        assertEq(vault.idleRoom(), 0, "nothing more");

        vm.prank(allocatorKey);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__IdleNotAllowed.selector, 1, 0));
        vault.investIdle(1);
    }

    function test_theLineIsNeverLent() public {
        vm.prank(governance);
        vault.setIdleVenue(address(venue), 10_000);
        assertEq(vault.idleRoom(), CAPITAL - LINE, "the whole free cash, not one dollar of the line");
        _invest(CAPITAL - LINE);
        assertEq(usdc.balanceOf(address(vault)), LINE);
    }

    // --- What the borrowers pay raises the value of every share ---

    function test_interestRaisesTheShareValue() public {
        _invest(400_000e6);
        _borrow(300_000e6);
        uint256 before = vault.totalAssets();

        vm.warp(block.timestamp + 30 days);
        market.accrue();

        assertGt(vault.totalAssets(), before, "interest is the vault's");
        assertGt(vault.idleInvested(), 400_000e6, "the position grew");
    }

    // --- Cash comes back first whenever the vault needs it ---

    function test_anExitBringsCashBack() public {
        _invest(400_000e6);
        uint256 most = vault.maxWithdraw(lp);
        assertEq(most, CAPITAL - LINE, "the whole free capital may leave");

        vm.prank(lp);
        vault.withdraw(450_000e6, lp, lp);

        assertGe(usdc.balanceOf(address(vault)), LINE, "the line is still in cash");
        assertEq(usdc.balanceOf(lp), 450_000e6);
    }

    function test_aNewLineBringsCashBack() public {
        _invest(400_000e6);
        // Capacity: 80% of 1M less the 500k already committed.
        _line(300_000e6);
        assertGe(usdc.balanceOf(address(vault)), 800_000e6, "both lines in cash");
    }

    function test_aClaimReserveIsHeldInCash() public {
        _invest(400_000e6);
        vm.prank(claimDesk);
        vault.reservePortfolioClaim(1, pid, 700_000e6);
        assertGe(usdc.balanceOf(address(vault)), 700_000e6, "the reserve is cash");

        vm.prank(claimDesk);
        vault.payPortfolioClaim(1, pid, company, 700_000e6);
        assertEq(usdc.balanceOf(company), 700_000e6);
    }

    /// @dev Found on 23 December 2026: bringing back "everything" by amount left a few
    ///      units of share behind, and a venue that holds any can never be replaced.
    function testFuzz_afterBringingAllBackTheVenueCanChange(uint256 amount, uint256 time) public {
        amount = bound(amount, 1e6, 400_000e6);
        time = bound(time, 1, 60 days);
        _invest(amount);
        usdc.mint(lp, 700_000e6);
        vm.startPrank(lp);
        usdc.approve(address(market), 700_000e6);
        market.supply(700_000e6);
        vm.stopPrank();
        _borrow(300_000e6);
        vm.warp(block.timestamp + time);
        vm.prank(allocatorKey);
        vault.divestIdle(type(uint256).max);
        assertEq(venue.balanceOf(address(vault)), 0, "nothing left behind");
        LendingSupplyVault next = new LendingSupplyVault(market, address(factory));
        vm.prank(governance);
        vault.setIdleVenue(address(next), MAX_BPS);
    }

    function test_whatTheMarketCannotPayCannotLeave() public {
        _invest(400_000e6);
        // Borrowers take almost all the market has.
        _borrow(390_000e6);

        uint256 most = vault.maxWithdraw(lp);
        assertLe(most, 100_000e6 + 10_000e6 + 1, "free cash in hand and what the market still has");

        vm.prank(lp);
        vm.expectRevert();
        vault.withdraw(200_000e6, lp, lp);
    }

    // --- Who may lend, and to whom ---

    function test_theCollateralVaultNeverLendsToItsOwnMarket() public {
        _fund(collateralVault, lp, CAPITAL);
        vm.prank(governance);
        collateralVault.setIdleVenue(address(venue), MAX_BPS);
        assertEq(venue.maxDeposit(address(collateralVault)), 0);

        uint256 room = collateralVault.idleRoom();
        assertGt(room, 0);
        vm.prank(allocatorKey);
        vm.expectRevert(
            abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxDeposit.selector, address(collateralVault), room, 0)
        );
        collateralVault.investIdle(room);
    }

    function test_onlyVaultsLend() public {
        usdc.mint(stranger, 1_000e6);
        vm.startPrank(stranger);
        usdc.approve(address(venue), 1_000e6);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxDeposit.selector, stranger, 1_000e6, 0));
        venue.deposit(1_000e6, stranger);
        vm.stopPrank();
    }

    function test_theSupplyVaultNeedsAFactory() public {
        vm.expectRevert(LendingSupplyVault.LendingSupplyVault__InvalidParams.selector);
        new LendingSupplyVault(market, address(0));
    }

    function test_theSupplyVaultShowsItsPositionAndTheMarketsCash() public {
        _invest(400_000e6);
        assertApproxEqAbs(venue.totalAssets(), 400_000e6, 1);
        assertEq(venue.liquidity(), 400_000e6, "nothing borrowed yet");
        assertEq(venue.maxMint(stranger), 0, "not a vault");
        assertEq(venue.maxMint(address(vault)), type(uint256).max, "no supply cap");
    }

    function test_theMarketsSupplyCapBoundsTheSupplyVault() public {
        _invest(100_000e6);
        // Tightening a cap is the curator's.
        vm.prank(syndicate);
        market.setCaps(150_000e6, 0);
        assertEq(venue.maxDeposit(address(vault)), 50_000e6);
        assertGt(venue.maxMint(address(vault)), 0);
        vm.prank(syndicate);
        market.setCaps(90_000e6, 0);
        assertEq(venue.maxDeposit(address(vault)), 0, "above the cap already");
    }

    function test_aVaultMayMintAndRedeemDirectly() public {
        uint256 shares = 1e17;
        uint256 cost = venue.previewMint(shares);
        vm.startPrank(address(vault));
        usdc.approve(address(venue), cost);
        venue.mint(shares, address(vault));
        assertEq(venue.maxRedeem(address(vault)), shares);
        uint256 back = venue.redeem(shares, address(vault), address(vault));
        vm.stopPrank();
        assertApproxEqAbs(back, cost, 1);
    }

    function test_venueSharesDoNotMove() public {
        _invest(100_000e6);
        uint256 shares = venue.balanceOf(address(vault));
        vm.prank(address(vault));
        vm.expectRevert(LendingSupplyVault.LendingSupplyVault__NotTransferable.selector);
        venue.transfer(stranger, shares);
    }

    // --- Who decides ---

    function test_onlyTheAllocatorLends() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__UnauthorizedCaller.selector, stranger));
        vault.investIdle(1_000e6);
    }

    function test_onlyGovernanceNamesTheVenue() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__UnauthorizedCaller.selector, stranger));
        vault.setIdleVenue(address(0), 0);
    }

    function test_theSentinelBringsItAllBackWhilePaused() public {
        _invest(400_000e6);
        vm.prank(sentinel);
        compliance.setVaultPaused(address(vault), true);

        vm.prank(allocatorKey);
        vm.expectRevert(InsuranceVault.InsuranceVault__Paused.selector);
        vault.investIdle(1);

        vm.prank(sentinel);
        vault.divestIdle(type(uint256).max);
        assertEq(venue.balanceOf(address(vault)), 0, "nothing left in the market");
        assertApproxEqAbs(usdc.balanceOf(address(vault)), CAPITAL, 1);
    }

    function test_strangerCannotBringCashBack() public {
        _invest(400_000e6);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__UnauthorizedCaller.selector, stranger));
        vault.divestIdle(1);
    }

    function test_theVenueChangesOnlyOnceEmpty() public {
        _invest(100_000e6);
        vm.prank(governance);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        vault.setIdleVenue(address(0), 0);

        vm.prank(allocatorKey);
        vault.divestIdle(type(uint256).max);
        vm.prank(governance);
        vault.setIdleVenue(address(0), 0);
        assertEq(address(vault.idleVenue()), address(0));
        assertEq(vault.idleMaxBps(), 0);
    }

    function test_aVenueOnAnotherAssetIsRefused() public {
        MockUSDC other = new MockUSDC();
        LendingMarket otherMarket = new LendingMarket(
            LendingMarket.MarketParams({
                loanToken: address(other),
                collateralToken: address(collateralVault),
                oracle: address(shareOracle),
                protocolRoles: address(roles),
                compliance: address(compliance),
                lltvBps: 7000,
                liqLtvBps: 8000,
                liqIncentiveBps: 500,
                protocolFeeBps: 1000,
                supplyCap: 0,
                borrowCap: 0,
                feeRecipient: makeAddr("feeRecipient"),
                baseRatePerSecondWad: 0,
                slopePerSecondWad: 1e10
            })
        );
        LendingSupplyVault wrong = new LendingSupplyVault(otherMarket, address(factory));
        vm.prank(governance);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        vault.setIdleVenue(address(wrong), MAX_BPS);
    }

    function test_aLimitAboveAllIsRefused() public {
        vm.prank(governance);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        vault.setIdleVenue(address(venue), 10_001);
    }

    // --- Whatever happens, what must be cash is cash ---

    /// @notice Lend any share of the free cash, let borrowers take any part of the
    ///         market, then exit, write a new line or reserve a claim: cash always
    ///         covers the lines, the reserves and the unearned premium, and the vault
    ///         is worth what it held plus interest.
    function testFuzz_cashBacksWhatMustBeCash(
        uint256 lend,
        uint256 borrowed,
        uint256 exit,
        uint256 newLine,
        uint256 claim
    ) public {
        lend = bound(lend, 1e6, vault.idleRoom());
        _invest(lend);
        borrowed = bound(borrowed, 0, lend * 9 / 10);
        if (borrowed > 0) _borrow(borrowed);
        vm.warp(block.timestamp + 7 days);
        market.accrue();
        uint256 worth = vault.totalAssets();
        assertGe(worth + 1, CAPITAL, "interest never lowers the value");

        exit = bound(exit, 0, vault.maxWithdraw(lp));
        if (exit > 0) {
            vm.prank(lp);
            vault.withdraw(exit, lp, lp);
        }
        _assertCashBacks();

        newLine = bound(newLine, 0, vault.underwritingCapacity());
        uint256 cashAvail = usdc.balanceOf(address(vault)) + venue.maxWithdraw(address(vault));
        if (newLine > 1e6 && newLine + LINE <= cashAvail) {
            _line(newLine);
            _assertCashBacks();
        }

        claim = bound(claim, 0, usdc.balanceOf(address(vault)));
        if (claim > 0) {
            vm.prank(claimDesk);
            vault.reservePortfolioClaim(7, pid, claim);
            assertGe(usdc.balanceOf(address(vault)), vault.totalPendingClaims(), "reserves are cash");
        }
    }

    function _assertCashBacks() internal view {
        assertGe(
            usdc.balanceOf(address(vault)),
            vault.totalPortfolioAllocated() + vault.totalPendingClaims(),
            "lines and reserves are cash"
        );
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

import {DeployStack} from "../script/DeployStack.s.sol";
import {OpenVaultMarkets} from "../script/OpenVaultMarkets.s.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {NavOracle} from "../src/NavOracle.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {LendingMarket} from "../src/lending/LendingMarket.sol";
import {LendingMarketFactory} from "../src/lending/LendingMarketFactory.sol";
import {LendingSupplyVault} from "../src/lending/LendingSupplyVault.sol";

/// @title VaultMarketsTest
/// @author Anton Carlo Santoro
/// @notice Every vault has its own market. A loss in one leaves the others as they were, and
///         two vaults never lend to each other, not even through a third.
contract VaultMarketsTest is Test, ProtocolRoleConstants {
    uint256 internal constant ANVIL_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    uint256 internal constant CAPITAL = 1_000_000e6;

    OpenVaultMarkets internal opener;
    LendingMarketFactory internal lending;
    VaultFactory internal factory;
    ProtocolRoles internal roles;
    ComplianceRegistry internal compliance;
    NavOracle internal navOracle;
    MockUSDC internal usdc;
    address internal deployer;
    address internal lp = makeAddr("lp");
    address internal borrower = makeAddr("borrower");
    address internal liquidator = makeAddr("liquidator");
    address internal feeRecipient = makeAddr("fees");

    InsuranceVault[3] internal vaults;
    LendingMarket[3] internal markets;
    LendingSupplyVault[3] internal venues;

    function setUp() public {
        DeployStack stack = new DeployStack();
        stack.withoutFees();
        stack.runWithConfig(ANVIL_PK, false, address(0));
        deployer = vm.addr(ANVIL_PK);
        factory = stack.factory();
        roles = stack.protocolRoles();
        compliance = stack.compliance();
        navOracle = stack.navOracle();
        usdc = stack.usdc();
        address company = makeAddr("company");
        vm.startPrank(deployer);
        roles.grantRole(AUTHORIZED_CEDANT_ROLE, company);
        roles.grantRole(ALLOCATOR_ROLE, deployer);
        roles.grantRole(KYC_OPERATOR_ROLE, deployer);
        roles.grantRole(ORACLE_ROLE, deployer);
        vaults[0] = stack.vault();
        vaults[1] = InsuranceVault(factory.createDedicatedVault("One", "nbONE", "One", company, 2_000, 0));
        vaults[2] = InsuranceVault(factory.createDedicatedVault("Two", "nbTWO", "Two", company, 2_000, 0));
        address[3] memory people = [lp, borrower, liquidator];
        for (uint256 i = 0; i < 3; ++i) {
            compliance.setWhitelist(people[i], true);
            compliance.setKycExpiry(people[i], uint64(block.timestamp + 3650 days));
        }
        lending = new LendingMarketFactory(address(usdc), address(navOracle), address(roles), address(compliance));
        vm.stopPrank();

        opener = new OpenVaultMarkets();
        opener.runWithConfig(ANVIL_PK, lending, factory, feeRecipient);
        for (uint256 i = 0; i < 3; ++i) {
            markets[i] = LendingMarket(opener.markets(i));
            venues[i] = LendingSupplyVault(opener.supplyVaults(i));
            _fund(vaults[i], lp, CAPITAL);
        }
    }

    function _fund(InsuranceVault v, address who, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.startPrank(who);
        usdc.approve(address(v), amount);
        v.deposit(amount, who);
        vm.stopPrank();
    }

    /// @dev Vault `from` lends its free cash in the market of vault `to`.
    function _lend(uint256 from, uint256 to) internal {
        vm.startPrank(deployer);
        vaults[from].setIdleVenue(address(venues[to]), 2_500);
        vaults[from].investIdle(vaults[from].idleRoom());
        vm.stopPrank();
    }

    function _refused(uint256 from, uint256 to) internal {
        assertEq(venues[to].maxDeposit(address(vaults[from])), 0);
        assertTrue(venues[to].lendsBackTo(address(vaults[from])));
        vm.startPrank(deployer);
        vaults[from].setIdleVenue(address(venues[to]), 2_500);
        uint256 room = vaults[from].idleRoom();
        assertGt(room, 0);
        vm.expectRevert(
            abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxDeposit.selector, address(vaults[from]), room, 0)
        );
        vaults[from].investIdle(room);
        vm.stopPrank();
    }

    function _publish(uint256 i, uint256 nav) internal {
        vm.prank(deployer);
        navOracle.publishNav(address(vaults[i]), nav, 9_000, keccak256("nav"));
    }

    // --- one market per vault -------------------------------------------------

    function test_everyVaultHasItsOwnMarket() public {
        assertEq(lending.getMarketCount(), 3);
        for (uint256 i = 0; i < 3; ++i) {
            assertEq(address(markets[i].collateralToken()), address(vaults[i]));
            assertEq(venues[i].collateral(), address(vaults[i]));
            assertEq(markets[i].lltvBps(), 7_000);
            assertEq(markets[i].liqLtvBps(), 8_000);
            assertEq(markets[i].liqIncentiveBps(), 500);
            assertEq(markets[i].protocolFeeBps(), 1_000);
            assertTrue(compliance.approvedVenue(address(markets[i])));
            assertTrue(compliance.canReceive(address(venues[i])));
        }
        // Again: nothing to open.
        OpenVaultMarkets again = new OpenVaultMarkets();
        again.runWithConfig(ANVIL_PK, lending, factory, feeRecipient);
        assertEq(lending.getMarketCount(), 3);
    }

    function test_scriptNeedsTheOwner_andTheRightChain() public {
        vm.expectRevert(abi.encodeWithSelector(OpenVaultMarkets.OpenVaultMarkets__NotOwner.selector, vm.addr(0xA11CE)));
        opener.runWithConfig(0xA11CE, lending, factory, feeRecipient);
        vm.chainId(8453);
        vm.expectRevert(abi.encodeWithSelector(OpenVaultMarkets.OpenVaultMarkets__UnexpectedChain.selector, 8453));
        opener.runWithConfig(ANVIL_PK, lending, factory, feeRecipient);
    }

    /// @notice A borrower of one market does not pay: only who lent there loses.
    function test_aLossInOneMarketLeavesTheOthersAsTheyWere() public {
        _lend(2, 0);
        usdc.mint(lp, 200_000e6);
        vm.startPrank(lp);
        usdc.approve(address(markets[1]), 200_000e6);
        markets[1].supply(200_000e6);
        vm.stopPrank();

        _publish(1, CAPITAL + 100_000e6);
        _fund(vaults[1], borrower, 100_000e6);
        vm.startPrank(borrower);
        uint256 shares = vaults[1].balanceOf(borrower);
        vaults[1].approve(address(markets[1]), shares);
        markets[1].depositCollateral(shares);
        vm.stopPrank();
        _publish(1, CAPITAL + 100_000e6);
        vm.prank(borrower);
        markets[1].borrow(69_000e6, borrower);

        uint256 lent = venues[0].totalAssets();
        uint256 worth = vaults[2].totalAssets();
        uint256 before = markets[1].totalSupplyAssets();
        _publish(1, (CAPITAL + 100_000e6) * 82 / 100);
        _publish(1, (CAPITAL + 100_000e6) * 66 / 100);
        usdc.mint(liquidator, 100_000e6);
        vm.startPrank(liquidator);
        usdc.approve(address(markets[1]), 100_000e6);
        markets[1].liquidate(borrower, 100_000e6);
        vm.stopPrank();

        assertLt(markets[1].totalSupplyAssets(), before, "the lenders of this market lost");
        assertEq(venues[0].totalAssets(), lent);
        assertEq(vaults[2].totalAssets(), worth);
        assertEq(markets[2].totalSupplyAssets(), 0);
    }

    // --- never to each other --------------------------------------------------

    function test_aVaultLendsAtMostAQuarterOfItsFreeCash() public {
        _lend(0, 1);
        assertApproxEqAbs(vaults[0].idleInvested(), CAPITAL / 4, 1);
        vm.prank(deployer);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__IdleNotAllowed.selector, 1, 0));
        vaults[0].investIdle(1);
    }

    function test_ifOneLendsToTwo_twoCannotLendToOne() public {
        assertFalse(venues[1].lendsBackTo(address(vaults[0])));
        _lend(0, 1);
        _refused(1, 0);
        // It can lend elsewhere.
        assertGt(venues[2].maxDeposit(address(vaults[1])), 0);
    }

    function test_onceTheMoneyIsBack_theOtherMayLend() public {
        _lend(0, 1);
        vm.prank(deployer);
        vaults[0].divestIdle(type(uint256).max);
        _lend(1, 0);
        assertGt(vaults[1].idleInvested(), 0);
        _refused(0, 1);
    }

    function test_norThroughAThird() public {
        _lend(0, 1);
        _lend(1, 2);
        _refused(2, 0);
    }

    function test_neverItsOwn() public {
        _refused(0, 0);
    }

    /// @notice A venue that is not a lending market ends the chain: nothing is lent there
    ///         against the shares of a vault.
    function test_aVenueOfAnotherKindEndsTheChain() public {
        PlainVenue plain = new PlainVenue(usdc);
        vm.startPrank(deployer);
        vaults[1].setIdleVenue(address(plain), 2_500);
        vaults[1].investIdle(1_000e6);
        vm.stopPrank();
        assertFalse(venues[1].lendsBackTo(address(vaults[0])));
        _lend(0, 1);
    }

    /// @notice A chain longer than the longest followed is refused, not guessed.
    function test_aChainTooLongIsRefused() public {
        address from = address(vaults[1]);
        // Vaults that lend to one another in a line, longer than what is followed.
        for (uint256 i = 0; i < venues[1].MAX_CHAIN(); ++i) {
            address next = address(uint160(0x9000 + i));
            address venue = address(uint160(0xA000 + i));
            vm.mockCall(address(factory), abi.encodeWithSignature("isVault(address)", from), abi.encode(true));
            vm.mockCall(from, abi.encodeWithSignature("idleVenue()"), abi.encode(venue));
            vm.mockCall(venue, abi.encodeWithSignature("balanceOf(address)", from), abi.encode(1));
            vm.mockCall(venue, abi.encodeWithSignature("collateral()"), abi.encode(next));
            from = next;
        }
        assertTrue(venues[1].lendsBackTo(address(vaults[0])));
    }
}

/// @title PlainVenue
/// @author Anton Carlo Santoro
/// @notice An ERC-4626 vault that is not a NextBlock supply vault.
contract PlainVenue is ERC4626 {
    constructor(MockUSDC usdc_) ERC4626(usdc_) ERC20("Plain", "PLAIN") {}
}

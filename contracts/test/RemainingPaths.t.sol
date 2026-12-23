// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

import {AuditFixture} from "./helpers/AuditFixture.sol";
import {IdleCashSetup} from "./IdleCash.t.sol";
import {ExternalPoolBase} from "./external/ExternalPoolVault.t.sol";
import {StrategyBase} from "./strategy/StrategyVault.t.sol";
import {TrancheBase} from "./tranche/TranchePool.t.sol";
import {MockOptimisticOracleV3} from "./mocks/MockOptimisticOracleV3.sol";

import {BordereauOracle} from "../src/BordereauOracle.sol";
import {ClaimReceipt} from "../src/ClaimReceipt.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {NavOracle} from "../src/NavOracle.sol";
import {PastPremiumPool} from "../src/PastPremiumPool.sol";
import {PolicyRegistry} from "../src/PolicyRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {UmaBordereauOracle} from "../src/UmaBordereauOracle.sol";
import {VaultAllocator} from "../src/VaultAllocator.sol";
import {ExternalPoolVault} from "../src/external/ExternalPoolVault.sol";
import {PoolListing} from "../src/external/PoolListing.sol";
import {MultiplyVault} from "../src/leverage/MultiplyVault.sol";
import {StrategyFactory} from "../src/strategy/StrategyFactory.sol";
import {StrategyVault} from "../src/strategy/StrategyVault.sol";
import {TrancheFactory} from "../src/tranche/TrancheFactory.sol";

/// @title InsuranceVaultHarness
/// @author Anton Carlo Santoro
/// @notice Reaches the check inside _withdraw, which maxWithdraw normally answers for first.
contract InsuranceVaultHarness is InsuranceVault {
    constructor(VaultInitParams memory p) InsuranceVault(p) {}

    function withdrawPastTheLimit(uint256 assets) external {
        _withdraw(msg.sender, msg.sender, msg.sender, assets, previewWithdraw(assets));
    }
}

/// @title RegistryPathsTest
/// @author Anton Carlo Santoro
/// @notice Refusals of the registries, the oracles and the vault that no other suite reaches.
contract RegistryPathsTest is AuditFixture {
    function test_bordereau_refusesMissingAddresses_andAnUndisputedResolution() public {
        vm.expectRevert(BordereauOracle.BordereauOracle__InvalidParams.selector);
        new BordereauOracle(address(0), address(portfolios));
        vm.expectRevert(BordereauOracle.BordereauOracle__InvalidParams.selector);
        new BordereauOracle(address(roles), address(0));

        BordereauOracle oracle = new BordereauOracle(address(roles), address(portfolios));
        vm.prank(cedant);
        uint256 id = oracle.proposeAssertion(
            pid, BordereauOracle.AssertionType.PREMIUM_BORDEREAU, keccak256("data"), "ipfs://x", 1e6
        );
        vm.prank(committee);
        vm.expectRevert(
            abi.encodeWithSelector(
                BordereauOracle.BordereauOracle__InvalidStatus.selector, id, BordereauOracle.AssertionStatus.PROPOSED
            )
        );
        oracle.resolveDispute(id, true);
    }

    /// @dev UMA swallows a callback that fails: the assertion must not look settled then.
    function test_uma_aSettlementThatDidNotReachUs_isNotFinal() public {
        MockOptimisticOracleV3 uma = new MockOptimisticOracleV3(0.5e18);
        uma.setWhitelisted(address(usdc), true);
        UmaBordereauOracle oracle =
            new UmaBordereauOracle(address(roles), address(portfolios), address(uma), address(usdc), 0);
        vm.prank(cedant);
        uint256 id = oracle.proposeAssertion(
            pid, BordereauOracle.AssertionType.PREMIUM_BORDEREAU, keccak256("data"), "ipfs://x", 1e6
        );
        vm.warp(oracle.getAssertion(id).livenessDeadline);
        vm.mockCall(address(uma), abi.encodeWithSelector(uma.settleAssertion.selector), "");
        vm.expectRevert(
            abi.encodeWithSelector(
                UmaBordereauOracle.UmaBordereauOracle__NotFinalized.selector,
                id,
                BordereauOracle.AssertionStatus.PROPOSED
            )
        );
        oracle.finalizeAssertion(id);
        vm.clearMockedCalls();
        oracle.finalizeAssertion(id);
        assertTrue(oracle.isFinalized(id));
        // Every kind of data set is named in the claim the oracle is asked to judge.
        vm.startPrank(cedant);
        for (uint8 kind = 1; kind <= uint8(type(BordereauOracle.AssertionType).max); ++kind) {
            id = oracle.proposeAssertion(
                pid, BordereauOracle.AssertionType(kind), keccak256(abi.encode(kind)), "ipfs://x", 1e6
            );
            assertEq(uint8(oracle.getAssertion(id).assertionType), kind);
        }
        vm.stopPrank();
    }

    function test_receipts_theRegistrarOnlyAdds() public {
        address registrar = makeAddr("registrar");
        vm.prank(admin);
        receipts.setRegistrar(registrar);
        vm.startPrank(registrar);
        receipts.setAuthorizedMinter(stranger, true);
        assertTrue(receipts.authorizedMinters(stranger));
        vm.expectRevert(abi.encodeWithSelector(ClaimReceipt.ClaimReceipt__UnauthorizedRegistrar.selector, registrar));
        receipts.setAuthorizedMinter(stranger, false);
        vm.stopPrank();
    }

    function test_navOracle_refusesARiskScoreItIsNotSureOf() public {
        NavOracle oracle = new NavOracle(address(roles), address(portfolios));
        vm.prank(admin);
        roles.grantRole(keccak256("ORACLE_ROLE"), stranger);
        uint16 floor = oracle.minConfidenceBps();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(NavOracle.NavOracle__ConfidenceTooLow.selector, floor - 1, floor));
        oracle.publishPortfolioRisk(pid, 6_500, floor - 1, keccak256("report"));
    }

    function test_pastPremium_refusesMissingAddresses_andDaysThatMakeNoSense() public {
        vm.expectRevert(PastPremiumPool.PastPremiumPool__InvalidParams.selector);
        new PastPremiumPool(address(0), address(1), address(this));

        PastPremiumPool pool = new PastPremiumPool(address(usdc), address(new ShareTimeLedger()), address(this));
        uint256 now_ = block.timestamp;
        vm.expectRevert(PastPremiumPool.PastPremiumPool__InvalidParams.selector);
        pool.setAside(address(0), pid, now_ - 1, now_, 1e6);
        vm.expectRevert(PastPremiumPool.PastPremiumPool__InvalidParams.selector);
        pool.setAside(address(vault), pid, now_ - 1, now_, 0);
        vm.expectRevert(PastPremiumPool.PastPremiumPool__InvalidParams.selector);
        pool.setAside(address(vault), pid, now_, now_, 1e6);
        vm.expectRevert(PastPremiumPool.PastPremiumPool__InvalidParams.selector);
        pool.setAside(address(vault), pid, now_ - 1, now_ + 1, 1e6);
    }

    function test_policy_unknown() public {
        vm.expectRevert(abi.encodeWithSelector(PolicyRegistry.PolicyRegistry__PolicyNotFound.selector, 404));
        policies.getPolicy(404);
    }

    function test_portfolio_active_isNeitherRejectedNorUnpaused() public {
        bytes memory wrong = abi.encodeWithSelector(
            PortfolioRegistry.PortfolioRegistry__InvalidStatus.selector, pid, PortfolioRegistry.PortfolioStatus.ACTIVE
        );
        vm.prank(curator);
        vm.expectRevert(wrong);
        portfolios.rejectPortfolio(pid, "late");
        vm.prank(sentinel);
        vm.expectRevert(wrong);
        portfolios.unpausePortfolio(pid);
    }

    function test_allocator_withoutAFactory_readsTheOneVault() public {
        VaultAllocator alone = new VaultAllocator(address(roles), address(portfolios), address(0));
        assertEq(alone.protocolCedantExposure(address(vault), cedant), ALLOCATION);
    }

    function test_vault_theInnerCheckHoldsOnItsOwn() public {
        InsuranceVaultHarness h = new InsuranceVaultHarness(
            InsuranceVault.VaultInitParams({
                asset: IERC20(address(usdc)),
                name: "nbUSDC",
                symbol: "nbUSDC",
                vaultName: "Harness",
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
        vm.prank(admin);
        usdc.mint(lpA, 100e6);
        vm.startPrank(lpA);
        usdc.approve(address(h), 100e6);
        h.deposit(100e6, lpA);
        vm.expectRevert(
            abi.encodeWithSelector(InsuranceVault.InsuranceVault__InsufficientBuffer.selector, 101e6, 100e6)
        );
        h.withdrawPastTheLimit(101e6);
        vm.stopPrank();
    }
}

/// @title IdlePathsTest
/// @author Anton Carlo Santoro
/// @notice A venue that does not answer is worth nothing, and never stops the vault; the
///         cost of leaving the leveraged vault is known before leaving.
contract IdlePathsTest is IdleCashSetup {
    function test_aSilentVenueCountsForNothing() public {
        _invest(300_000e6);
        assertGt(vault.idleInvested(), 0);
        vm.mockCallRevert(address(venue), abi.encodeWithSelector(IERC4626.previewRedeem.selector), "");
        assertEq(vault.idleInvested(), 0);
    }

    function test_multiply_whatIsPreviewedIsWhatIsBurned() public {
        MultiplyVault multiply = new MultiplyVault(market, "NextBlock Multiply 2x", "nbMUL2", 5_000, 6_000);
        _whitelist(address(multiply));
        _whitelist(stranger);
        _fund(collateralVault, lp, CAPITAL);
        uint256 nav = collateralVault.totalAssets();
        vm.prank(oracleNode);
        navOracle.publishNav(address(collateralVault), nav, 9_000, keccak256("nav"));
        usdc.mint(governance, 1_000_000e6);
        vm.prank(governance);
        usdc.approve(address(market), type(uint256).max);
        _whitelist(governance);
        vm.prank(governance);
        market.supply(1_000_000e6);

        usdc.mint(stranger, 100_000e6);
        vm.startPrank(stranger);
        usdc.approve(address(multiply), 100_000e6);
        multiply.deposit(100_000e6, stranger);
        uint256 shares = multiply.previewWithdraw(10_000e6);
        assertGe(shares, multiply.convertToShares(10_000e6), "the rounding is paid by who leaves");
        assertEq(multiply.withdraw(10_000e6, stranger, stranger), shares);
        vm.stopPrank();
        assertEq(usdc.balanceOf(stranger), 10_000e6);

        assertEq(multiply.maxRedeem(stranger), multiply.balanceOf(stranger), "all of it can leave");
        // Vault shares somebody sends are posted as collateral at the next entry.
        uint256 posted = market.collateralOf(address(multiply));
        vm.prank(lp);
        collateralVault.transfer(address(multiply), 1e12);
        usdc.mint(stranger, 1_000e6);
        vm.startPrank(stranger);
        usdc.approve(address(multiply), 1_000e6);
        multiply.deposit(1_000e6, stranger);
        vm.stopPrank();
        assertEq(collateralVault.balanceOf(address(multiply)), 0);
        assertGt(market.collateralOf(address(multiply)), posted + 1e12);
    }

    function test_divest_partOfIt_bringsBackThatMuch() public {
        _invest(300_000e6);
        uint256 cash = usdc.balanceOf(address(vault));
        vm.prank(allocatorKey);
        vault.divestIdle(100_000e6);
        assertEq(usdc.balanceOf(address(vault)), cash + 100_000e6);
        assertApproxEqAbs(vault.idleInvested(), 200_000e6, 2);
    }
}

/// @title ExternalPathsTest
/// @author Anton Carlo Santoro
/// @notice The share side of the entry and the asset side of the exit of a listed pool.
contract ExternalPathsTest is ExternalPoolBase {
    function test_mintAndWithdraw_mirrorDepositAndRedeem() public {
        uint256 shares = vault.previewDeposit(10_000e6);
        assertEq(vault.maxMint(lp1), vault.convertToShares(vault.maxDeposit(lp1)));
        usdc.mint(lp1, 10_000e6);
        vm.startPrank(lp1);
        usdc.approve(address(vault), 10_000e6);
        assertEq(vault.mint(shares, lp1), 10_000e6);
        assertEq(vault.withdraw(4_000e6, lp1, lp1), vault.previewDeposit(4_000e6));
        vm.stopPrank();
        assertEq(usdc.balanceOf(lp1), 4_000e6);
    }

    function test_poolValueAndRange_followTheRate() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        assertApproxEqAbs(vault.poolValue(), 90_000e6, 2);
        (uint256 low, uint256 high) = vault.rateRange();
        assertEq(low, vault.lastRate() * 9_900 / 10_000);
        assertEq(high, vault.lastRate() + vault.lastRate() * 20 / 10_000);
    }

    function test_reopen_takesCapitalAgain() public {
        vm.prank(sentinel);
        vault.close();
        assertEq(vault.maxDeposit(lp1), 0);
        vm.prank(admin);
        vault.reopen();
        assertGt(vault.maxDeposit(lp1), 0);
    }

    function test_listing_refusesMissingAddresses() public {
        address[7] memory a = [
            address(roles),
            address(usdc),
            address(compliance),
            ledger,
            address(vaultFactory),
            address(distributor),
            address(listing.deployer())
        ];
        for (uint256 i; i < a.length; ++i) {
            address kept = a[i];
            a[i] = address(0);
            vm.expectRevert(PoolListing.PoolListing__InvalidParams.selector);
            new PoolListing(a[0], a[1], a[2], a[3], a[4], a[5], a[6]);
            a[i] = kept;
        }
    }
}

/// @title StrategyPathsTest
/// @author Anton Carlo Santoro
/// @notice Entry by shares, the list of the strategies, the factory's refusals.
contract StrategyPathsTest is StrategyBase {
    function test_mint_entersAtTheSamePrice() public {
        (StrategyVault s,) = _create();
        assertEq(s.maxMint(lp1), 0, "a draft takes nothing");
        _publish(s);
        assertEq(s.maxMint(lp1), s.convertToShares(s.maxDeposit(lp1)));
        uint256 shares = s.previewDeposit(5_000e6);
        usdc.mint(lp1, 5_000e6);
        vm.startPrank(lp1);
        usdc.approve(address(s), 5_000e6);
        assertEq(s.mint(shares, lp1), 5_000e6);
        vm.stopPrank();
        assertEq(s.balanceOf(lp1), shares);
    }

    function test_withdraw_andProfitReleasedOverTime() public {
        (StrategyVault s,) = _create();
        _publish(s);
        _deposit(s, lp1, 50_000e6);
        // Money from outside enters the price over the release period, not at once.
        usdc.mint(address(s), 700e6);
        assertEq(s.harvest(), 700e6);
        uint256 atOnce = s.totalAssets();
        vm.warp(block.timestamp + s.PROFIT_UNLOCK_PERIOD() / 2);
        assertEq(s.harvest(), 0, "nothing new has arrived");
        assertEq(s.lockedProfit(), 350e6);
        assertEq(s.totalAssets(), atOnce + 350e6);

        uint256 shares = s.previewWithdraw(5_000e6);
        vm.prank(lp1);
        assertEq(s.withdraw(5_000e6, lp1, lp1), shares);
        assertEq(usdc.balanceOf(lp1), 5_000e6);
    }

    function test_factory_listsWhatItMade() public {
        assertEq(factory.strategyCount(), 0);
        (StrategyVault s,) = _create();
        assertEq(factory.strategyCount(), 1);
        assertEq(factory.getStrategies()[0], address(s));
    }

    function test_factory_refusesMissingAddresses() public {
        address[5] memory a = [address(roles), address(usdc), address(compliance), ledger, address(vaultFactory)];
        for (uint256 i; i < a.length; ++i) {
            address kept = a[i];
            a[i] = address(0);
            vm.expectRevert(StrategyFactory.StrategyFactory__InvalidParams.selector);
            new StrategyFactory(a[0], a[1], a[2], a[3], a[4]);
            a[i] = kept;
        }
    }
}

/// @title TranchePathsTest
/// @author Anton Carlo Santoro
/// @notice Entry by shares, the investor's own limit, and the value of the pool while its
///         cash waits in the queue.
contract TranchePathsTest is TrancheBase {
    function test_mint_entersAtTheSamePrice_withinTheInvestorsLimit() public {
        vm.prank(admin);
        compliance.setInvestorLimit(lp1, 50_000e6);
        assertEq(junior.maxDeposit(lp1), 50_000e6);
        assertEq(junior.maxMint(lp1), junior.convertToShares(50_000e6));
        uint256 shares = junior.previewDeposit(50_000e6);
        usdc.mint(lp1, 50_000e6);
        vm.startPrank(lp1);
        usdc.approve(address(junior), 50_000e6);
        assertEq(junior.mint(shares, lp1), 50_000e6);
        vm.stopPrank();
        assertEq(junior.maxDeposit(lp1), 0, "the limit is used up");
        assertEq(junior.totalAssets(), 50_000e6);
    }

    function test_exitsAreCappedAtTheCash_andTheJuniorHasAFloor() public {
        _filled();
        // Terms: the junior is at least 20% of the whole, a quarter of the senior.
        assertEq(tp.juniorFloor(), 100_000e6);
        usdc.mint(address(tp), 30_000e6);
        tp.harvest();
        vm.warp(block.timestamp + 7 days);
        uint256 assets = senior.maxWithdraw(lp2);
        assertGt(assets, 0);
        assertLt(assets, senior.convertToAssets(senior.balanceOf(lp2)), "the rest is at work");
        assertEq(senior.maxRedeem(lp2), senior.convertToShares(assets));
    }

    function test_value_countsWhatTheQueueOwesUs() public {
        _filled();
        _queueIn(senior, seniorQueue, lp2, senior.balanceOf(lp2) / 2);
        uint256 before = tp.totalValue();
        tp.requestCash();
        vault.fundQueue();
        vm.warp(block.timestamp + EPOCH);
        vault.fundQueue();
        vm.prank(keeper);
        queue.settleEpoch();
        assertApproxEqAbs(tp.totalValue(), before, 5, "settled and not collected is still ours");
        tp.claimCash();
        assertApproxEqAbs(tp.totalValue(), before, 5);
    }

    function test_factory_refusesMissingAddresses() public {
        address[5] memory a =
            [address(roles), address(compliance), ledger, address(listing), address(trancheFactory.deployer())];
        for (uint256 i; i < a.length; ++i) {
            address kept = a[i];
            a[i] = address(0);
            vm.expectRevert(TrancheFactory.TrancheFactory__InvalidParams.selector);
            new TrancheFactory(a[0], a[1], a[2], a[3], a[4]);
            a[i] = kept;
        }
    }
}

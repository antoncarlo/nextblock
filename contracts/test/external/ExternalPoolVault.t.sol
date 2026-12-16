// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

import {StrategyBase} from "../strategy/StrategyVault.t.sol";
import {PartnerPoolHarness} from "../helpers/PartnerPoolHarness.sol";
import {ComplianceRegistry} from "../../src/ComplianceRegistry.sol";
import {PremiumDistributor} from "../../src/PremiumDistributor.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {ExternalPoolDeployer} from "../../src/external/ExternalPoolDeployer.sol";
import {ExternalPoolVault} from "../../src/external/ExternalPoolVault.sol";
import {PoolListing} from "../../src/external/PoolListing.sol";
import {StrategyFactory} from "../../src/strategy/StrategyFactory.sol";
import {StrategyVault} from "../../src/strategy/StrategyVault.sol";

/// @title ExternalPoolBase
/// @author Anton Carlo Santoro
/// @notice The strategy stack with a listing on top and one partner pool listed.
abstract contract ExternalPoolBase is StrategyBase {
    PoolListing internal listing;
    PremiumDistributor internal distributor;
    PartnerPoolHarness internal pool;
    ExternalPoolVault internal vault;
    RedemptionQueue internal queue;

    address internal feeSafe = makeAddr("governanceSafe");
    address internal partner = makeAddr("partnerProtocol");
    address internal backer = makeAddr("otherBackerOfThePool");

    function setUp() public virtual override {
        super.setUp();
        vm.startPrank(admin);
        _kyc(partner);
        distributor = new PremiumDistributor(address(usdc), address(roles), vaultFactory.portfolioRegistry());
        roles.setTreasury(feeSafe);
        listing = new PoolListing(
            address(roles),
            address(usdc),
            address(compliance),
            ledger,
            address(vaultFactory),
            address(distributor),
            address(new ExternalPoolDeployer())
        );
        // Strategies made from here on may buy what the listing names.
        factory = new StrategyFactory(address(roles), address(usdc), address(compliance), ledger, address(listing));
        vm.stopPrank();

        pool = new PartnerPoolHarness(usdc);
        usdc.mint(backer, 1_000_000e6);
        vm.startPrank(backer);
        usdc.approve(address(pool), 1_000_000e6);
        pool.deposit(1_000_000e6, backer);
        vm.stopPrank();

        vault = _list(address(pool));
        vm.startPrank(admin);
        queue = _bindQueue(address(vault));
        vm.stopPrank();
    }

    function _managementFee() internal pure virtual returns (uint256) {
        return 0; // as on every vault of ours today
    }

    function _limits() internal pure returns (ExternalPoolVault.Limits memory) {
        return ExternalPoolVault.Limits({
            cap: 1_000_000e6, bufferBps: 1000, maxYearlyGrowthBps: 3000, maxDropBps: 100, toleranceBps: 20
        });
    }

    function _list(address pool_) internal returns (ExternalPoolVault v) {
        vm.prank(partner);
        uint256 id = listing.propose(pool_, keccak256("documents"));
        vm.prank(syndicate);
        listing.assess(id, keccak256("assessment"));
        vm.prank(admin);
        v = ExternalPoolVault(listing.list(id, "NextBlock Partner Pool", "nbXP-1", _managementFee(), _limits()));
    }

    function _enter(address who, uint256 assets) internal returns (uint256 shares) {
        usdc.mint(who, assets);
        vm.startPrank(who);
        usdc.approve(address(vault), assets);
        shares = vault.deposit(assets, who);
        vm.stopPrank();
    }

    function _invest(uint256 assets) internal returns (uint256) {
        vm.prank(keeper);
        return vault.invest(assets);
    }

    /// @dev The pool earns `bps` on everything it holds.
    function _gain(uint256 bps) internal {
        usdc.mint(address(pool), pool.totalAssets() * bps / 10_000);
    }

    function _loss(uint256 bps) internal {
        pool.lose(pool.totalAssets() * bps / 10_000);
    }
}

/// @title PoolListingTest
/// @author Anton Carlo Santoro
/// @notice Who can bring a pool, who assesses it, who lists it.
contract PoolListingTest is ExternalPoolBase {
    PartnerPoolHarness internal second;

    function setUp() public override {
        super.setUp();
        second = new PartnerPoolHarness(usdc);
        usdc.mint(address(this), 1e6);
        usdc.approve(address(second), 1e6);
        second.deposit(1e6, address(this));
    }

    function test_list_recordsTheWholePath() public view {
        PoolListing.Listing memory l = listing.listing(0);
        assertEq(l.pool, address(pool));
        assertEq(l.proposer, partner);
        assertEq(l.assessor, syndicate);
        assertEq(l.vault, address(vault));
        assertEq(l.documentsHash, keccak256("documents"));
        assertEq(l.assessmentHash, keccak256("assessment"));
        assertEq(uint8(l.status), uint8(PoolListing.Status.Listed));
        assertEq(listing.listingCount(), 1);
    }

    function test_isVault_namesOwnAndListedVaults_only() public view {
        assertTrue(listing.isVault(address(vaultA)));
        assertTrue(listing.isVault(address(vault)));
        assertTrue(listing.isExternalVault(address(vault)));
        assertFalse(listing.isExternalVault(address(vaultA)), "an LP can tell which is which");
        assertFalse(listing.isVault(address(pool)), "the pool itself is never bought directly");
    }

    function test_propose_unscreened_reverts() public {
        vm.prank(outsider);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceRegistry.ComplianceRegistry__ReceiverNotWhitelisted.selector, outsider)
        );
        listing.propose(address(second), keccak256("d"));
    }

    function test_propose_refusesWhatIsNotAnOutsidePool() public {
        vm.startPrank(partner);
        vm.expectRevert(abi.encodeWithSelector(PoolListing.PoolListing__NotAPool.selector, outsider));
        listing.propose(outsider, keccak256("d"));
        vm.expectRevert(abi.encodeWithSelector(PoolListing.PoolListing__NotAPool.selector, address(vaultA)));
        listing.propose(address(vaultA), keccak256("d"));
        vm.expectRevert(abi.encodeWithSelector(PoolListing.PoolListing__NotAPool.selector, address(vault)));
        listing.propose(address(vault), keccak256("d"));
        PartnerPoolHarness wrongAsset = new PartnerPoolHarness(IERC20(address(second)));
        vm.expectRevert(abi.encodeWithSelector(PoolListing.PoolListing__NotAPool.selector, address(wrongAsset)));
        listing.propose(address(wrongAsset), keccak256("d"));
        vm.expectRevert(abi.encodeWithSelector(PoolListing.PoolListing__PoolInUse.selector, address(pool)));
        listing.propose(address(pool), keccak256("d"));
        vm.stopPrank();
    }

    function test_steps_needTheirRoleAndOrder() public {
        vm.prank(partner);
        uint256 id = listing.propose(address(second), keccak256("d"));

        vm.prank(admin);
        vm.expectRevert(
            abi.encodeWithSelector(PoolListing.PoolListing__WrongStatus.selector, id, PoolListing.Status.Proposed)
        );
        listing.list(id, "X", "X", 0, _limits());

        vm.prank(partner);
        vm.expectRevert(abi.encodeWithSelector(PoolListing.PoolListing__Unauthorized.selector, partner));
        listing.assess(id, keccak256("a"));

        vm.prank(syndicate);
        listing.assess(id, keccak256("a"));

        vm.prank(syndicate);
        vm.expectRevert(abi.encodeWithSelector(PoolListing.PoolListing__Unauthorized.selector, syndicate));
        listing.list(id, "X", "X", 0, _limits());
    }

    function test_assess_ownProposal_reverts() public {
        vm.prank(admin);
        _kycAs(syndicate);
        vm.startPrank(syndicate);
        uint256 id = listing.propose(address(second), keccak256("d"));
        vm.expectRevert(abi.encodeWithSelector(PoolListing.PoolListing__SelfAssessment.selector, syndicate));
        listing.assess(id, keccak256("a"));
        vm.stopPrank();
    }

    function _kycAs(address who) internal {
        vm.stopPrank();
        vm.startPrank(admin);
        _kyc(who);
        vm.stopPrank();
    }

    function test_reject_freesThePool_andIsFinal() public {
        vm.prank(partner);
        uint256 id = listing.propose(address(second), keccak256("d"));
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(PoolListing.PoolListing__Unauthorized.selector, outsider));
        listing.reject(id);
        vm.prank(partner);
        listing.reject(id);
        vm.prank(syndicate);
        vm.expectRevert();
        listing.assess(id, keccak256("a"));
        vm.prank(partner);
        assertEq(listing.propose(address(second), keccak256("d2")), id + 1);
    }

    function test_reject_listed_reverts() public {
        vm.prank(admin);
        vm.expectRevert(
            abi.encodeWithSelector(PoolListing.PoolListing__WrongStatus.selector, 0, PoolListing.Status.Listed)
        );
        listing.reject(0);
    }
}

/// @title ExternalPoolVaultTest
/// @author Anton Carlo Santoro
/// @notice Money in, money out, the price, the holds and the loss of the pool.
contract ExternalPoolVaultTest is ExternalPoolBase {
    // --- entry ---

    function test_deposit_needsABoundQueue() public {
        vm.prank(admin);
        compliance.setExitQueue(address(vault), address(0));
        assertEq(vault.maxDeposit(lp1), 0, "no money in without a way out");
    }

    function test_deposit_unscreened_reverts() public {
        usdc.mint(outsider, 1e6);
        vm.startPrank(outsider);
        usdc.approve(address(vault), 1e6);
        vm.expectRevert(
            abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxDeposit.selector, outsider, uint256(1e6), uint256(0))
        );
        vault.deposit(1e6, outsider);
        vm.stopPrank();
    }

    function test_deposit_stopsAtTheCap_andAtTheInvestorLimit() public {
        vm.prank(admin);
        compliance.setInvestorLimit(lp2, 50_000e6);
        assertEq(vault.maxDeposit(lp2), 50_000e6);
        _enter(lp1, 1_000_000e6);
        assertEq(vault.maxDeposit(lp2), 0);
    }

    function test_shares_moveOnlyToScreenedHolders() public {
        _enter(lp1, 1_000e6);
        vm.prank(lp1);
        vm.expectRevert();
        vault.transfer(outsider, 1e18);
        vm.prank(lp1);
        assertTrue(vault.transfer(lp2, 1e18));
    }

    // --- invest ---

    function test_invest_movesNoPrice_andKeepsTheBuffer() public {
        _enter(lp1, 100_000e6);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                ExternalPoolVault.ExternalPoolVault__Buffer.selector, uint256(90_001e6), uint256(90_000e6)
            )
        );
        vault.invest(90_001e6);
        _invest(90_000e6);
        assertEq(vault.idleAssets(), 10_000e6);
        assertApproxEqAbs(vault.totalAssets(), 100_000e6, 1);
        assertEq(usdc.allowance(address(vault), address(pool)), 0);
    }

    function test_invest_onlyAllocator() public {
        _enter(lp1, 100_000e6);
        vm.prank(partner);
        vm.expectRevert(abi.encodeWithSelector(ExternalPoolVault.ExternalPoolVault__Unauthorized.selector, partner));
        vault.invest(1e6);
    }

    function test_invest_aPoolThatChargesMoreThanTheTolerance_isRefused() public {
        _enter(lp1, 100_000e6);
        pool.setEntryFee(100);
        vm.prank(keeper);
        vm.expectPartialRevert(ExternalPoolVault.ExternalPoolVault__PoolShortfall.selector);
        vault.invest(50_000e6);
    }

    /// @dev Were the cash taken off the books before the call, a pool could let a
    ///      friend read a low price in the middle of the order.
    function test_invest_priceIsWholeWhileThePoolIsCalled() public {
        _enter(lp1, 100_000e6);
        PriceProbe probe = new PriceProbe(vault);
        pool.callDuringOrders(address(probe), abi.encodeCall(PriceProbe.read, ()));
        _invest(50_000e6);
        assertTrue(pool.callSucceeded());
        assertEq(probe.seen(), 100_000e6);
    }

    /// @dev The same on the way back: the books change once the cash has arrived.
    function test_divest_priceIsWholeWhileThePoolIsCalled() public {
        _enter(lp1, 100_000e6);
        uint256 got = _invest(50_000e6);
        PriceProbe probe = new PriceProbe(vault);
        pool.callDuringOrders(address(probe), abi.encodeCall(PriceProbe.read, ()));
        vm.prank(keeper);
        vault.divest(got, 0);
        assertTrue(pool.callSucceeded());
        assertApproxEqAbs(probe.seen(), 100_000e6, 1);
    }

    function test_invest_poolCannotReenter() public {
        _enter(lp1, 100_000e6);
        pool.callDuringOrders(address(vault), abi.encodeCall(ExternalPoolVault.fundQueue, ()));
        _invest(50_000e6);
        assertFalse(pool.callSucceeded());
    }

    // --- return ---

    function test_gainOfThePool_goesToTheHolders() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        vm.warp(block.timestamp + 180 days);
        _gain(500);
        assertFalse(vault.exitsHeld());
        assertApproxEqAbs(vault.totalAssets(), 104_432_500_000, 3, "4,500 less 1.5% to NextBlock");
    }

    function test_donation_movesNoPrice() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        uint256 before = vault.totalAssets();
        usdc.mint(address(vault), 50_000e6);
        uint256 given = pool.balanceOf(backer) / 10;
        vm.prank(backer);
        assertTrue(pool.transfer(address(vault), given));
        assertEq(vault.totalAssets(), before);
    }

    // --- the range of the rate ---

    function test_jumpUp_holdsTheVault() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        _gain(100); // 1% in an instant, tolerance is 0.2%
        assertTrue(vault.exitsHeld());
        assertEq(vault.maxDeposit(lp2), 0);
        assertEq(vault.maxWithdraw(lp1), 0);
        vm.prank(keeper);
        vm.expectRevert(ExternalPoolVault.ExternalPoolVault__Held.selector);
        vault.invest(1e6);
        vm.expectRevert(ExternalPoolVault.ExternalPoolVault__Held.selector);
        vault.checkpoint();
    }

    /// @dev The tolerance is spent once a day, not once a call.
    function test_checkpoint_cannotWalkTheRateAway() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        uint256 first = vault.lastRate();
        for (uint256 i = 0; i < 5; i++) {
            _gain(15); // each within the 0.2% tolerance
            if (vault.exitsHeld()) break;
            vault.checkpoint();
        }
        assertEq(vault.lastRate(), first, "no new yardstick within the day");
        assertTrue(vault.exitsHeld(), "the small steps add up and are caught");
    }

    function test_checkpoint_afterADay_followsTheRate() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        vm.warp(block.timestamp + 1 days);
        _gain(10);
        uint256 rate = vault.checkpoint();
        assertEq(vault.lastRate(), rate);
        assertEq(vault.lastRateAt(), block.timestamp);
    }

    function test_smallLoss_isPricedWithoutAReview() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        _loss(90); // 0.9%, limit 1%
        assertFalse(vault.exitsHeld());
        assertApproxEqAbs(vault.totalAssets(), 99_190e6, 5);
    }

    function test_largeLoss_holdsEveryone_untilGovernanceAcceptsIt() public {
        _enter(lp1, 100_000e6);
        _enter(lp2, 100_000e6);
        _invest(180_000e6);
        _loss(2000);
        assertEq(vault.maxWithdraw(lp1), 0, "nobody leaves before the others on a price not looked at");

        uint256 live = pool.convertToAssets(vault.rateUnit());
        vm.prank(sentinel);
        vm.expectRevert(abi.encodeWithSelector(ExternalPoolVault.ExternalPoolVault__Unauthorized.selector, sentinel));
        vault.acceptRate(live);
        vm.prank(admin);
        vm.expectPartialRevert(ExternalPoolVault.ExternalPoolVault__RateMoved.selector);
        vault.acceptRate(live * 105 / 100);
        vm.prank(admin);
        vault.acceptRate(live);

        assertFalse(vault.exitsHeld());
        assertApproxEqAbs(vault.totalAssets(), 164_000e6, 5);
        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(lp1)), vault.convertToAssets(vault.balanceOf(lp2)), 1);
    }

    // --- a pool that stops answering ---

    function test_silentPool_holdsTheVault_andNeverRevertsIt() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        pool.setSilent(true);
        assertTrue(vault.exitsHeld());
        assertApproxEqAbs(vault.totalAssets(), 100_000e6, 1);
        assertEq(vault.maxDeposit(lp2), 0);
        assertEq(vault.maxRedeem(lp1), 0);
    }

    function test_pause_stopsAskingThePool() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        vm.prank(sentinel);
        compliance.setVaultPaused(address(vault), true);
        vm.expectCall(address(pool), abi.encodeWithSelector(pool.convertToAssets.selector), 0);
        assertApproxEqAbs(vault.totalAssets(), 100_000e6, 1);
        assertTrue(vault.exitsHeld());
    }

    function test_writeOff_leavesTheCashToTheHolders() public {
        uint256 s1 = _enter(lp1, 100_000e6);
        _invest(90_000e6);
        pool.setSilent(true);
        vm.prank(admin);
        vault.writeOff();
        assertEq(vault.totalAssets(), 10_000e6);
        assertFalse(vault.exitsHeld());
        assertEq(vault.maxDeposit(lp2), 0);
        vm.prank(admin);
        vm.expectRevert(ExternalPoolVault.ExternalPoolVault__Closed.selector);
        vault.reopen();
        vm.prank(lp1);
        assertApproxEqAbs(vault.redeem(s1 / 2, lp1, lp1), 5_000e6, 1);
        // The pool pays something after all: it belongs to who is still in.
        pool.setSilent(false);
        uint256 half = vault.poolShares() / 2;
        vm.prank(keeper);
        vault.divest(half, 0);
        assertApproxEqAbs(vault.totalAssets(), 50_000e6, 2);
    }

    // --- exits ---

    function test_queue_isFundedByAnyone_fromThePool() public {
        uint256 s1 = _enter(lp1, 100_000e6);
        _invest(90_000e6);
        vm.startPrank(lp1);
        vault.approve(address(queue), s1);
        queue.requestRedemption(s1);
        vm.stopPrank();

        vm.prank(outsider);
        vault.fundQueue();
        assertGe(vault.idleAssets(), 99_999e6);

        vm.warp(block.timestamp + EPOCH);
        vault.fundQueue();
        vm.prank(keeper);
        queue.settleEpoch();
        vm.prank(lp1);
        (uint256 paid,) = queue.claim(0);
        assertApproxEqAbs(paid, 100_000e6, 2);
    }

    function test_queue_isServedPartly_whenThePoolIsShortOfCash() public {
        uint256 s1 = _enter(lp1, 100_000e6);
        _invest(90_000e6);
        pool.setLiquidity(vault.poolShares() / 3);
        vm.startPrank(lp1);
        vault.approve(address(queue), s1);
        queue.requestRedemption(s1);
        vm.stopPrank();
        vault.fundQueue();
        vm.warp(block.timestamp + EPOCH);
        vm.prank(keeper);
        queue.settleEpoch();
        vm.prank(lp1);
        (uint256 paid, uint256 back) = queue.claim(0);
        assertApproxEqAbs(paid, 40_000e6, 2);
        assertGt(back, 0, "the rest of the shares come back, worth what they were");
        assertApproxEqAbs(vault.convertToAssets(back), 60_000e6, 3);
    }

    function test_queue_comesBeforeADirectExit_andBeforeNewInvestments() public {
        uint256 s1 = _enter(lp1, 50_000e6);
        _enter(lp2, 50_000e6);
        vm.startPrank(lp1);
        vault.approve(address(queue), s1);
        queue.requestRedemption(s1);
        vm.stopPrank();
        assertApproxEqAbs(vault.maxWithdraw(lp2), 50_000e6, 1);
        vm.prank(keeper);
        vm.expectPartialRevert(ExternalPoolVault.ExternalPoolVault__Buffer.selector);
        vault.invest(50_001e6);
    }

    function test_queue_keepsTheLastCash_fromWhoExitsDirectly() public {
        uint256 s1 = _enter(lp1, 50_000e6);
        _enter(lp2, 50_000e6);
        _invest(90_000e6);
        assertApproxEqAbs(vault.maxWithdraw(lp2), 10_000e6, 1);
        vm.startPrank(lp1);
        vault.approve(address(queue), s1);
        queue.requestRedemption(s1);
        vm.stopPrank();
        assertEq(vault.maxWithdraw(lp2), 0, "the 10,000 left are for who is in the queue");
        assertEq(vault.maxRedeem(lp2), 0);
    }

    function test_divest_worksWhileHeld_onlyAllocatorOrSentinel() public {
        _enter(lp1, 100_000e6);
        uint256 got = _invest(90_000e6);
        _loss(2000);
        vm.prank(partner);
        vm.expectRevert(abi.encodeWithSelector(ExternalPoolVault.ExternalPoolVault__Unauthorized.selector, partner));
        vault.divest(got, 0);
        vm.prank(sentinel);
        vm.expectPartialRevert(ExternalPoolVault.ExternalPoolVault__PoolShortfall.selector);
        vault.divest(got, 80_000e6);
        vm.prank(sentinel);
        vault.divest(got, 70_000e6);
        assertEq(vault.poolShares(), 0);
    }

    function test_close_stopsMoneyIn_notOut() public {
        uint256 s1 = _enter(lp1, 10_000e6);
        vm.prank(sentinel);
        vault.close();
        assertEq(vault.maxDeposit(lp2), 0);
        vm.prank(keeper);
        vm.expectRevert(ExternalPoolVault.ExternalPoolVault__Closed.selector);
        vault.invest(1e6);
        vm.prank(sentinel);
        vm.expectRevert(abi.encodeWithSelector(ExternalPoolVault.ExternalPoolVault__Unauthorized.selector, sentinel));
        vault.reopen();
        vm.prank(lp1);
        assertApproxEqAbs(vault.redeem(s1, lp1, lp1), 10_000e6, 1);
    }

    function test_setLimits_onlyOwner_andBounded() public {
        ExternalPoolVault.Limits memory l = _limits();
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(ExternalPoolVault.ExternalPoolVault__Unauthorized.selector, keeper));
        vault.setLimits(l);
        l.toleranceBps = 201;
        vm.prank(admin);
        vm.expectRevert(ExternalPoolVault.ExternalPoolVault__InvalidParams.selector);
        vault.setLimits(l);
        l.toleranceBps = 50;
        vm.prank(admin);
        vault.setLimits(l);
        assertEq(vault.limits().toleranceBps, 50);
    }

    // --- what NextBlock earns ---

    /// @dev The same percentage, read from the same place, as on a premium paid to
    ///      a vault of ours.
    function test_fee_isTheOneOfOurOwnVaults() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        vm.warp(block.timestamp + 180 days);
        _gain(500);
        (, uint256 onAPremium,) = distributor.previewSplit(4_500e6);
        assertEq(onAPremium, 67.5e6);
        assertApproxEqAbs(vault.owedFees(), onAPremium, 1);
        uint256 price = vault.totalAssets();
        vault.checkpoint();
        assertApproxEqAbs(usdc.balanceOf(feeSafe), onAPremium, 1, "sent by itself to the treasury");
        assertEq(vault.accumulatedFees(), 0);
        assertEq(vault.totalAssets(), price, "the price already had it out");
    }

    function test_fee_followsGovernance_forEveryVaultAtOnce() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        vm.prank(admin);
        distributor.setPremiumSplit(300, 1000);
        vm.warp(block.timestamp + 180 days);
        _gain(500);
        assertApproxEqAbs(vault.owedFees(), 135e6, 1);
    }

    function test_fee_isNotTakenTwice_onARecoveredLoss() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        vm.warp(block.timestamp + 30 days);
        _gain(100);
        vault.checkpoint();
        uint256 paid = usdc.balanceOf(feeSafe);
        assertGt(paid, 0);
        uint256 down = pool.totalAssets() * 90 / 10_000;
        pool.lose(down);
        vm.warp(block.timestamp + 1 days);
        vault.checkpoint();
        usdc.mint(address(pool), down);
        vm.warp(block.timestamp + 30 days);
        assertFalse(vault.exitsHeld());
        vault.checkpoint();
        assertApproxEqAbs(usdc.balanceOf(feeSafe), paid, 2, "back to where it was: nothing earned");
    }

    function test_fee_noneOnAJumpNobodyLookedAt() public {
        _enter(lp1, 100_000e6);
        _invest(90_000e6);
        _gain(1000);
        assertTrue(vault.exitsHeld());
        assertEq(vault.owedFees(), 0);
        uint256 live = pool.convertToAssets(vault.rateUnit());
        vm.prank(admin);
        vault.acceptRate(live);
        assertApproxEqAbs(vault.owedFees(), 135e6, 1, "once accepted it is a gain like any other");
    }

    function test_fee_aTreasuryThatCannotReceive_stopsNoExit() public {
        uint256 s1 = _enter(lp1, 100_000e6);
        _invest(50_000e6);
        vm.warp(block.timestamp + 180 days);
        _gain(500);
        vm.mockCallRevert(address(usdc), abi.encodeWithSelector(IERC20.transfer.selector, feeSafe), "refused");
        vm.prank(lp1);
        vault.redeem(s1 / 10, lp1, lp1);
        assertGt(vault.accumulatedFees(), 0, "still owed");
        vm.clearMockedCalls();
        vault.checkpoint();
        assertEq(vault.accumulatedFees(), 0);
        assertApproxEqAbs(usdc.balanceOf(feeSafe), 37.5e6, 1);
    }

    function test_fee_neverTakesTheCashOfTheQueue() public {
        uint256 s1 = _enter(lp1, 100_000e6);
        _invest(90_000e6);
        vm.warp(block.timestamp + 180 days);
        _gain(500);
        vm.startPrank(lp1);
        vault.approve(address(queue), s1);
        queue.requestRedemption(s1);
        vm.stopPrank();
        vault.checkpoint();
        assertEq(usdc.balanceOf(feeSafe), 0);
        assertApproxEqAbs(vault.accumulatedFees(), 67.5e6, 1);
    }

    function test_managementFee_hasTheCeilingOfOurVaults() public {
        assertEq(vault.MAX_MANAGEMENT_FEE_BPS(), vaultA.MAX_MANAGEMENT_FEE_BPS());
        PartnerPoolHarness other = new PartnerPoolHarness(usdc);
        usdc.mint(address(this), 1e6);
        usdc.approve(address(other), 1e6);
        other.deposit(1e6, address(this));
        vm.prank(partner);
        uint256 id = listing.propose(address(other), keccak256("d"));
        vm.prank(syndicate);
        listing.assess(id, keccak256("a"));
        vm.startPrank(admin);
        vm.expectRevert(ExternalPoolVault.ExternalPoolVault__InvalidParams.selector);
        listing.list(id, "X", "X", 1001, _limits());
        ExternalPoolVault charged = ExternalPoolVault(listing.list(id, "X", "X", 100, _limits()));
        RedemptionQueue q = _bindQueue(address(charged));
        vm.stopPrank();
        assertEq(address(q.vault()), address(charged));
        usdc.mint(lp1, 100_000e6);
        vm.startPrank(lp1);
        usdc.approve(address(charged), 100_000e6);
        charged.deposit(100_000e6, lp1);
        vm.stopPrank();
        vm.warp(block.timestamp + 365 days);
        assertEq(charged.owedFees(), 1_000e6, "1% of 100,000 over a year");
        assertEq(charged.totalAssets(), 99_000e6);
    }

    // --- strategies ---

    function _strategyWithBoth() internal returns (StrategyVault s) {
        (s,) = _live(400_000e6);
        vm.startPrank(syndicate);
        s.allocate(address(vaultA), 100_000e6, "");
        s.allocate(address(vault), 150_000e6, "");
        vm.stopPrank();
        _invest(135_000e6);
    }

    function test_strategy_holdsOurVaultsAndAPartnerPool_andLeaves() public {
        StrategyVault s = _strategyWithBoth();
        assertEq(s.heldVaults().length, 2);
        assertApproxEqAbs(s.totalAssets(), 400_000e6, 3);
        vm.warp(block.timestamp + 90 days);
        _gain(300);
        assertApproxEqAbs(s.positionValue(address(vault)), 153_989_250_000, 5);

        uint256 all = vault.balanceOf(address(s));
        vm.prank(syndicate);
        s.requestReduce(address(vault), all);
        vault.fundQueue();
        vm.warp(block.timestamp + EPOCH);
        vm.prank(keeper);
        queue.settleEpoch();
        (uint256 paid,) = s.claimReduce(address(vault));
        assertApproxEqAbs(paid, 153_989_250_000, 5);
    }

    function test_strategy_isHeld_whileThePoolNeedsAReview_butNeverReverts() public {
        StrategyVault s = _strategyWithBoth();
        pool.setSilent(true);
        assertTrue(s.exitsHeld());
        assertEq(s.maxDeposit(lp2), 0);
        assertApproxEqAbs(s.totalAssets(), 400_000e6, 3);
        vm.prank(admin);
        vault.writeOff();
        assertFalse(s.exitsHeld(), "governance can always set the strategy free");
        assertApproxEqAbs(s.totalAssets(), 265_000e6, 3);
    }

    // --- fuzz ---

    function testFuzz_roundTrip_neverPays(uint256 first, uint256 amount, uint256 invested, uint256 gainBps) public {
        first = bound(first, 1e6, 400_000e6);
        amount = bound(amount, 1, 400_000e6);
        gainBps = bound(gainBps, 0, 900);
        _enter(lp1, first);
        invested = bound(invested, 0, first * 9 / 10);
        if (invested != 0) _invest(invested);
        vm.warp(block.timestamp + 365 days);
        _gain(gainBps);
        uint256 shares = _enter(lp2, amount);
        assertLe(vault.convertToAssets(shares), amount);
        uint256 can = vault.maxRedeem(lp2);
        if (can == 0) return;
        vm.prank(lp2);
        uint256 out = vault.redeem(can, lp2, lp2);
        assertLe(out + vault.convertToAssets(vault.balanceOf(lp2)), amount + 1);
    }

    function testFuzz_ordersMoveNoPrice(uint256 invested, uint256 back) public {
        _enter(lp1, 100_000e6);
        invested = bound(invested, 1e6, 90_000e6);
        uint256 got = _invest(invested);
        back = bound(back, 1, got);
        vm.prank(keeper);
        vault.divest(back, 0);
        assertApproxEqAbs(vault.totalAssets(), 100_000e6, 3);
    }
}

/// @notice Reads the vault's value when the pool calls it.
contract PriceProbe {
    ExternalPoolVault internal immutable VAULT;
    uint256 public seen;

    constructor(ExternalPoolVault vault_) {
        VAULT = vault_;
    }

    function read() external {
        seen = VAULT.totalAssets();
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

import {ExternalPoolBase} from "../external/ExternalPoolVault.t.sol";
import {AuditFixture} from "../helpers/AuditFixture.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {StrategyFactory} from "../../src/strategy/StrategyFactory.sol";
import {StrategyVault} from "../../src/strategy/StrategyVault.sol";
import {TrancheDeployer} from "../../src/tranche/TrancheDeployer.sol";
import {TrancheFactory} from "../../src/tranche/TrancheFactory.sol";
import {TranchePool} from "../../src/tranche/TranchePool.sol";
import {TrancheVault} from "../../src/tranche/TrancheVault.sol";

/// @title TrancheBase
/// @author Anton Carlo Santoro
/// @notice A partner pool's vault split in two classes: at least 20% junior, 6% a
///         year to the senior.
abstract contract TrancheBase is ExternalPoolBase {
    TrancheFactory internal trancheFactory;
    TranchePool internal tp;
    TrancheVault internal senior;
    TrancheVault internal junior;
    RedemptionQueue internal seniorQueue;
    RedemptionQueue internal juniorQueue;

    function setUp() public virtual override {
        super.setUp();
        vm.startPrank(admin);
        trancheFactory = new TrancheFactory(
            address(roles), address(compliance), ledger, address(listing), address(new TrancheDeployer())
        );
        factory =
            new StrategyFactory(address(roles), address(usdc), address(compliance), ledger, address(trancheFactory));
        tp = trancheFactory.createTranches(address(vault), "NextBlock Partner Pool", "nbXP-1", _terms());
        senior = tp.senior();
        junior = tp.junior();
        _kyc(address(tp));
        seniorQueue = _bindQueue(address(senior));
        juniorQueue = _bindQueue(address(junior));
        vm.stopPrank();
    }

    function _terms() internal pure returns (TranchePool.Terms memory) {
        return TranchePool.Terms({juniorMinBps: 2000, seniorRateBps: 600, cap: 900_000e6});
    }

    function _in(TrancheVault t, address who, uint256 assets) internal returns (uint256 shares) {
        usdc.mint(who, assets);
        vm.startPrank(who);
        usdc.approve(address(t), assets);
        shares = t.deposit(assets, who);
        vm.stopPrank();
    }

    /// @dev Junior 20, senior 80, all of it working in the partner's pool but the buffer.
    function _filled() internal {
        _in(junior, lp1, 100_000e6);
        _in(senior, lp2, 400_000e6);
        tp.invest();
        _invest(450_000e6);
    }

    function _lose(uint256 assets) internal {
        // What the pool loses in all, so that our part of it is `assets`.
        pool.lose(assets * pool.totalSupply() / vault.poolShares());
        _review();
    }

    function _review() internal {
        uint256 live = pool.convertToAssets(vault.rateUnit());
        vm.prank(admin);
        vault.acceptRate(live);
    }

    function _queueIn(TrancheVault t, RedemptionQueue q, address who, uint256 shares) internal {
        vm.startPrank(who);
        t.approve(address(q), shares);
        q.requestRedemption(shares);
        vm.stopPrank();
    }

    /// @dev The whole way out, with nobody but the keeper that settles the epochs.
    function _bringCash() internal {
        tp.requestCash();
        vault.fundQueue();
        vm.warp(block.timestamp + EPOCH);
        vault.fundQueue();
        vm.prank(keeper);
        queue.settleEpoch();
        tp.claimCash();
    }
}

/// @title TranchePoolTest
/// @author Anton Carlo Santoro
/// @notice Who is paid first, who loses first, who may enter and leave.
contract TranchePoolTest is TrancheBase {
    // --- creation ---

    function test_factory_namesWhatStrategiesMayBuy() public view {
        assertTrue(trancheFactory.isVault(address(senior)));
        assertTrue(trancheFactory.isVault(address(junior)));
        assertTrue(trancheFactory.isVault(address(vault)));
        assertTrue(trancheFactory.isVault(address(vaultA)));
        assertFalse(trancheFactory.isVault(address(tp)));
        assertFalse(trancheFactory.isVault(address(pool)));
        assertEq(senior.symbol(), "nbXP-1-SR");
        assertEq(junior.name(), "NextBlock Partner Pool Junior");
        assertEq(trancheFactory.pools().length, 1);
    }

    function test_create_onlyOwner_onlyVaults_neverAClassAgain() public {
        vm.prank(syndicate);
        vm.expectRevert(abi.encodeWithSelector(TrancheFactory.TrancheFactory__Unauthorized.selector, syndicate));
        trancheFactory.createTranches(address(vaultA), "X", "X", _terms());
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(TrancheFactory.TrancheFactory__NotAVault.selector, address(pool)));
        trancheFactory.createTranches(address(pool), "X", "X", _terms());
        vm.expectRevert(abi.encodeWithSelector(TrancheFactory.TrancheFactory__NotAVault.selector, address(senior)));
        trancheFactory.createTranches(address(senior), "X", "X", _terms());
        TranchePool.Terms memory t = _terms();
        t.juniorMinBps = 499;
        vm.expectRevert(TranchePool.TranchePool__InvalidParams.selector);
        trancheFactory.createTranches(address(vaultA), "X", "X", t);
        t = _terms();
        t.seniorRateBps = 3001;
        vm.expectRevert(TranchePool.TranchePool__InvalidParams.selector);
        trancheFactory.createTranches(address(vaultA), "X", "X", t);
        vm.stopPrank();
    }

    // --- entry ---

    function test_senior_entersOnlyBehindAJunior() public {
        assertEq(senior.maxDeposit(lp2), 0);
        _in(junior, lp1, 100_000e6);
        assertEq(senior.maxDeposit(lp2), 400_000e6, "20% junior carries 80% senior");
        _in(senior, lp2, 400_000e6);
        assertEq(senior.maxDeposit(lp2), 0);
        assertGt(junior.maxDeposit(lp1), 0);
    }

    function test_entry_needsScreening_queueAndAnOpenPool() public {
        assertEq(junior.maxDeposit(outsider), 0);
        vm.prank(admin);
        compliance.setExitQueue(address(junior), address(0));
        assertEq(junior.maxDeposit(lp1), 0);
        vm.prank(admin);
        compliance.setExitQueue(address(junior), address(juniorQueue));
        assertGt(junior.maxDeposit(lp1), 0);
        vm.prank(sentinel);
        tp.close();
        assertEq(junior.maxDeposit(lp1), 0);
        vm.prank(sentinel);
        vm.expectRevert(abi.encodeWithSelector(TranchePool.TranchePool__Unauthorized.selector, sentinel));
        tp.reopen();
        vm.prank(admin);
        tp.reopen();
        assertGt(junior.maxDeposit(lp1), 0);
    }

    /// @dev Cash the vault cannot take would cost the junior the senior's rate.
    function test_entry_neverMoreThanTheVaultCanTake() public {
        _in(junior, lp1, 100_000e6);
        tp.invest();
        _enter(lp2, 750_000e6); // the vault's cap is 1,000,000
        assertApproxEqAbs(senior.maxDeposit(lp2), 150_000e6, 1);
        _in(senior, lp2, 150_000e6 - 1);
        assertLe(senior.maxDeposit(lp2), 1, "what waits to be invested counts too");
    }

    // --- who earns what ---

    function test_goodYear_seniorGetsItsRate_juniorTheRest() public {
        _filled();
        vm.warp(block.timestamp + 365 days);
        _gain(1000);
        (uint256 s, uint256 j) = tp.split();
        assertEq(s, 424_000e6, "400,000 at 6%");
        // 450,000 worked: 45,000 earned, 675 of it to NextBlock, 24,000 to the senior.
        assertApproxEqAbs(j, 120_325e6, 5);
        assertEq(s + j, tp.totalValue());
    }

    function test_poorYear_theJuniorPaysTheRate() public {
        _filled();
        vm.warp(block.timestamp + 365 days);
        (uint256 s, uint256 j) = tp.split();
        assertEq(s, 424_000e6);
        assertApproxEqAbs(j, 76_000e6, 2);
    }

    /// @dev NextBlock earns in the vault below, once, whoever holds it.
    function test_fee_isTakenOnce() public {
        _filled();
        vm.warp(block.timestamp + 180 days);
        _gain(500);
        vault.checkpoint();
        assertApproxEqAbs(usdc.balanceOf(feeSafe), 22_500e6 * 150 / 10_000, 1);
    }

    function test_split_doesNotDependOnHowOftenItIsTouched() public {
        _filled();
        uint256 snap = vm.snapshotState();
        vm.warp(block.timestamp + 100 days);
        (uint256 s, uint256 j) = tp.split();
        vm.revertToState(snap);
        for (uint256 i = 0; i < 100; i++) {
            vm.warp(block.timestamp + 1 days);
            tp.invest();
            tp.harvest();
            tp.requestCash();
        }
        (uint256 s2, uint256 j2) = tp.split();
        assertEq(s2, s);
        assertApproxEqAbs(j2, j, 2);
    }

    // --- who loses what ---

    function test_loss_isTheJuniorsFirst() public {
        _filled();
        _lose(60_000e6);
        (uint256 s, uint256 j) = tp.split();
        assertEq(s, 400_000e6, "the senior has lost nothing");
        assertApproxEqAbs(j, 40_000e6, 5);
        assertEq(senior.maxDeposit(lp2), 0, "and nobody joins it on so thin a cushion");
        assertEq(junior.maxWithdraw(lp1), 0, "nor does the cushion leave");
        assertGt(junior.maxDeposit(lp1), 0, "it may be rebuilt");
    }

    function test_lossBeyondTheJunior_reachesTheSenior() public {
        _filled();
        _lose(150_000e6);
        (uint256 s, uint256 j) = tp.split();
        assertApproxEqAbs(s, 350_000e6, 5);
        assertEq(j, 0);
        assertEq(junior.maxDeposit(lp1), 0, "new money would pay an old loss");
        assertEq(senior.maxDeposit(lp2), 0);
        // What comes back is the senior's until it is whole, then the junior's.
        usdc.mint(address(pool), 70_000e6 * pool.totalSupply() / vault.poolShares());
        _review();
        (s, j) = tp.split();
        assertEq(s, 400_000e6);
        assertApproxEqAbs(j, 20_000e6, 5);
    }

    /// @dev Who leaves after a loss gives up its part of what is still owed, and
    ///      takes nothing from who stays.
    function test_exitOfAnImpairedSenior_leavesTheOthersAsTheyWere() public {
        _in(junior, lp1, 100_000e6);
        uint256 sharesA = _in(senior, lp1, 200_000e6);
        _in(senior, lp2, 200_000e6);
        tp.invest();
        _invest(450_000e6);
        _lose(200_000e6); // 300,000 left for 400,000 owed
        _queueIn(senior, seniorQueue, lp1, sharesA);
        _bringCash();
        uint256 before = senior.convertToAssets(senior.balanceOf(lp2));
        uint256 owedBefore = tp.seniorOwed();
        vm.prank(keeper);
        seniorQueue.settleEpoch();
        vm.prank(lp1);
        (uint256 paid,) = seniorQueue.claim(0);
        assertApproxEqAbs(paid, 150_000e6, 5);
        assertApproxEqAbs(senior.convertToAssets(senior.balanceOf(lp2)), before, 5);
        assertApproxEqAbs(tp.seniorOwed(), owedBefore / 2, 5);
    }

    // --- exits ---

    function test_junior_leavesOnlyDownToItsFloor() public {
        _in(junior, lp1, 100_000e6);
        _in(senior, lp2, 200_000e6);
        assertEq(junior.maxWithdraw(lp1), 50_000e6, "50,000 must stay behind 200,000");
        vm.prank(lp1);
        junior.withdraw(50_000e6, lp1, lp1);
        assertEq(junior.maxWithdraw(lp1), 0);
        uint256 all = senior.balanceOf(lp2);
        vm.prank(lp2);
        senior.redeem(all, lp2, lp2);
        assertApproxEqAbs(junior.maxWithdraw(lp1), 50_000e6, 2, "with the senior gone it is free");
    }

    function test_bothClasses_leaveThroughTheTwoQueues() public {
        _filled();
        vm.warp(block.timestamp + 180 days);
        _gain(500);
        _queueIn(senior, seniorQueue, lp2, senior.balanceOf(lp2));
        _bringCash();
        vm.prank(keeper);
        seniorQueue.settleEpoch();
        vm.prank(lp2);
        (uint256 paidS, uint256 back) = seniorQueue.claim(0);
        assertApproxEqAbs(paidS, 400_000e6 + uint256(400_000e6 * 6 * 187) / 36_500, 5);
        assertLt(back, 1e15);

        uint256 worth = junior.convertToAssets(junior.balanceOf(lp1));
        _queueIn(junior, juniorQueue, lp1, junior.balanceOf(lp1));
        _bringCash();
        vm.prank(keeper);
        juniorQueue.settleEpoch();
        vm.prank(lp1);
        (uint256 paidJ,) = juniorQueue.claim(0);
        assertApproxEqAbs(paidJ, worth, 10);
        assertGt(paidJ, 100_000e6, "it took the rest of the gain");
    }

    function test_queueOfTheSenior_isServedBeforeTheJuniors_andBeforeDirectExits() public {
        _in(junior, lp1, 200_000e6);
        uint256 sh = _in(senior, lp2, 200_000e6);
        tp.invest();
        _bringPart(60_000e6);
        uint256 cash = tp.idleAssets();
        assertGe(cash, 60_000e6);
        _queueIn(senior, seniorQueue, lp2, sh / 4);
        _queueIn(junior, juniorQueue, lp1, junior.balanceOf(lp1) / 4);
        uint256 first = senior.convertToAssets(sh / 4);
        assertApproxEqAbs(senior.maxWithdraw(address(seniorQueue)), first, 1);
        assertApproxEqAbs(junior.maxWithdraw(address(juniorQueue)), cash - first, 2);
        assertEq(senior.maxWithdraw(lp2), 0);
        assertEq(junior.maxWithdraw(lp1), 0);
    }

    /// @dev Cash in the pool the way it gets there: a late premium, a week later.
    function _bringPart(uint256 amount) internal {
        usdc.mint(address(tp), amount);
        tp.harvest();
        vm.warp(block.timestamp + 7 days);
    }

    /// @dev Cash for a junior that cannot leave would go out and back for ever.
    function test_requestCash_asksNothingForAJuniorAtItsFloor() public {
        _filled();
        _queueIn(junior, juniorQueue, lp1, junior.balanceOf(lp1));
        assertEq(tp.requestCash(), 0);
        assertFalse(tp.requestOpen());
    }

    function test_requestCash_oneAtATime_andClaimNeedsOne() public {
        _filled();
        vm.expectRevert(TranchePool.TranchePool__NoRequest.selector);
        tp.claimCash();
        _queueIn(senior, seniorQueue, lp2, senior.balanceOf(lp2) / 2);
        uint256 value = tp.totalValue();
        tp.requestCash();
        assertApproxEqAbs(tp.totalValue(), value, 1, "in the queue it is worth the same");
        vm.expectRevert(abi.encodeWithSelector(TranchePool.TranchePool__RequestOpen.selector, uint256(0)));
        tp.requestCash();
    }

    // --- holds ---

    function test_heldVault_holdsBothClasses() public {
        _filled();
        _gain(1000); // a jump nobody has looked at
        assertTrue(tp.exitsHeld(address(senior)));
        assertFalse(tp.exitsHeld(address(vault)), "it answers for its own two only");
        assertEq(senior.maxWithdraw(lp2), 0);
        assertEq(junior.maxDeposit(lp1), 0);
        vm.expectRevert(TranchePool.TranchePool__Held.selector);
        tp.invest();
        vm.expectRevert(TranchePool.TranchePool__Held.selector);
        tp.requestCash();
    }

    function test_pauseOfOneClass_holdsThatOne() public {
        _in(junior, lp1, 100_000e6);
        _in(senior, lp2, 100_000e6);
        vm.prank(sentinel);
        compliance.setVaultPaused(address(senior), true);
        assertEq(senior.maxWithdraw(lp2), 0);
        assertGt(junior.maxWithdraw(lp1), 0);
    }

    // --- outside money ---

    function test_outsideUsdc_entersOverAWeek_toTheJunior() public {
        _filled();
        (uint256 s, uint256 j) = tp.split();
        usdc.mint(address(tp), 7_000e6);
        assertEq(tp.totalValue(), s + j, "nothing until it is booked");
        tp.harvest();
        assertEq(tp.totalValue(), s + j, "nor at once");
        vm.warp(block.timestamp + 1 days);
        assertEq(tp.idleAssets(), 1_000e6);
        vm.warp(block.timestamp + 6 days);
        assertEq(tp.idleAssets(), 7_000e6);
    }

    function test_dustCannotKeepTheRestLocked() public {
        usdc.mint(address(tp), 7_000e6);
        tp.harvest();
        for (uint256 i = 0; i < 7; i++) {
            vm.warp(block.timestamp + 1 days);
            usdc.mint(address(tp), 1);
            tp.harvest();
        }
        assertApproxEqAbs(tp.idleAssets(), 7_000e6, 10e6);
    }

    function test_sharesSentFromOutside_moveNothing() public {
        _filled();
        uint256 value = tp.totalValue();
        uint256 sh = _enter(lp1, 10_000e6);
        vm.prank(lp1);
        assertTrue(vault.transfer(address(tp), sh));
        assertEq(tp.totalValue(), value);
    }

    function test_onlyTheTwoClasses_moveMoney() public {
        _filled();
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(TranchePool.TranchePool__Unauthorized.selector, admin));
        tp.onWithdraw(1, admin);
        vm.expectRevert(abi.encodeWithSelector(TranchePool.TranchePool__Unauthorized.selector, admin));
        tp.onDeposit(1);
        vm.stopPrank();
    }

    // --- strategies ---

    function test_strategy_buysTheSenior_nextToAVaultOfOurs_andLeaves() public {
        _in(junior, lp1, 100_000e6);
        (StrategyVault s,) = _live(400_000e6);
        vm.startPrank(syndicate);
        s.allocate(address(vaultA), 100_000e6, "");
        s.allocate(address(senior), 200_000e6, "");
        vm.stopPrank();
        tp.invest();
        _invest(270_000e6);
        vm.warp(block.timestamp + 73 days);
        _gain(100);
        assertApproxEqAbs(s.positionValue(address(senior)), 202_400e6, 2, "6% for a fifth of a year");
        uint256 all = senior.balanceOf(address(s));
        vm.prank(syndicate);
        s.requestReduce(address(senior), all);
        _bringCash();
        vm.prank(keeper);
        seniorQueue.settleEpoch();
        (uint256 paid,) = s.claimReduce(address(senior));
        assertGt(paid, 202_400e6);
    }

    // --- fuzz ---

    /// @dev Against the rule written out: junior first, senior its rate, no more.
    function testFuzz_split(uint256 j0, uint256 s0, uint256 elapsed, uint256 up, uint256 down) public {
        j0 = bound(j0, 10_000e6, 170_000e6);
        s0 = bound(s0, 1e6, j0 * 4);
        elapsed = bound(elapsed, 1 days, 700 days);
        _in(junior, lp1, j0);
        _in(senior, lp2, s0);
        tp.invest();
        _invest((j0 + s0) * 9 / 10);
        vm.warp(block.timestamp + elapsed);
        _gain(bound(up, 0, 2000));
        pool.lose(pool.totalAssets() * bound(down, 0, 9000) / 10_000);
        _review();
        uint256 total = vault.convertToAssets(vault.balanceOf(address(tp)));
        uint256 owed = s0 + s0 * 600 * elapsed / (10_000 * 365 days);
        (uint256 s, uint256 j) = tp.split();
        assertEq(s, owed < total ? owed : total);
        assertEq(j, total - s);
    }

    function testFuzz_roundTrip_neverPays(uint256 amount, bool asSenior, uint256 up) public {
        _in(junior, lp1, 100_000e6);
        _in(senior, lp1, 100_000e6);
        tp.invest();
        _invest(100_000e6);
        vm.warp(block.timestamp + 200 days);
        _gain(bound(up, 0, 1000));
        TrancheVault t = asSenior ? senior : junior;
        amount = bound(amount, 1, t.maxDeposit(lp2));
        uint256 shares = _in(t, lp2, amount);
        assertLe(t.convertToAssets(shares), amount);
        uint256 can = t.maxRedeem(lp2);
        if (can == 0) return;
        vm.prank(lp2);
        uint256 out = t.redeem(can, lp2, lp2);
        assertLe(out + t.convertToAssets(t.balanceOf(lp2)), amount + 1);
    }
}

/// @title TrancheOnOurVaultTest
/// @author Anton Carlo Santoro
/// @notice The split of one of our own vaults, with a premium and a claim that go
///         through the claim contracts.
contract TrancheOnOurVaultTest is AuditFixture {
    TranchePool internal tp;
    TrancheVault internal senior;
    TrancheVault internal junior;

    function setUp() public override {
        super.setUp();
        vm.startPrank(admin);
        tp = new TranchePool(
            TranchePool.InitParams({
                underlying: IERC4626(address(vault)),
                protocolRoles: address(roles),
                registry: address(compliance),
                shareLedger: address(vault.shareLedger()),
                seniorName: "S",
                seniorSymbol: "S",
                juniorName: "J",
                juniorSymbol: "J",
                terms: TranchePool.Terms({juniorMinBps: 2000, seniorRateBps: 600, cap: 10_000_000e6})
            })
        );
        senior = tp.senior();
        junior = tp.junior();
        _bind(address(senior));
        _bind(address(junior));
        vm.stopPrank();
        _whitelist(address(tp));
        _in(junior, lpA, 60_000e6);
        _in(senior, lpB, 240_000e6);
        tp.invest();
    }

    function _bind(address v) internal {
        RedemptionQueue q = new RedemptionQueue(address(roles), v, 7 days);
        compliance.setApprovedVenue(address(q), true);
        compliance.setExitQueue(v, address(q));
    }

    function _in(TrancheVault t, address who, uint256 assets) internal {
        _fund(who, assets);
        vm.startPrank(who);
        usdc.approve(address(t), assets);
        t.deposit(assets, who);
        vm.stopPrank();
    }

    /// @dev The pool holds 300,000 of 1,500,000: a fifth of every claim is its own.
    function test_aClaim_isPaidByTheJuniorAlone() public {
        (uint256 s0, uint256 j0) = tp.split();
        assertEq(s0, 240_000e6);
        assertApproxEqAbs(j0, 60_000e6, 2);
        vm.startPrank(address(claims));
        vault.reservePortfolioClaim(1, pid, ALLOCATION);
        vault.payPortfolioClaim(1, pid, cedant, ALLOCATION);
        vm.stopPrank();
        (uint256 s, uint256 j) = tp.split();
        assertEq(s, s0);
        assertApproxEqAbs(j, 40_000e6, 2);
        assertEq(senior.convertToAssets(senior.balanceOf(lpB)), 240_000e6);
    }

    /// @dev With a claim approved and not paid, our vault sells at the price before
    ///      the reserve and redeems at the one after: the junior would pay the gap.
    function test_invest_waitsWhileEntryCostsMoreThanExit() public {
        _in(junior, lpA, 10_000e6);
        vm.prank(address(claims));
        vault.reservePortfolioClaim(1, pid, ALLOCATION);
        assertFalse(tp.exitsHeld());
        vm.expectPartialRevert(TranchePool.TranchePool__EntryLoss.selector);
        tp.invest();
        vm.prank(address(claims));
        vault.payPortfolioClaim(1, pid, cedant, ALLOCATION);
        tp.invest();
        assertEq(tp.idleAssets(), 0);
    }

    function test_whileAClaimAwaitsADecision_nobodyMoves() public {
        assertGt(junior.maxDeposit(lpA), 0);
        vm.mockCall(address(claims), abi.encodeWithSignature("exitsHeld(address)", address(vault)), abi.encode(true));
        assertTrue(tp.exitsHeld());
        assertEq(junior.maxDeposit(lpA), 0);
        assertEq(senior.maxRedeem(lpB), 0);
    }
}

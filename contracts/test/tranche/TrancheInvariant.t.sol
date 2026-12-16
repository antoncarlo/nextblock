// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {TrancheBase} from "./TranchePool.t.sol";
import {PartnerPoolHarness} from "../helpers/PartnerPoolHarness.sol";
import {MockUSDC} from "../../src/MockUSDC.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {ExternalPoolVault} from "../../src/external/ExternalPoolVault.sol";
import {TranchePool} from "../../src/tranche/TranchePool.sol";
import {TrancheVault} from "../../src/tranche/TrancheVault.sol";

/// @title TrancheHandler
/// @author Anton Carlo Santoro
/// @notice Investors of both classes, the orders anyone may give, and a pool that
///         earns and loses, at random.
contract TrancheHandler is Test {
    TranchePool internal immutable TP;
    ExternalPoolVault internal immutable VAULT;
    PartnerPoolHarness internal immutable POOL;
    RedemptionQueue internal immutable VAULT_QUEUE;
    MockUSDC internal immutable USDC;
    address internal immutable KEEPER;
    address internal immutable ADMIN;
    address[2] internal lps;
    RedemptionQueue[2] internal queues;

    uint256 public paidIn;
    uint256 public paidOut;
    uint256 public gained;
    uint256 public seniorExits;
    uint256 public juniorExits;
    uint256 public impaired;
    /// @dev An entry, an exit or an order that cost the class that did not ask for it.
    uint256 public worstHarm;
    /// @dev An exit of the junior, or an entry of the senior, that broke the floor.
    uint256 public floorBroken;

    constructor(
        TranchePool tp_,
        ExternalPoolVault vault_,
        PartnerPoolHarness pool_,
        RedemptionQueue[3] memory queues_,
        MockUSDC usdc_,
        address keeper_,
        address admin_,
        address[2] memory lps_
    ) {
        TP = tp_;
        VAULT = vault_;
        POOL = pool_;
        VAULT_QUEUE = queues_[0];
        queues = [queues_[1], queues_[2]];
        USDC = usdc_;
        KEEPER = keeper_;
        ADMIN = admin_;
        lps = lps_;
    }

    function _t(uint256 k) internal view returns (TrancheVault) {
        return k % 2 == 0 ? TP.senior() : TP.junior();
    }

    function _other(uint256 k) internal view returns (uint256) {
        return _t(k + 1).totalAssets();
    }

    function _harm(uint256 before, uint256 afterwards) internal {
        if (afterwards < before && before - afterwards > worstHarm) worstHarm = before - afterwards;
    }

    function _floor() internal {
        (, uint256 j) = TP.split();
        if (j + 2 < TP.juniorFloor()) floorBroken++;
    }

    function enter(uint256 k, uint256 who, uint256 assets) external {
        TrancheVault t = _t(k);
        address lp = lps[who % 2];
        uint256 most = t.maxDeposit(lp);
        if (most < 1e6) return;
        assets = bound(assets, 1e6, most < 150_000e6 ? most : 150_000e6);
        uint256 other = _other(k);
        USDC.mint(lp, assets);
        vm.startPrank(lp);
        USDC.approve(address(t), assets);
        t.deposit(assets, lp);
        vm.stopPrank();
        paidIn += assets;
        _harm(other, _other(k));
        if (k % 2 == 0) _floor();
    }

    function leave(uint256 k, uint256 who, uint256 shares) external {
        TrancheVault t = _t(k);
        address lp = lps[who % 2];
        uint256 most = t.maxRedeem(lp);
        if (most == 0) return;
        uint256 other = _other(k);
        shares = bound(shares, 1, most);
        vm.prank(lp);
        paidOut += t.redeem(shares, lp, lp);
        _harm(other, _other(k));
        _exited(k);
    }

    function _exited(uint256 k) internal {
        if (k % 2 == 0) {
            seniorExits++;
        } else {
            juniorExits++;
            _floor();
        }
    }

    function queueUp(uint256 k, uint256 who, uint256 shares) external {
        TrancheVault t = _t(k);
        RedemptionQueue q = queues[k % 2];
        address lp = lps[who % 2];
        uint256 last = q.lastRequestEpoch(lp);
        if (last != q.currentEpochId() && q.sharesRequested(last, lp) != 0 && !q.claimed(last, lp)) {
            vm.prank(lp);
            (uint256 paid,) = q.claim(last);
            paidOut += paid;
        }
        uint256 balance = t.balanceOf(lp);
        if (balance == 0) return;
        shares = bound(shares, 1, balance);
        vm.startPrank(lp);
        t.approve(address(q), shares);
        q.requestRedemption(shares);
        vm.stopPrank();
    }

    /// @notice The whole round of the queues, in the order the keeper follows.
    function settleAll() external {
        if (TP.exitsHeld()) return;
        if (!TP.requestOpen()) TP.requestCash();
        VAULT.fundQueue();
        vm.warp(block.timestamp + 7 days);
        if (TP.exitsHeld()) return;
        VAULT.fundQueue();
        vm.prank(KEEPER);
        VAULT_QUEUE.settleEpoch();
        if (TP.requestOpen()) TP.claimCash();
        for (uint256 k = 0; k < 2; k++) {
            uint256 other = _other(k);
            uint256 supply = _t(k).totalSupply();
            vm.prank(KEEPER);
            queues[k].settleEpoch();
            _harm(other, _other(k));
            if (_t(k).totalSupply() != supply) _exited(k);
        }
    }

    function invest(uint256 assets) external {
        if (TP.exitsHeld()) return;
        (uint256 s,) = TP.split();
        TP.invest();
        (uint256 s2,) = TP.split();
        _harm(s, s2);
        uint256 idle = VAULT.idleAssets();
        uint256 waiting = VAULT.convertToAssets(VAULT.balanceOf(address(VAULT_QUEUE))) + 1;
        uint256 kept = VAULT.totalAssets() / 10 + 1;
        kept = (kept > waiting ? kept : waiting) + VAULT.owedFees() + 1;
        if (idle <= kept + 1e6) return;
        vm.prank(KEEPER);
        VAULT.invest(bound(assets, 1e6, idle - kept));
    }

    function poolEarns(uint256 bps) external {
        vm.warp(block.timestamp + 10 days);
        uint256 amount = POOL.totalAssets() * bound(bps, 0, 100) / 10_000;
        USDC.mint(address(POOL), amount);
        gained += amount;
        _review();
    }

    function poolLoses(uint256 bps) external {
        POOL.lose(POOL.totalAssets() * bound(bps, 0, 1500) / 10_000);
        _review();
        if (TP.seniorOwed() > TP.totalValue()) impaired++;
    }

    function outsideMoney(uint256 amount) external {
        amount = bound(amount, 0, 5_000e6);
        USDC.mint(address(TP), amount);
        gained += amount;
        TP.harvest();
    }

    function _review() internal {
        uint256 live = POOL.convertToAssets(VAULT.rateUnit());
        vm.prank(ADMIN);
        VAULT.acceptRate(live);
    }
}

/// @title TrancheInvariantTest
/// @author Anton Carlo Santoro
/// @notice What must hold between the two classes whatever happens.
/// forge-config: default.invariant.runs = 128
/// forge-config: default.invariant.depth = 150
contract TrancheInvariantTest is TrancheBase {
    TrancheHandler internal handler;

    function setUp() public override {
        super.setUp();
        address[2] memory lps = [lp1, lp2];
        RedemptionQueue[3] memory qs = [queue, seniorQueue, juniorQueue];
        handler = new TrancheHandler(tp, vault, pool, qs, usdc, keeper, admin, lps);
        vm.prank(admin);
        roles.setTreasury(feeSafe);
        targetContract(address(handler));
    }

    /// @notice The two classes are worth what there is, no more and no less, and the
    ///         senior never more than it is owed.
    function invariant_theSplitIsTheWhole() public view {
        (uint256 s, uint256 j) = tp.split();
        assertEq(s + j, tp.totalValue());
        assertLe(s, tp.seniorOwed());
        if (s < tp.seniorOwed()) assertEq(j, 0, "the senior loses only once the junior is gone");
    }

    /// @notice The cash and the shares in the books are really there.
    function invariant_booksAreBacked() public view {
        assertGe(usdc.balanceOf(address(tp)), tp.idleAssets());
        assertGe(vault.balanceOf(address(tp)), tp.vaultShares());
    }

    /// @notice What one class does costs the other nothing beyond rounding.
    function invariant_noClassPaysForTheOther() public view {
        assertLe(handler.worstHarm(), 10);
    }

    /// @notice No entry and no exit takes the junior under its floor.
    function invariant_theFloorIsKept() public view {
        assertEq(handler.floorBroken(), 0);
    }

    /// @notice Investors never take out more than they put in plus what was earned.
    function invariant_noMoneyFromNothing() public view {
        assertLe(handler.paidOut(), handler.paidIn() + handler.gained());
    }

    /// @notice One long run where every action counts.
    function test_handlerReachesEveryState() public {
        for (uint256 i = 0; i < 40; i++) {
            handler.enter(1, i, 60_000e6);
            handler.enter(0, i, 120_000e6);
            handler.invest(90_000e6);
            handler.poolEarns(i);
            handler.queueUp(0, i, 20_000e18);
            handler.queueUp(1, i + 1, 5_000e18);
            handler.settleAll();
            handler.outsideMoney(100e6);
            handler.leave(i, i, 100e18);
            if (i % 10 == 9) handler.poolLoses(1500);
            if (i == 39) {
                for (uint256 k = 0; k < 20; k++) {
                    handler.poolLoses(1500);
                }
            }
        }
        assertGt(handler.seniorExits(), 5);
        assertGt(handler.juniorExits(), 5);
        assertGt(handler.impaired(), 0);
        invariant_theSplitIsTheWhole();
        invariant_booksAreBacked();
        invariant_noClassPaysForTheOther();
        invariant_theFloorIsKept();
        invariant_noMoneyFromNothing();
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {ExternalPoolBase} from "./ExternalPoolVault.t.sol";
import {PartnerPoolHarness} from "../helpers/PartnerPoolHarness.sol";
import {MockUSDC} from "../../src/MockUSDC.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {ExternalPoolVault} from "../../src/external/ExternalPoolVault.sol";

/// @title ExternalPoolHandler
/// @author Anton Carlo Santoro
/// @notice Drives investors, the allocator, the queue and the partner pool at random.
contract ExternalPoolHandler is Test {
    ExternalPoolVault internal immutable VAULT;
    PartnerPoolHarness internal immutable POOL;
    RedemptionQueue internal immutable QUEUE;
    MockUSDC internal immutable USDC;
    address internal immutable KEEPER;
    address internal immutable ADMIN;
    address[2] internal lps;

    uint256 public paidIn;
    uint256 public paidOut;
    uint256 public gained;
    uint256 public invests;
    uint256 public exits;
    uint256 public reviews;
    /// @dev Largest move of the price made by an order of the allocator.
    uint256 public worstOrderMove;

    constructor(
        ExternalPoolVault vault_,
        PartnerPoolHarness pool_,
        RedemptionQueue queue_,
        MockUSDC usdc_,
        address keeper_,
        address admin_,
        address[2] memory lps_
    ) {
        VAULT = vault_;
        POOL = pool_;
        QUEUE = queue_;
        USDC = usdc_;
        KEEPER = keeper_;
        ADMIN = admin_;
        lps = lps_;
    }

    function enter(uint256 who, uint256 assets) external {
        address lp = lps[who % 2];
        uint256 most = VAULT.maxDeposit(lp);
        if (most < 1e6) return;
        assets = bound(assets, 1e6, most < 200_000e6 ? most : 200_000e6);
        USDC.mint(lp, assets);
        vm.startPrank(lp);
        USDC.approve(address(VAULT), assets);
        VAULT.deposit(assets, lp);
        vm.stopPrank();
        paidIn += assets;
    }

    function leave(uint256 who, uint256 shares) external {
        address lp = lps[who % 2];
        uint256 most = VAULT.maxRedeem(lp);
        if (most == 0) return;
        shares = bound(shares, 1, most);
        vm.prank(lp);
        paidOut += VAULT.redeem(shares, lp, lp);
        exits++;
    }

    function queueUp(uint256 who, uint256 shares) external {
        address lp = lps[who % 2];
        uint256 epoch = QUEUE.currentEpochId();
        uint256 last = QUEUE.lastRequestEpoch(lp);
        if (last != epoch && QUEUE.sharesRequested(last, lp) != 0 && !QUEUE.claimed(last, lp)) {
            vm.prank(lp);
            (uint256 paid,) = QUEUE.claim(last);
            paidOut += paid;
            exits++;
        }
        uint256 balance = VAULT.balanceOf(lp);
        if (balance == 0) return;
        shares = bound(shares, 1, balance);
        vm.startPrank(lp);
        VAULT.approve(address(QUEUE), shares);
        QUEUE.requestRedemption(shares);
        vm.stopPrank();
    }

    function settle() external {
        if (VAULT.exitsHeld()) return;
        VAULT.fundQueue();
        vm.warp(block.timestamp + 7 days);
        if (VAULT.exitsHeld()) return;
        vm.prank(KEEPER);
        QUEUE.settleEpoch();
    }

    function invest(uint256 assets) external {
        if (VAULT.exitsHeld()) return;
        uint256 idle = VAULT.idleAssets();
        uint256 nav = VAULT.totalAssets();
        uint256 waiting = VAULT.convertToAssets(VAULT.balanceOf(address(QUEUE))) + 1;
        uint256 kept = nav / 10 + 1 > waiting ? nav / 10 + 1 : waiting;
        if (idle <= kept + 1e6) return;
        vm.prank(KEEPER);
        VAULT.invest(bound(assets, 1e6, idle - kept));
        _move(nav);
        invests++;
    }

    function divest(uint256 shares) external {
        uint256 have = VAULT.poolShares();
        if (have == 0) return;
        uint256 nav = VAULT.totalAssets();
        vm.prank(KEEPER);
        VAULT.divest(bound(shares, 1, have), 0);
        _move(nav);
    }

    function poolEarns(uint256 bps) external {
        vm.warp(block.timestamp + 1 days);
        uint256 amount = POOL.totalAssets() * bound(bps, 0, 25) / 10_000;
        USDC.mint(address(POOL), amount);
        gained += amount;
    }

    function poolLoses(uint256 bps) external {
        POOL.lose(POOL.totalAssets() * bound(bps, 0, 300) / 10_000);
    }

    function review() external {
        if (!VAULT.exitsHeld()) return;
        uint256 live = POOL.convertToAssets(VAULT.rateUnit());
        vm.prank(ADMIN);
        VAULT.acceptRate(live);
        reviews++;
    }

    function donate(uint256 amount) external {
        USDC.mint(address(VAULT), bound(amount, 0, 10_000e6));
    }

    function _move(uint256 before) internal {
        uint256 afterwards = VAULT.totalAssets();
        uint256 move = afterwards > before ? afterwards - before : before - afterwards;
        if (move > worstOrderMove) worstOrderMove = move;
    }
}

/// @title ExternalPoolInvariantTest
/// @author Anton Carlo Santoro
/// @notice What must hold whatever the investors, the allocator and the pool do.
/// forge-config: default.invariant.runs = 128
/// forge-config: default.invariant.depth = 150
contract ExternalPoolInvariantTest is ExternalPoolBase {
    ExternalPoolHandler internal handler;

    function setUp() public override {
        super.setUp();
        address[2] memory lps = [lp1, lp2];
        handler = new ExternalPoolHandler(vault, pool, queue, usdc, keeper, admin, lps);
        targetContract(address(handler));
    }

    /// @notice What the books say is really there, in cash and in pool shares.
    function invariant_booksAreBacked() public view {
        assertGe(usdc.balanceOf(address(vault)), vault.idleAssets());
        assertGe(pool.balanceOf(address(vault)), vault.poolShares());
    }

    /// @notice Investors never take out more than they put in plus what the pool earned.
    function invariant_noMoneyFromNothing() public view {
        assertLe(handler.paidOut(), handler.paidIn() + handler.gained());
    }

    /// @notice Moving money between the cash and the pool is never a gain or a loss.
    function invariant_ordersMoveNoPrice() public view {
        assertLe(handler.worstOrderMove(), 3);
    }

    /// @notice While the rate is out of its range nobody trades.
    function invariant_heldMeansNobodyTrades() public view {
        if (!vault.exitsHeld()) return;
        assertEq(vault.maxDeposit(lp1), 0);
        assertEq(vault.maxRedeem(lp1), 0);
        assertEq(vault.maxRedeem(address(queue)), 0);
    }

    /// @notice One long run where every action counts, so the rules above were not
    ///         checked on a vault where nothing happened.
    function test_handlerReachesEveryState() public {
        for (uint256 i = 0; i < 40; i++) {
            handler.enter(i, 50_000e6);
            handler.invest(30_000e6);
            handler.poolEarns(i);
            handler.queueUp(i, 10_000e18);
            handler.settle();
            handler.leave(i + 1, 1_000e18);
            if (i % 7 == 6) handler.poolLoses(250);
            handler.review();
            handler.donate(1e6);
        }
        assertGt(handler.invests(), 5);
        assertGt(handler.exits(), 5);
        assertGt(handler.reviews(), 1);
        invariant_booksAreBacked();
        invariant_noMoneyFromNothing();
        invariant_ordersMoveNoPrice();
    }
}

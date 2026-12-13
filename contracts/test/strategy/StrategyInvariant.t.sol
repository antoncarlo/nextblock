// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CommonBase} from "forge-std/Base.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {StdUtils} from "forge-std/StdUtils.sol";

import {MockUSDC} from "../../src/MockUSDC.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {StrategyVault} from "../../src/strategy/StrategyVault.sol";
import {StrategyBase} from "./StrategyVault.t.sol";

/// @title StrategyHandler
/// @author Anton Carlo Santoro
/// @notice Drives a Live strategy through deposits, exits, orders, outside USDC,
///         harvests and time.
contract StrategyHandler is CommonBase, StdCheats, StdUtils {
    StrategyVault internal s;
    MockUSDC internal usdc;
    InsuranceVault internal vaultA;
    RedemptionQueue internal queueA;
    address internal syndicate;
    address internal keeper;
    address[] internal lps;

    /// @notice USDC that LPs put in minus what they took out.
    uint256 public netIn;
    /// @notice USDC sent to the strategy from outside.
    uint256 public donated;
    /// @notice True when a step the strategy must accept was refused.
    bool public refusedValidStep;
    /// @notice Successful steps, so a run that did nothing is visible.
    uint256 public deposits;
    uint256 public allocations;
    uint256 public reductions;

    constructor(
        StrategyVault s_,
        MockUSDC usdc_,
        InsuranceVault vaultA_,
        RedemptionQueue queueA_,
        address syndicate_,
        address keeper_,
        address[] memory lps_
    ) {
        s = s_;
        usdc = usdc_;
        vaultA = vaultA_;
        queueA = queueA_;
        syndicate = syndicate_;
        keeper = keeper_;
        lps = lps_;
    }

    function deposit(uint256 who, uint256 assets) external {
        address lp = lps[who % lps.length];
        uint256 max = s.maxDeposit(lp);
        if (max == 0) return;
        assets = bound(assets, 1e6, max > 200_000e6 ? 200_000e6 : max);
        usdc.mint(lp, assets);
        vm.startPrank(lp);
        usdc.approve(address(s), assets);
        try s.deposit(assets, lp) {
            netIn += assets;
            deposits++;
        } catch {
            refusedValidStep = true;
        }
        vm.stopPrank();
    }

    function withdraw(uint256 who, uint256 assets) external {
        address lp = lps[who % lps.length];
        uint256 max = s.maxWithdraw(lp);
        if (max == 0) return;
        assets = bound(assets, 1, max);
        vm.prank(lp);
        try s.withdraw(assets, lp, lp) {
            netIn = netIn > assets ? netIn - assets : 0;
        } catch {
            refusedValidStep = true;
        }
    }

    function allocate(uint256 assets) external {
        assets = bound(assets, 1e6, 100_000e6);
        vm.prank(syndicate);
        try s.allocate(address(vaultA), assets, "") {
            allocations++;
        } catch {}
    }

    function reduce(uint256 shares) external {
        uint256 held = vaultA.balanceOf(address(s));
        if (held == 0) return;
        shares = bound(shares, 1, held);
        vm.prank(syndicate);
        try s.requestReduce(address(vaultA), shares) {
            reductions++;
        } catch {}
    }

    function settleAndClaim() external {
        vm.warp(block.timestamp + 7 days + 1);
        vm.prank(keeper);
        try queueA.settleEpoch() {} catch {}
        try s.claimReduce(address(vaultA)) {} catch {}
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 1, 50_000e6);
        usdc.mint(address(s), amount);
        donated += amount;
    }

    function harvest() external {
        s.harvest();
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 10 days));
    }
}

/// @title StrategyInvariantTest
/// @author Anton Carlo Santoro
/// @notice What must hold whatever the order of events.
contract StrategyInvariantTest is StrategyBase {
    StrategyVault internal s;
    StrategyHandler internal handler;

    function setUp() public override {
        super.setUp();
        (s,) = _live(100_000e6);
        address[] memory lps = new address[](2);
        lps[0] = lp1;
        lps[1] = lp2;
        handler = new StrategyHandler(s, usdc, vaultA, queueA, syndicate, keeper, lps);
        targetContract(address(handler));
    }

    /// @notice The price reads the book, and the book never holds more cash than the token balance.
    function invariant_cashBookBacked() public view {
        assertLe(s.idleAssets(), usdc.balanceOf(address(s)));
    }

    /// @notice Nothing is created: NAV never exceeds what came in plus what was given.
    function invariant_noValueFromNothing() public view {
        assertLe(s.totalAssets(), 100_000e6 + handler.netIn() + handler.donated() + 10);
    }

    /// @notice Every deposit and exit within the published limits was accepted.
    function invariant_harnessIsLive() public view {
        assertFalse(handler.refusedValidStep());
    }

    /// @notice The handler reaches the states the invariants speak about.
    function test_handlerReachesOrders() public {
        handler.deposit(0, 300_000e6);
        handler.allocate(60_000e6);
        handler.reduce(type(uint256).max);
        handler.settleAndClaim();
        handler.donate(5_000e6);
        handler.harvest();
        handler.withdraw(1, 1e6);
        assertEq(handler.deposits(), 1);
        assertEq(handler.allocations(), 1);
        assertEq(handler.reductions(), 1);
        assertEq(s.heldVaults().length, 0, "reduced in full and released");
    }

    /// @notice The held set stays within the mandate.
    function invariant_heldVaultsBounded() public view {
        assertLe(s.heldVaults().length, s.mandate().maxVaults);
    }
}

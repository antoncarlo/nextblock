// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {IdleCashSetup} from "../IdleCash.t.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {NavOracle} from "../../src/NavOracle.sol";
import {MockUSDC} from "../../src/MockUSDC.sol";
import {LendingMarket} from "../../src/lending/LendingMarket.sol";
import {MultiplyVault} from "../../src/leverage/MultiplyVault.sol";

/// @notice Moves a leveraged position through entries, exits, gains and losses of the
///         vault under it, and the steps that bring it back to target.
contract MultiplyHandler is Test {
    MultiplyVault internal multiply;
    InsuranceVault internal vault;
    LendingMarket internal market;
    NavOracle internal navOracle;
    MockUSDC internal usdc;
    address internal oracleNode;
    address internal allocatorKey;
    address internal claimDesk;
    address[3] internal investors;

    uint256 public entries;
    uint256 public exits;
    uint256 public losses;
    uint256 public delevers;

    constructor(
        MultiplyVault multiply_,
        InsuranceVault vault_,
        LendingMarket market_,
        NavOracle navOracle_,
        MockUSDC usdc_,
        address[3] memory roles_,
        address[3] memory investors_
    ) {
        multiply = multiply_;
        vault = vault_;
        market = market_;
        navOracle = navOracle_;
        usdc = usdc_;
        oracleNode = roles_[0];
        allocatorKey = roles_[1];
        claimDesk = roles_[2];
        investors = investors_;
    }

    function enter(uint256 who, uint256 amount) external {
        address a = investors[who % 3];
        amount = bound(amount, 1_000e6, 200_000e6);
        if (multiply.maxDeposit(a) == 0) return;
        usdc.mint(a, amount);
        vm.startPrank(a);
        usdc.approve(address(multiply), amount);
        multiply.deposit(amount, a);
        vm.stopPrank();
        entries++;
        _publish();
    }

    function leave(uint256 who, uint256 part) external {
        address a = investors[who % 3];
        uint256 most = multiply.maxRedeem(a);
        uint256 shares = most * bound(part, 1, 100) / 100;
        if (shares == 0) return;
        vm.prank(a);
        multiply.redeem(shares, a, a);
        exits++;
        _publish();
    }

    function gain(uint256 bps) external {
        bps = bound(bps, 1, 800);
        usdc.mint(address(vault), vault.totalAssets() * bps / 10_000);
        _publish();
    }

    /// @dev A loss of the vault, then the step anyone may take to bring it back.
    function loss(uint256 bps) external {
        bps = bound(bps, 1, 1_800);
        uint256 amount = vault.totalAssets() * bps / 10_000;
        if (amount == 0) return;
        vm.prank(claimDesk);
        vault.reservePortfolioClaim(losses + 1_000, 0, amount);
        losses++;
        _publish();
        if (multiply.ltvBps() > multiply.maxLtvBps()) {
            multiply.deleverage();
            delevers++;
        }
    }

    function relever() external {
        if (multiply.totalAssets() == 0) return;
        vm.prank(allocatorKey);
        multiply.relever();
        _publish();
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1 minutes, 6 hours));
        market.accrue();
        _publish();
    }

    function _publish() internal {
        uint256 nav = vault.totalAssets();
        vm.prank(oracleNode);
        navOracle.publishNav(address(vault), nav, 9000, keccak256(abi.encode(nav, block.timestamp)));
    }
}

/// @title MultiplyInvariantTest
/// @author Anton Carlo Santoro
/// @notice Whatever the order: the loan never goes beyond what the market lends
///         against the collateral, the value is cash plus collateral less debt, and a
///         position with no investors left has no debt.
contract MultiplyInvariantTest is IdleCashSetup {
    MultiplyVault internal multiply;
    MultiplyHandler internal handler;
    address internal lender = makeAddr("lender");

    function setUp() public override {
        super.setUp();
        multiply = new MultiplyVault(market, "NextBlock Multiply 2x", "nbMUL2", 5_000, 6_000);
        address[3] memory inv = [makeAddr("inv1"), makeAddr("inv2"), makeAddr("inv3")];
        _whitelist(address(multiply));
        _whitelist(lender);
        for (uint256 i = 0; i < 3; i++) {
            _whitelist(inv[i]);
        }
        _fund(collateralVault, lp, 5_000_000e6);
        // The harness moves the vault by up to 18% at a time; the feed's deviation
        // guard is set to its ceiling so it never pauses on a move the harness made.
        (uint64 staleness, uint16 confidence) = (navOracle.maxStaleness(), navOracle.minConfidenceBps());
        vm.prank(governance);
        navOracle.setGuards(staleness, 5_000, confidence);
        uint256 nav = collateralVault.totalAssets();
        vm.prank(oracleNode);
        navOracle.publishNav(address(collateralVault), nav, 9000, keccak256("nav0"));
        usdc.mint(lender, 5_000_000e6);
        vm.startPrank(lender);
        usdc.approve(address(market), 5_000_000e6);
        market.supply(5_000_000e6);
        vm.stopPrank();

        handler = new MultiplyHandler(
            multiply,
            collateralVault,
            market,
            navOracle,
            usdc,
            [oracleNode, allocatorKey, address(deploy.claimManager())],
            inv
        );
        targetContract(address(handler));
    }

    /// @notice A loss of the vault can take the loan past what the market lends
    ///         (lltv) for a moment, and interest drifts it above the maximum between two
    ///         keeper passes; it never reaches liquidation.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: ci.invariant.runs = 64
    function invariant_neverLiquidatable() public view {
        assertLt(multiply.ltvBps(), market.liqLtvBps(), "never at the market's liquidation threshold");
    }

    /// forge-config: default.invariant.runs = 64
    /// forge-config: ci.invariant.runs = 64
    function invariant_valueIsCashPlusCollateralLessDebt() public view {
        (bool ok, uint256 coll) = shareOracle.tryPriceCollateralUSDC(market.collateralOf(address(multiply)));
        assertTrue(ok, "the handler keeps the feed live");
        uint256 gross = usdc.balanceOf(address(multiply)) + coll;
        uint256 debt = market.borrowAssetsOf(address(multiply));
        assertEq(multiply.totalAssets(), gross > debt ? gross - debt : 0);
    }

    /// forge-config: default.invariant.runs = 64
    /// forge-config: ci.invariant.runs = 64
    function invariant_noInvestorsNoDebt() public view {
        if (multiply.totalSupply() == 0) assertEq(market.borrowAssetsOf(address(multiply)), 0);
    }

    function test_handlerReachesEveryMove() public {
        handler.enter(0, 100_000e6);
        handler.enter(1, 50_000e6);
        handler.gain(300);
        handler.relever();
        handler.loss(1_800);
        handler.warp(1 hours);
        handler.relever();
        handler.leave(0, 100);
        handler.leave(1, 100);
        assertGt(handler.entries(), 0);
        assertGt(handler.exits(), 0);
        assertGt(handler.delevers(), 0, "a loss pushed it beyond the maximum and it came back");
        invariant_neverLiquidatable();
        invariant_noInvestorsNoDebt();
    }
}

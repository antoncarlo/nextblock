// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {IdleCashSetup} from "../IdleCash.t.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {VaultAllocator} from "../../src/VaultAllocator.sol";
import {NavOracle} from "../../src/NavOracle.sol";
import {MockUSDC} from "../../src/MockUSDC.sol";
import {LendingMarket} from "../../src/lending/LendingMarket.sol";
import {LendingSupplyVault} from "../../src/lending/LendingSupplyVault.sol";

/// @notice Moves a vault that lends its free cash through everything at once:
///         deposits, exits, new lines, lending, bringing back, borrowers taking and
///         repaying, time passing.
contract IdleCashHandler is Test {
    InsuranceVault internal vault;
    InsuranceVault internal collateralVault;
    VaultAllocator internal allocator;
    NavOracle internal navOracle;
    MockUSDC internal usdc;
    LendingMarket internal market;
    LendingSupplyVault internal venue;
    address internal allocatorKey;
    address internal oracleNode;
    address internal lp;
    address internal borrower;
    uint256 internal pid;

    /// @notice How many times each move really happened: an invariant that never saw
    ///         money lent, borrowed or brought back proves nothing.
    uint256 public lent;
    uint256 public borrowed;
    uint256 public exits;
    uint256 public lines;

    constructor(
        InsuranceVault vault_,
        InsuranceVault collateralVault_,
        VaultAllocator allocator_,
        NavOracle navOracle_,
        MockUSDC usdc_,
        LendingMarket market_,
        LendingSupplyVault venue_,
        address[4] memory who,
        uint256 pid_
    ) {
        vault = vault_;
        collateralVault = collateralVault_;
        allocator = allocator_;
        navOracle = navOracle_;
        usdc = usdc_;
        market = market_;
        venue = venue_;
        allocatorKey = who[0];
        oracleNode = who[1];
        lp = who[2];
        borrower = who[3];
        pid = pid_;
    }

    function deposit(uint256 amount) external {
        amount = bound(amount, 1e6, 500_000e6);
        usdc.mint(lp, amount);
        vm.startPrank(lp);
        usdc.approve(address(vault), amount);
        vault.deposit(amount, lp);
        vm.stopPrank();
    }

    function exit(uint256 part) external {
        uint256 most = vault.maxWithdraw(lp);
        uint256 amount = most * bound(part, 0, 100) / 100;
        if (amount == 0) return;
        vm.prank(lp);
        vault.withdraw(amount, lp, lp);
        exits++;
    }

    function lend(uint256 part) external {
        uint256 amount = vault.idleRoom() * bound(part, 0, 100) / 100;
        if (amount == 0) return;
        vm.prank(allocatorKey);
        vault.investIdle(amount);
        lent++;
    }

    function bringBack(uint256 part) external {
        uint256 amount = venue.maxWithdraw(address(vault)) * bound(part, 0, 100) / 100;
        if (amount == 0) return;
        vm.prank(allocatorKey);
        vault.divestIdle(amount);
    }

    function line(uint256 part) external {
        uint256 amount = vault.underwritingCapacity() * bound(part, 0, 100) / 100;
        uint256 coverLeft = 2_000_000e6 - vault.portfolioAllocation(pid);
        if (amount > coverLeft) amount = coverLeft;
        // The line must find its cash, in hand or from the market.
        uint256 reachable = usdc.balanceOf(address(vault)) + venue.maxWithdraw(address(vault));
        if (amount < 1e6 || vault.totalPortfolioAllocated() + amount > reachable) return;
        vm.startPrank(allocatorKey);
        uint256 proposal = allocator.proposeAllocation(address(vault), pid, amount);
        allocator.executeAllocation(proposal);
        vm.stopPrank();
        lines++;
    }

    function borrow(uint256 part) external {
        LendingMarket m = market;
        uint256 free = m.totalSupplyAssets() - m.totalBorrowAssets();
        uint256 amount = free * bound(part, 0, 90) / 100;
        if (amount < 1e6) return;
        uint256 collateralUsdc = amount * 2;
        usdc.mint(borrower, collateralUsdc);
        vm.startPrank(borrower);
        usdc.approve(address(collateralVault), collateralUsdc);
        uint256 shares = collateralVault.deposit(collateralUsdc, borrower);
        vm.stopPrank();
        uint256 nav = collateralVault.totalAssets();
        vm.prank(oracleNode);
        navOracle.publishNav(address(collateralVault), nav, 9000, keccak256("nav"));
        vm.startPrank(borrower);
        collateralVault.approve(address(m), shares);
        m.depositCollateral(shares);
        m.borrow(amount, borrower);
        vm.stopPrank();
        borrowed++;
    }

    function repay(uint256 part) external {
        uint256 owed = market.borrowAssetsOf(borrower);
        uint256 amount = owed * bound(part, 0, 100) / 100;
        if (amount == 0) return;
        usdc.mint(borrower, amount);
        vm.startPrank(borrower);
        usdc.approve(address(market), amount);
        market.repay(amount);
        vm.stopPrank();
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1 hours, 10 days));
    }
}

/// @title IdleCashInvariantTest
/// @author Anton Carlo Santoro
/// @notice Whatever the order of moves: the lines are always backed by cash in hand,
///         the vault is worth its cash plus its position in the market, and the
///         market is never lent more than the free capital allows at the time it lends.
contract IdleCashInvariantTest is IdleCashSetup {
    IdleCashHandler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new IdleCashHandler(
            vault,
            collateralVault,
            allocator,
            navOracle,
            usdc,
            market,
            venue,
            [allocatorKey, oracleNode, lp, borrower],
            pid
        );
        // The handler mints test dollars as the deployer would.
        targetContract(address(handler));
    }

    function invariant_linesAreCash() public view {
        assertGe(
            usdc.balanceOf(address(vault)),
            vault.totalPortfolioAllocated() + vault.totalPendingClaims(),
            "every line and reserve is cash in hand"
        );
    }

    function invariant_valueIsCashPlusPosition() public view {
        // No premium, no claim and no fee in this harness: the vault is its holdings.
        assertEq(vault.totalAssets(), usdc.balanceOf(address(vault)) + vault.idleInvested());
    }

    /// @notice The handler does reach the states the invariants are about.
    function test_handlerReachesEveryMove() public {
        handler.lend(100);
        handler.borrow(80);
        handler.warp(5 days);
        handler.exit(100);
        handler.line(50);
        handler.repay(100);
        assertGt(handler.lent(), 0, "money was lent");
        assertGt(handler.borrowed(), 0, "it was borrowed");
        assertGt(handler.exits(), 0, "someone left");
        invariant_linesAreCash();
        invariant_valueIsCashPlusPosition();
    }
}

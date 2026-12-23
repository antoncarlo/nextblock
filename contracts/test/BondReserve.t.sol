// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IdleCashSetup} from "./IdleCash.t.sol";
import {LendingMarket} from "../src/lending/LendingMarket.sol";
import {BondReserve} from "../src/lending/BondReserve.sol";

/// @title BondReserveSetup
/// @author Anton Carlo Santoro
/// @notice A lending market with two direct lenders, one NextBlock vault lending its
///         free cash through the pool, and a reserve that buys government bonds.
abstract contract BondReserveSetup is IdleCashSetup {
    BondReserve internal reserve;
    address internal custodian = makeAddr("custodian");
    address internal lenderA = makeAddr("lenderA");
    address internal lenderB = makeAddr("lenderB");
    bytes32 internal constant TRADE = keccak256("trade confirmation");

    function setUp() public virtual override {
        super.setUp();
        reserve = new BondReserve(market, custodian, address(venue));
        vm.prank(governance);
        market.setBondReserve(address(reserve));
        vm.prank(custodian);
        usdc.approve(address(reserve), type(uint256).max);
        _eligible(lenderA);
        _eligible(lenderB);
    }

    function _eligible(address who) internal {
        vm.startPrank(kycOperator);
        compliance.setWhitelist(who, true);
        compliance.setKycExpiry(who, uint64(block.timestamp + 3650 days));
        vm.stopPrank();
    }

    function _lend(address who, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.startPrank(who);
        usdc.approve(address(market), amount);
        market.supply(amount);
        vm.stopPrank();
    }

    function _sorted(address a, address b) internal pure returns (address[] memory l) {
        l = new address[](2);
        (l[0], l[1]) = a < b ? (a, b) : (b, a);
    }

    function _one(address a) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = a;
    }

    function _none() internal pure returns (address[] memory) {
        return new address[](0);
    }

    function _buy(uint256 cost, uint256 face, uint256 term) internal returns (uint256) {
        address[] memory l = _sorted(lenderA, lenderB);
        address[] memory h = _one(address(vault));
        uint64 maturity = uint64(block.timestamp + term);
        vm.prank(allocatorKey);
        return reserve.buy(cost, face, maturity, TRADE, l, h);
    }

    /// @dev The custodian receives `proceeds` for the bond and returns it.
    function _settle(uint256 id, uint256 proceeds) internal {
        uint256 has = usdc.balanceOf(custodian);
        if (has < proceeds) usdc.mint(custodian, proceeds - has);
        vm.prank(custodian);
        reserve.settle(id, proceeds);
    }
}

/// @title RogueReserveAttacker
/// @author Anton Carlo Santoro
/// @notice A bond book named by a captured governance: it asks the market to collect.
contract RogueReserveAttacker {
    LendingMarket internal immutable target;

    constructor(LendingMarket target_) {
        target = target_;
    }

    function value() external pure returns (uint256) {
        return 0;
    }

    function pull(uint256 amount) external {
        target.settleBonds(amount, 0);
    }
}

/// @title BondReserveTest
/// @author Anton Carlo Santoro
/// @notice Each rule of the bond book, shown by using it and by breaking it.
contract BondReserveTest is BondReserveSetup {
    uint256 internal constant COST = 500_000e6;
    uint256 internal constant FACE = 505_000e6;
    /// @dev Face value of a thirty-day purchase, within the yield limit.
    uint256 internal constant FACE_30 = 504_000e6;

    // --- The income reaches the lenders and the vaults ---

    function test_incomeIsEarnedInAStraightLine() public {
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        uint256 id = _buy(COST, FACE, 90 days);
        assertEq(usdc.balanceOf(custodian), COST, "the money is with the custodian");
        assertEq(market.totalSupplyAssets(), 1_200_000e6, "buying moves value, it does not change it");
        assertEq(market.cash(), 700_000e6);
        assertEq(reserve.bondValue(id), COST);

        vm.warp(block.timestamp + 45 days);
        market.accrue();
        assertEq(reserve.bondValue(id), 502_500e6, "half the time, half the income");
        assertEq(market.totalSupplyAssets(), 1_202_500e6, "the lenders own it as it is earned");
        assertEq(market.cash(), 700_000e6, "income not yet paid is not cash");

        vm.warp(block.timestamp + 60 days);
        market.accrue();
        assertEq(reserve.bondValue(id), FACE, "never above the face value");
    }

    function test_incomeRaisesTheShareOfTheInsuranceVault() public {
        _invest(400_000e6);
        _lend(lenderA, 400_000e6);
        _lend(lenderB, 400_000e6);
        uint256 before = vault.totalAssets();
        _buy(600_000e6, 606_000e6, 90 days);
        vm.warp(block.timestamp + 90 days);
        market.accrue();
        // 6,000 earned, a tenth to the platform, a third of the rest to a third of the deposits.
        assertApproxEqAbs(vault.totalAssets() - before, 1_800e6, 2, "its share of the income, after the fee");
    }

    function test_atMaturityTheMoneyComesBack() public {
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        uint256 id = _buy(COST, FACE_30, 30 days);
        vm.warp(block.timestamp + 30 days);
        _settle(id, FACE_30);
        assertEq(market.bondAssets(), 0);
        assertEq(market.totalSupplyAssets(), 1_204_000e6);
        assertEq(market.cash(), 1_204_000e6);
        assertEq(usdc.balanceOf(address(market)), 1_204_000e6, "all in cash");
        assertEq(reserve.openBonds().length, 0);
        vm.expectRevert(abi.encodeWithSelector(BondReserve.BondReserve__UnknownBond.selector, id));
        reserve.getBond(id);
    }

    function test_aSaleBelowValueIsALossOfTheLenders() public {
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        uint256 id = _buy(COST, FACE_30, 30 days);
        vm.warp(block.timestamp + 15 days);
        _settle(id, 490_000e6);
        assertEq(market.totalSupplyAssets(), 1_190_000e6);
        assertEq(usdc.balanceOf(address(market)), market.cash());
    }

    function test_aBondThatPaysNothingClosesAtZero() public {
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        uint256 id = _buy(COST, FACE_30, 30 days);
        _settle(id, 0);
        assertEq(market.totalSupplyAssets(), 700_000e6);
        assertEq(market.cash(), 700_000e6);
    }

    // --- How much stays in USDC ---

    function test_theLargestLenderSetsTheCash() public {
        _lend(lenderA, 700_000e6);
        _lend(lenderB, 300_000e6);
        vm.expectRevert(abi.encodeWithSelector(BondReserve.BondReserve__CashTooLow.selector, 699_999e6, 700_000e6));
        _buy(300_001e6, 300_001e6, 30 days);
        _buy(300_000e6, 300_000e6, 30 days);
        assertEq(market.cash(), 700_000e6, "the largest lender can leave at once");
        vm.prank(lenderA);
        market.withdraw(700_000e6, lenderA);
    }

    function test_theShareOfDepositsSetsTheCashWithManyLenders() public {
        address[] memory l = new address[](10);
        for (uint160 i = 0; i < 10; i++) {
            l[i] = address(0x10000 + i);
            _eligible(l[i]);
            _lend(l[i], 100_000e6);
        }
        assertEq(reserve.requiredCash(l, _none()), 200_000e6);
        vm.prank(allocatorKey);
        reserve.buy(800_000e6, 800_000e6, uint64(block.timestamp + 30 days), TRADE, l, _none());
        assertEq(market.cash(), 200_000e6);
    }

    function test_whoIsLeftOutCountsAsOneLender() public {
        _lend(lenderA, 500_000e6);
        _lend(lenderB, 500_000e6);
        assertEq(reserve.requiredCash(_none(), _none()), 1_000_000e6, "nobody listed: everything stays");
        assertEq(reserve.requiredCash(_one(lenderA), _none()), 500_000e6);
        assertEq(reserve.requiredCash(_sorted(lenderA, lenderB), _none()), 500_000e6);
    }

    function test_thePoolIsItsHoldersNotOneLender() public {
        _invest(400_000e6);
        _lend(lenderA, 200_000e6);
        assertEq(reserve.requiredCash(_one(lenderA), _one(address(vault))), 400_000e6);
        assertEq(reserve.requiredCash(_one(lenderA), _none()), 400_000e6, "an unlisted holder counts in full");
        assertEq(
            reserve.requiredCash(_sorted(lenderA, address(venue)), _one(address(vault))),
            400_000e6,
            "listing the pool as a lender changes nothing"
        );
        vm.prank(governance);
        reserve.setPool(address(0));
        assertEq(reserve.requiredCash(_one(address(venue)), _none()), 400_000e6, "without a pool it is a lender");
    }

    function test_aPoolPositionWithNoHolderIsOneLender() public {
        address emptyPool = makeAddr("empty pool");
        _eligible(emptyPool);
        _lend(emptyPool, 300_000e6);
        vm.mockCall(emptyPool, abi.encodeWithSignature("totalSupply()"), abi.encode(uint256(0)));
        vm.prank(governance);
        reserve.setPool(emptyPool);
        assertEq(reserve.requiredCash(_none(), _none()), 300_000e6);
    }

    function test_anEmptyMarketNeedsNoCash() public view {
        assertEq(reserve.requiredCash(_none(), _none()), 0);
    }

    function test_theListsMustBeSortedAndWithoutRepeats() public {
        _invest(400_000e6);
        _lend(lenderA, 500_000e6);
        address[] memory twice = new address[](2);
        (twice[0], twice[1]) = (lenderA, lenderA);
        vm.expectRevert(BondReserve.BondReserve__ListNotSorted.selector);
        reserve.requiredCash(twice, _none());
        (twice[0], twice[1]) = (address(vault), address(vault));
        vm.expectRevert(BondReserve.BondReserve__ListNotSorted.selector);
        reserve.requiredCash(_none(), twice);
    }

    function test_moreThanTheCashCannotBeSpent() public {
        _lend(lenderA, 100_000e6);
        vm.expectRevert(abi.encodeWithSelector(BondReserve.BondReserve__CashTooLow.selector, 0, 100_000e6));
        _buy(100_001e6, 100_001e6, 30 days);
    }

    function test_whatHasToBeSoldUnderTheLowLevel() public {
        _lend(lenderA, 500_000e6);
        _lend(lenderB, 500_000e6);
        _buy(COST, COST, 30 days);
        assertEq(reserve.saleNeeded(), 0, "half in cash");
        vm.prank(lenderA);
        market.withdraw(440_000e6, lenderA);
        // 560,000 of deposits, 60,000 in cash: above a tenth.
        assertEq(reserve.saleNeeded(), 0);
        vm.prank(lenderA);
        market.withdraw(10_000e6, lenderA);
        // 550,000 of deposits, 50,000 in cash: under a tenth, back to a fifth.
        assertEq(reserve.saleNeeded(), 60_000e6);
    }

    // --- Loans and exits are paid from cash only ---

    function test_bondsAreNotCashForExitsAndLoans() public {
        _lend(lenderA, 500_000e6);
        _lend(lenderB, 500_000e6);
        _borrow(100_000e6);
        _buy(400_000e6, 400_000e6, 30 days);
        assertEq(market.cash(), 500_000e6);
        vm.prank(lenderA);
        market.withdraw(450_000e6, lenderA);

        vm.prank(lenderB);
        vm.expectRevert(LendingMarket.LendingMarket__InsufficientLiquidity.selector);
        market.withdraw(50_001e6, lenderB);

        _fund(collateralVault, borrower, 400_000e6);
        uint256 nav = collateralVault.totalAssets();
        vm.prank(oracleNode);
        navOracle.publishNav(address(collateralVault), nav, 9000, keccak256("nav2"));
        vm.startPrank(borrower);
        uint256 shares = collateralVault.balanceOf(borrower);
        collateralVault.approve(address(market), shares);
        market.depositCollateral(shares);
        vm.expectRevert(LendingMarket.LendingMarket__InsufficientLiquidity.selector);
        market.borrow(50_001e6, borrower);
        market.borrow(50_000e6, borrower);
        vm.stopPrank();
        assertEq(market.cash(), 0);
        assertEq(venue.liquidity(), 0, "the pool promises only cash");
    }

    // --- What a purchase may record ---

    function test_malformedPurchases() public {
        _lend(lenderA, 500_000e6);
        address[] memory n = _none();
        uint64 end = uint64(block.timestamp + 30 days);
        uint64 today = uint64(block.timestamp);
        uint64 far = uint64(block.timestamp + 92 days + 1);
        vm.startPrank(allocatorKey);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.buy(0, 1, end, TRADE, n, n);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.buy(2, 1, end, TRADE, n, n);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.buy(1, 1, end, bytes32(0), n, n);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.buy(1, 1, today, TRADE, n, n);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.buy(1, 1, far, TRADE, n, n);
        vm.stopPrank();
    }

    function test_theRecordedYieldHasALimit() public {
        _lend(lenderA, 500_000e6);
        _lend(lenderB, 500_000e6);
        // 10% a year for 73 days is 2%.
        vm.expectRevert(abi.encodeWithSelector(BondReserve.BondReserve__YieldTooHigh.selector, 2_000e6 + 1, 2_000e6));
        _buy(100_000e6, 102_000e6 + 1, 73 days);
        _buy(100_000e6, 102_000e6, 73 days);
    }

    function test_noMoreThanTheMostBonds() public {
        _lend(lenderA, 500_000e6);
        _lend(lenderB, 500_000e6);
        for (uint256 i = 0; i < reserve.MAX_BONDS(); i++) {
            _buy(1e6, 1e6, 30 days);
        }
        vm.expectRevert(BondReserve.BondReserve__TooManyBonds.selector);
        _buy(1e6, 1e6, 30 days);
        // Closing one in the middle keeps the others.
        _settle(5, 1e6);
        assertEq(reserve.openBonds().length, 31);
        assertEq(reserve.value(), 31e6);
    }

    function test_aLateBondStopsPurchases() public {
        _lend(lenderA, 500_000e6);
        _lend(lenderB, 500_000e6);
        uint256 id = _buy(1e6, 1e6, 30 days);
        vm.warp(block.timestamp + 35 days);
        assertEq(reserve.overdueBond(), 0, "within the grace");
        vm.warp(block.timestamp + 1);
        assertEq(reserve.overdueBond(), id);
        vm.expectRevert(abi.encodeWithSelector(BondReserve.BondReserve__BondOverdue.selector, id));
        _buy(1e6, 1e6, 30 days);
        _settle(id, 1e6);
        _buy(1e6, 1e6, 30 days);
    }

    // --- Write down ---

    function test_theSentinelLowersAValueAndNothingElse() public {
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        uint256 id = _buy(COST, FACE_30, 30 days);
        vm.prank(sentinel);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.writeDown(id, COST);
        vm.prank(sentinel);
        reserve.writeDown(id, 400_000e6);
        assertEq(market.totalSupplyAssets(), 1_100_000e6, "the loss is booked at once");
        vm.warp(block.timestamp + 20 days);
        market.accrue();
        assertEq(market.totalSupplyAssets(), 1_100_000e6, "it stops earning");
        _settle(id, 400_000e6);
        assertEq(market.totalSupplyAssets(), 1_100_000e6);
    }

    // --- Who may do what ---

    function test_onlyTheRightCallers() public {
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        uint256 id = _buy(COST, FACE_30, 30 days);
        address nobody = makeAddr("nobody");
        bytes memory denied = abi.encodeWithSelector(BondReserve.BondReserve__Unauthorized.selector, nobody);
        address[] memory n = _none();
        uint64 end = uint64(block.timestamp + 30 days);
        vm.startPrank(nobody);
        vm.expectRevert(denied);
        reserve.buy(1, 1, end, TRADE, n, n);
        vm.expectRevert(denied);
        reserve.settle(id, 1);
        vm.expectRevert(denied);
        reserve.writeDown(id, 1);
        vm.expectRevert(denied);
        reserve.setCustodian(nobody);
        vm.expectRevert(denied);
        reserve.setPool(nobody);
        vm.expectRevert(denied);
        reserve.setLimits(2_000, 1_000, 1_000);
        bytes memory notReserve = abi.encodeWithSelector(LendingMarket.LendingMarket__NotBondReserve.selector, nobody);
        vm.expectRevert(notReserve);
        market.releaseForBonds(1, nobody);
        vm.expectRevert(notReserve);
        market.settleBonds(0, 1);
        bytes32 ownerRole = roles.OWNER_ROLE();
        vm.expectRevert(abi.encodeWithSelector(LendingMarket.LendingMarket__Unauthorized.selector, nobody, ownerRole));
        market.setBondReserve(nobody);
        vm.stopPrank();
    }

    function test_theCustodianCannotReturnMoreThanTheFace() public {
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        uint256 id = _buy(COST, FACE_30, 30 days);
        vm.prank(custodian);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.settle(id, FACE_30 + 1);
    }

    function test_thePauseStopsPurchasesNotReturns() public {
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        uint256 id = _buy(COST, FACE_30, 30 days);
        vm.prank(sentinel);
        market.pause();
        vm.expectRevert(LendingMarket.LendingMarket__Paused.selector);
        _buy(1e6, 1e6, 30 days);
        _settle(id, COST);
    }

    function test_theMarketNeverReleasesMoreThanItsCash() public {
        _lend(lenderA, 600_000e6);
        vm.prank(address(reserve));
        vm.expectRevert(LendingMarket.LendingMarket__InsufficientLiquidity.selector);
        market.releaseForBonds(600_000e6 + 1, custodian);
    }

    // --- The fee on the income ---

    /// @dev The platform takes on bond income the same share it takes on interest, 10% here.
    function test_thePlatformTakesItsShareOfTheIncome() public {
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        uint256 id = _buy(COST, FACE, 90 days);
        address recipient = market.feeRecipient();
        uint256 before = _worth(recipient);
        vm.warp(block.timestamp + 90 days);
        market.accrue();
        assertEq(market.totalSupplyAssets(), 1_205_000e6, "all the income is in the supply book");
        assertApproxEqAbs(_worth(recipient) - before, 500e6, 2, "a tenth of the 5,000 earned");
        assertApproxEqAbs(_worth(lenderA) + _worth(lenderB), 1_204_500e6, 2, "the lenders have the rest");
        uint256 shares = market.supplyShares(recipient);
        _settle(id, FACE);
        assertEq(market.supplyShares(recipient), shares, "charged once, not again at maturity");
    }

    function test_aSaleAboveTheRecordedValuePaysTheFeeToo_andALossPaysNone() public {
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        address recipient = market.feeRecipient();
        uint256 first = _buy(100_000e6, 101_000e6, 90 days);
        _settle(first, 101_000e6);
        assertApproxEqAbs(_worth(recipient), 100e6, 2, "a tenth of the 1,000 gained at the sale");
        uint256 shares = market.supplyShares(recipient);
        uint256 second = _buy(100_000e6, 101_000e6, 90 days);
        _settle(second, 90_000e6);
        assertEq(market.supplyShares(recipient), shares, "no fee on a loss");
    }

    function testFuzz_theFeeNeverExceedsItsShare(uint256 cost, uint256 daysHeld) public {
        cost = bound(cost, 1e6, 600_000e6);
        daysHeld = bound(daysHeld, 0, 90);
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        _buy(cost, cost + cost / 100, 90 days);
        vm.warp(block.timestamp + daysHeld * 1 days);
        market.accrue();
        uint256 income = market.totalSupplyAssets() - 1_200_000e6;
        assertLe(_worth(market.feeRecipient()), income * market.protocolFeeBps() / 10_000, "rounded for the lenders");
    }

    function _worth(address who) internal view returns (uint256) {
        return market.supplyShares(who) * (market.totalSupplyAssets() + 1) / (market.totalSupplyShares() + 1e6);
    }

    // --- Whoever is named as reserve pays with its own money ---

    function test_aRogueReserveCannotReachTheApprovalsOfTheLenders() public {
        usdc.mint(lenderA, 1_000_000e6);
        vm.prank(lenderA);
        usdc.approve(address(market), type(uint256).max);
        RogueReserveAttacker rogue = new RogueReserveAttacker(market);
        vm.prank(governance);
        market.setBondReserve(address(rogue));
        vm.expectRevert();
        rogue.pull(1_000_000e6);
        assertEq(usdc.balanceOf(lenderA), 1_000_000e6, "the money approved by a lender did not move");
    }

    // --- Governance ---

    function test_governanceChangesTheBookOnlyWhenEmpty() public {
        _lend(lenderA, 600_000e6);
        _lend(lenderB, 600_000e6);
        uint256 id = _buy(COST, FACE_30, 30 days);
        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(LendingMarket.LendingMarket__BondsOpen.selector, COST));
        market.setBondReserve(address(0));
        vm.expectRevert(BondReserve.BondReserve__BondsOpen.selector);
        reserve.setCustodian(lenderA);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.setCustodian(address(0));
        vm.stopPrank();
        _settle(id, COST);
        vm.startPrank(governance);
        reserve.setCustodian(lenderA);
        assertEq(reserve.custodian(), lenderA);
        market.setBondReserve(address(0));
        vm.stopPrank();
        market.accrue();
        assertEq(market.totalSupplyAssets(), 1_200_000e6);
    }

    function test_theLimitsHaveFloorsAndCeilings() public {
        vm.startPrank(governance);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.setLimits(2_000, 999, 1_000);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.setLimits(1_499, 1_500, 1_000);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.setLimits(10_001, 1_000, 1_000);
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        reserve.setLimits(2_000, 1_000, 2_001);
        reserve.setLimits(3_000, 1_500, 500);
        vm.stopPrank();
        assertEq(reserve.targetCashBps(), 3_000);
        assertEq(reserve.lowCashBps(), 1_500);
        assertEq(reserve.maxYieldBps(), 500);
    }

    function test_theBookNeedsAMarketAndACustodian() public {
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        new BondReserve(LendingMarket(address(0)), custodian, address(0));
        vm.expectRevert(BondReserve.BondReserve__InvalidParams.selector);
        new BondReserve(market, address(0), address(0));
    }

    // --- Any amounts ---

    function testFuzz_lendersOwnWhatComesBack(uint256 a, uint256 b, uint256 part, uint256 term, uint256 paid) public {
        a = bound(a, 10e6, 50_000_000e6);
        b = bound(b, 10e6, 50_000_000e6);
        term = bound(term, 1 days, 92 days);
        _lend(lenderA, a);
        _lend(lenderB, b);
        uint256 most = market.cash() - reserve.requiredCash(_sorted(lenderA, lenderB), _none());
        uint256 cost = bound(part, 1, most);
        uint256 face = cost + cost * 400 * term / (10_000 * 365 days);
        uint256 id = _buy(cost, face, term);
        assertGe(market.cash(), a > b ? a : b, "the largest lender can always leave");
        vm.warp(block.timestamp + term);
        paid = bound(paid, 0, face);
        _settle(id, paid);
        assertEq(market.totalSupplyAssets(), a + b - cost + paid, "deposits less what was spent plus what came back");
        assertEq(usdc.balanceOf(address(market)), market.cash(), "every dollar is there");
    }
}

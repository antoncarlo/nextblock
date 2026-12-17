// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ClaimManager} from "../../src/ClaimManager.sol";
import {PortfolioRegistry} from "../../src/PortfolioRegistry.sol";
import {StrategyVault} from "../../src/strategy/StrategyVault.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";

import {StrategyBase} from "./StrategyVault.t.sol";

/// @title StrategyOpenDepositsTest
/// @author Anton Carlo Santoro
/// @notice A strategy takes money at any time. While a vault it holds has a claim
///         undecided, or approved and not yet paid, the money waits apart and
///         becomes nbST at the price after the decision: whoever comes in then
///         takes no part of that claim, neither loss nor gain, and those already
///         in bear it or keep it as if alone. As OnRe and Nexus Mutual do, entries
///         are never closed by a claim; only the exits wait for its decision.
contract StrategyOpenDepositsTest is StrategyBase {
    ClaimManager internal claims;
    PortfolioRegistry internal portfolios;
    StrategyVault internal s;
    uint256 internal pid;

    address internal cedant = makeAddr("cedant");
    address internal committee = makeAddr("committee");
    address internal newcomer = makeAddr("newcomer");

    uint256 internal constant RAISED = 100_000e6;
    uint256 internal constant IN_VAULT = 40_000e6;
    uint256 internal constant DIRECT_LP = 200_000e6;
    uint256 internal constant LINE = 150_000e6;
    uint256 internal constant CLAIM = 60_000e6;

    function setUp() public override {
        super.setUp();
        claims = ClaimManager(vaultA.claimManager());
        portfolios = vaultA.portfolioRegistry();

        vm.startPrank(admin);
        roles.grantRole(roles.AUTHORIZED_CEDANT_ROLE(), cedant);
        roles.grantRole(roles.CLAIMS_COMMITTEE_ROLE(), committee);
        vaultA.setVaultAllocator(keeper);
        claims.claimReceipt().setAuthorizedMinter(address(claims), true);
        _kyc(newcomer);
        vm.stopPrank();

        vm.prank(cedant);
        pid = portfolios.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "Short-term property",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Property CAT",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: 500_000e6,
                cededPremium: 10_000e6,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp + 30 days)
            })
        );
        vm.startPrank(admin);
        portfolios.startReview(pid);
        portfolios.approvePortfolio(pid, 500);
        portfolios.activatePortfolio(pid);
        claims.setParametricEligible(pid, true);
        vm.stopPrank();

        // A direct LP and the strategy both hold the vault, which writes a line.
        usdc.mint(lp2, DIRECT_LP);
        vm.startPrank(lp2);
        usdc.approve(address(vaultA), DIRECT_LP);
        vaultA.deposit(DIRECT_LP, lp2);
        vm.stopPrank();

        (s,) = _live(RAISED);
        vm.prank(syndicate);
        s.allocate(address(vaultA), IN_VAULT, "");

        vm.prank(keeper);
        vaultA.allocateToPortfolio(pid, LINE);
    }

    function _file() internal returns (uint256 id) {
        vm.prank(cedant);
        id = claims.submitClaim(
            address(vaultA), pid, CLAIM, ClaimManager.ClaimType.PARAMETRIC, keccak256("loss"), uint64(block.timestamp)
        );
        assertTrue(claims.exitsHeld(address(vaultA)), "the vault holds its exits");
    }

    function _price() internal view returns (uint256) {
        return s.convertToAssets(1e18);
    }

    function _request(address who, uint256 assets) internal returns (uint256 shares) {
        usdc.mint(who, assets);
        vm.startPrank(who);
        usdc.approve(address(s), assets);
        shares = s.requestDeposit(assets, who);
        vm.stopPrank();
    }

    function _approveAndPay(uint256 id) internal {
        vm.warp(block.timestamp + claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
        vm.prank(committee);
        claims.approveClaim(id, CLAIM);
        claims.executeClaim(id);
    }

    // --- money can always come in -----------------------------------------------------

    function test_noClaim_requestDepositIsAnOrdinaryDeposit() public {
        assertFalse(s.depositsWait());
        uint256 shares = _request(newcomer, 10_000e6);
        assertGt(shares, 0);
        assertEq(s.pendingDeposit(newcomer), 0);
        assertApproxEqAbs(s.convertToAssets(shares), 10_000e6, 1);
    }

    function test_claimUndecided_moneyComesInAndWaits_outsideThePrice() public {
        _file();
        assertTrue(s.depositsWait());
        assertEq(s.maxDeposit(newcomer), 0, "no immediate nbST with a claim undecided");
        assertGt(s.depositRoom(newcomer), 0, "but the money is taken");
        uint256 navBefore = s.totalAssets();
        uint256 priceBefore = _price();

        assertEq(_request(newcomer, 25_000e6), 0, "no nbST yet");
        assertEq(s.pendingDeposit(newcomer), 25_000e6);
        assertEq(s.totalPendingDeposits(), 25_000e6);
        assertEq(s.totalAssets(), navBefore, "kept apart: not in the price");
        assertEq(_price(), priceBefore);
        assertEq(s.harvest(), 0, "a waiting deposit is not profit");
        assertEq(s.maxWithdraw(lp1), 0, "the exits wait for the decision");

        vm.expectRevert(StrategyVault.Strategy__DepositsWait.selector);
        s.settleDeposit(newcomer);
    }

    function test_heldVaultPaused_takesNothing() public {
        vm.prank(sentinel);
        compliance.setVaultPaused(address(vaultA), true);
        assertEq(s.depositRoom(newcomer), 0, "a paused vault is an emergency: nothing in or out");
        usdc.mint(newcomer, 1_000e6);
        vm.startPrank(newcomer);
        usdc.approve(address(s), 1_000e6);
        vm.expectRevert();
        s.requestDeposit(1_000e6, newcomer);
        vm.stopPrank();
    }

    function test_strategyPaused_takesNothing() public {
        vm.prank(sentinel);
        compliance.setVaultPaused(address(s), true);
        assertEq(s.depositRoom(newcomer), 0);
    }

    function test_waitingDeposit_canBeTakenBack() public {
        _file();
        _request(newcomer, 25_000e6);
        vm.prank(newcomer);
        assertEq(s.cancelDeposit(), 25_000e6);
        assertEq(usdc.balanceOf(newcomer), 25_000e6);
        assertEq(s.totalPendingDeposits(), 0);
        vm.prank(newcomer);
        vm.expectRevert(abi.encodeWithSelector(StrategyVault.Strategy__NoPendingDeposit.selector, newcomer));
        s.cancelDeposit();
    }

    // --- who comes in during a claim takes no part of it -------------------------------

    function test_claimPaid_newcomerUntouched_oldHoldersAsIfAlone() public {
        uint256 id = _file();
        uint256 snap = vm.snapshotState();
        _approveAndPay(id);
        s.accrueFees(); // the same fees as when the waiting deposit is settled
        uint256 lp1Alone = s.convertToAssets(s.balanceOf(lp1));
        vm.revertToState(snap);

        _request(newcomer, 50_000e6);
        _approveAndPay(id);
        assertFalse(s.depositsWait(), "decided and paid");
        uint256 shares = s.settleDeposit(newcomer);

        assertApproxEqAbs(s.convertToAssets(shares), 50_000e6, 2, "the newcomer pays nothing of the claim");
        assertApproxEqAbs(s.convertToAssets(s.balanceOf(lp1)), lp1Alone, 2, "the old holders bear it as if alone");
        assertLt(lp1Alone, RAISED, "and they did bear it");
    }

    function test_claimRejected_newcomerGainsNothing() public {
        uint256 id = _file();
        uint256 lp1Before = s.convertToAssets(s.balanceOf(lp1));
        _request(newcomer, 50_000e6);
        vm.prank(committee);
        claims.rejectClaim(id, "unfounded");
        uint256 shares = s.settleDeposit(newcomer);
        assertApproxEqAbs(s.convertToAssets(shares), 50_000e6, 2);
        assertApproxEqAbs(s.convertToAssets(s.balanceOf(lp1)), lp1Before, 2);
    }

    /// @notice Approved and not yet paid, the reserve is booked and may still come
    ///         back if the committee changes its mind. Deposits keep waiting, so
    ///         nobody buys the reserve at a discount.
    function test_approvedThenRejected_newcomerCannotPocketTheReserve() public {
        uint256 id = _file();
        vm.warp(block.timestamp + claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
        vm.prank(committee);
        claims.approveClaim(id, CLAIM);
        assertFalse(claims.exitsHeld(address(vaultA)), "approved: the claim hold is over");
        assertTrue(s.depositsWait(), "but the reserve is booked: deposits still wait");
        uint256 lp1Before = s.convertToAssets(s.balanceOf(lp1));

        assertEq(_request(newcomer, 50_000e6), 0);
        vm.prank(committee);
        claims.rejectClaim(id, "approved by mistake");
        uint256 shares = s.settleDeposit(newcomer);

        assertApproxEqAbs(s.convertToAssets(shares), 50_000e6, 2, "the newcomer pockets nothing");
        assertGe(s.convertToAssets(s.balanceOf(lp1)) + 2, lp1Before, "the holders already in get their reserve back");
    }

    function testFuzz_newcomerNeverTouchedByTheClaim(uint256 amount, bool pay) public {
        amount = bound(amount, 1_000e6, 800_000e6);
        uint256 id = _file();
        uint256 snap = vm.snapshotState();
        if (pay) {
            _approveAndPay(id);
        } else {
            vm.prank(committee);
            claims.rejectClaim(id, "unfounded");
        }
        s.accrueFees(); // the same fees as when the waiting deposit is settled
        uint256 lp1Alone = s.convertToAssets(s.balanceOf(lp1));
        vm.revertToState(snap);

        _request(newcomer, amount);
        if (pay) {
            _approveAndPay(id);
        } else {
            vm.prank(committee);
            claims.rejectClaim(id, "unfounded");
        }
        uint256 shares = s.settleDeposit(newcomer);
        assertApproxEqAbs(s.convertToAssets(shares), amount, 2);
        assertApproxEqAbs(s.convertToAssets(s.balanceOf(lp1)), lp1Alone, 2);
    }
}

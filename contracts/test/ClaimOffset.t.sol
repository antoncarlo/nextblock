// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {DeployStack} from "../script/DeployStack.s.sol";
import {DeployRedemptionQueue} from "../script/DeployRedemptionQueue.s.sol";
import {ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {PremiumDistributor} from "../src/PremiumDistributor.sol";
import {PastPremiumPool} from "../src/PastPremiumPool.sol";
import {VaultAllocator} from "../src/VaultAllocator.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {RedemptionQueue} from "../src/RedemptionQueue.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {ClaimManager} from "../src/ClaimManager.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

/// @title ClaimOffsetTest
/// @author Anton Carlo Santoro
/// @notice A cedant that still owes premium on a portfolio is paid its claims
///         less what it owes. What is kept is premium: it leaves the reserve of
///         the claim for the distributor, which takes its fees and passes the
///         rest on by the days it pays for, as it would a premium the cedant had
///         paid. Run on the stack the deployment scripts build.
contract ClaimOffsetTest is Test, ProtocolRoleConstants {
    /// @dev What the cedant ceded on every portfolio of these tests.
    uint256 internal constant CEDED = 120_000e6;

    /// @dev Anvil default key #0: a publicly known test key.
    uint256 internal constant ANVIL_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    uint256 internal constant YEAR = 360 days;

    DeployStack internal stack;
    ComplianceRegistry internal compliance;
    PortfolioRegistry internal portfolios;
    PremiumDistributor internal distributor;
    PastPremiumPool internal pool;
    VaultAllocator internal allocator;
    InsuranceVault internal vault;
    RedemptionQueue internal queue;
    ShareTimeLedger internal ledger;
    MockUSDC internal usdc;
    ClaimManager internal claims;

    address internal governance;
    address internal syndicate = makeAddr("syndicate");
    address internal sentinel = makeAddr("sentinel");
    address internal committee = makeAddr("committee");
    address internal allocatorKey = makeAddr("allocatorKey");
    address internal oracleNode = makeAddr("oracleNode");
    address internal company = makeAddr("company");
    address internal kycOperator = makeAddr("kycOperator");
    address internal anna = makeAddr("anna");
    address internal bruno = makeAddr("bruno");
    address internal carla = makeAddr("carla");
    address internal stranger = makeAddr("stranger");

    uint256 internal start;

    function setUp() public {
        vm.warp(1_800_000_000);
        governance = vm.addr(ANVIL_PK);
        DeployRedemptionQueue deploy = new DeployRedemptionQueue();
        // The figures below are about premium and queue, checked to the unit: no fee.
        deploy.withoutFees();
        deploy.runWithRoles(
            ANVIL_PK,
            false,
            7 days,
            DeployStack.RoleConfig({
                owner: governance,
                curator: syndicate,
                sentinel: sentinel,
                committee: committee,
                allocatorBot: allocatorKey,
                oracleNode: oracleNode,
                cedant: company,
                kycOperator: kycOperator
            })
        );
        stack = deploy.stack();
        queue = deploy.queue();
        compliance = stack.compliance();
        portfolios = stack.portfolioRegistry();
        distributor = stack.distributor();
        pool = stack.pastPremiumPool();
        allocator = stack.allocator();
        vault = stack.vault();
        ledger = stack.shareLedger();
        claims = stack.claimManager();
        usdc = stack.usdc();

        vm.startPrank(kycOperator);
        address[3] memory lps = [anna, bruno, carla];
        for (uint256 i = 0; i < lps.length; i++) {
            compliance.setWhitelist(lps[i], true);
            compliance.setKycExpiry(lps[i], uint64(block.timestamp + 3650 days));
        }
        vm.stopPrank();
        start = block.timestamp;
    }

    // --- The rule -----------------------------------------------------------------------

    /// @notice Nothing owed, nothing kept: the claim is paid whole.
    function test_aCedantThatPaidItsPremiumIsPaidItsClaimWhole() public {
        uint256 id = _onRisk(60_000e6);
        _pay(id, CEDED);
        assertEq(distributor.premiumOwed(id), 0);
        skip(30 days);
        uint256 claimId = _approvedClaim(id, 25_000e6);
        assertEq(distributor.claimOffset(id, 25_000e6), 0);

        uint256 before = usdc.balanceOf(company);
        claims.executeClaim(claimId);
        assertEq(usdc.balanceOf(company) - before, 25_000e6);
        assertEq(distributor.premiumOffset(id), 0);
    }

    /// @notice The cedant owes more than the claim: all of the claim is premium,
    ///         and it is divided as a premium paid that day would have been.
    function test_aClaimSmallerThanWhatIsOwedGoesAllToThePremium() public {
        uint256 id = _onRisk(60_000e6);
        _pay(id, 20_000e6);
        assertEq(distributor.premiumOwed(id), 100_000e6);
        skip(90 days);
        uint256 claimId = _approvedClaim(id, 30_000e6);
        assertEq(distributor.claimOffset(id, 30_000e6), 30_000e6);

        (uint256 lpQuota, uint256 protocolFee, uint256 underwritingFee,) =
            distributor.previewPortfolioSplit(id, 30_000e6);
        (uint256 past, uint256 future) = distributor.previewDays(id, lpQuota);
        assertGt(past, 0);
        assertGt(future, 0);
        Books memory b = _books(id);

        vm.expectEmit(true, true, false, true, address(claims));
        emit ClaimManager.ClaimOffsetAgainstPremium(claimId, id, 30_000e6, 0);
        vm.prank(stranger);
        claims.executeClaim(claimId);

        assertEq(usdc.balanceOf(company), b.company, "the cedant receives nothing");
        assertEq(usdc.balanceOf(stranger), 0);
        assertEq(distributor.premiumOwed(id), 70_000e6, "what was kept is premium received");
        assertEq(distributor.premiumOffset(id), 30_000e6);
        assertEq(b.reserve - vault.totalPendingClaims(), 30_000e6, "the reserve is used in full");
        assertEq(usdc.balanceOf(governance) - b.treasury, protocolFee);
        assertEq(usdc.balanceOf(syndicate) - b.syndicate, underwritingFee);
        assertEq(usdc.balanceOf(address(pool)) - b.pool, past);
        assertEq(vault.portfolioPremium(id) - b.vaultPremium, future);
        assertEq(protocolFee + underwritingFee + past + future, 30_000e6, "every unit is somewhere");
        assertEq(usdc.balanceOf(address(distributor)), 0);
        assertEq(usdc.balanceOf(address(claims)), 0, "the ClaimManager holds nothing");
        assertApproxEqAbs(
            vault.totalAssets() - b.assets,
            _earnedByTheClaim(b.unearned, 30_000e6, 60_000e6),
            2,
            "paying the claim earned the premium of the cover it used, and moved nothing else"
        );
        assertEq(uint8(claims.getClaim(claimId).status), uint8(ClaimManager.ClaimStatus.PAID));
    }

    /// @notice The cedant owes less than the claim: it is paid the difference.
    function test_aClaimLargerThanWhatIsOwedIsPaidLessWhatIsOwed() public {
        uint256 id = _onRisk(60_000e6);
        _pay(id, 110_000e6);
        skip(90 days);
        uint256 claimId = _approvedClaim(id, 30_000e6);
        assertEq(distributor.claimOffset(id, 30_000e6), 10_000e6);

        uint256 before = usdc.balanceOf(company);
        uint256 reserveBefore = vault.totalPendingClaims();
        vm.expectEmit(true, true, false, true, address(claims));
        emit ClaimManager.ClaimOffsetAgainstPremium(claimId, id, 10_000e6, 20_000e6);
        claims.executeClaim(claimId);
        assertEq(usdc.balanceOf(company) - before, 20_000e6);
        assertEq(distributor.premiumOwed(id), 0);
        assertEq(reserveBefore - vault.totalPendingClaims(), 30_000e6);
        assertEq(usdc.balanceOf(address(distributor)), 0);

        // Nothing is owed any more: the next claim is paid whole.
        uint256 next = _approvedClaim(id, 5_000e6);
        before = usdc.balanceOf(company);
        claims.executeClaim(next);
        assertEq(usdc.balanceOf(company) - before, 5_000e6);
    }

    /// @notice A claim that uses up the line leaves the vault no cover to give:
    ///         it takes no premium for days to come, and what is kept from the
    ///         claim is all for who carried the risk so far.
    function test_whenTheClaimUsesUpTheLineAllOfItIsForTheDaysGone() public {
        uint256 id = _onRisk(60_000e6);
        skip(90 days);
        uint256 claimId = _approvedClaim(id, 60_000e6);
        assertEq(vault.portfolioAllocation(id), 0);
        assertEq(distributor.claimOffset(id, 60_000e6), 60_000e6);

        (uint256 lpQuota,,,) = distributor.previewPortfolioSplit(id, 60_000e6);
        claims.executeClaim(claimId);
        assertEq(vault.portfolioPremium(id), 0, "the vault took none");
        assertEq(usdc.balanceOf(address(pool)), lpQuota);
        PastPremiumPool.SetAside memory s = pool.getSetAside(0);
        assertEq(s.from, start);
        assertEq(s.to, block.timestamp);
        assertEq(s.amount, lpQuota);
        // Anna and Bruno held equal shares on every one of those days.
        _assertPaid(pool.owedTo(0, anna), lpQuota / 2);
        _assertPaid(pool.owedTo(0, bruno), lpQuota / 2);
    }

    /// @notice A claim paid after the end of the cover: what is kept is all for
    ///         the days of the cover, and the portfolio stops being unsettled
    ///         only when nothing is owed.
    function test_afterTheEndWhatIsKeptIsForTheDaysOfTheCover() public {
        uint256 id = _onRisk(60_000e6);
        _pay(id, 100_000e6);
        assertFalse(distributor.isUnsettled(id), "still on risk");
        skip(YEAR - 1 days);
        uint256 claimId = _approvedClaim(id, 30_000e6);
        skip(10 days);
        portfolios.markExpired(id);
        assertTrue(distributor.isUnsettled(id));
        assertEq(distributor.claimOffset(id, 30_000e6), 20_000e6);

        (uint256 lpQuota,,,) = distributor.previewPortfolioSplit(id, 20_000e6);
        uint256 premiumBefore = vault.portfolioPremium(id);
        uint256 poolBefore = usdc.balanceOf(address(pool));
        uint256 before = usdc.balanceOf(company);
        claims.executeClaim(claimId);
        assertEq(usdc.balanceOf(company) - before, 10_000e6);
        assertEq(vault.portfolioPremium(id), premiumBefore);
        assertEq(usdc.balanceOf(address(pool)) - poolBefore, lpQuota);
        assertEq(pool.getSetAside(pool.setAsideCount() - 1).to, start + YEAR);
        assertFalse(distributor.isUnsettled(id), "nothing is owed any more");
    }

    // --- Who may ------------------------------------------------------------------------

    function test_onlyTheClaimManagerPaysPremiumOutOfAClaim() public {
        uint256 id = _onRisk(60_000e6);
        skip(30 days);
        usdc.mint(address(distributor), 10_000e6);
        vm.prank(company);
        vm.expectRevert(
            abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__NotClaimManager.selector, company)
        );
        distributor.receiveClaimOffset(id, 10_000e6);

        vm.prank(stranger);
        vm.expectRevert();
        distributor.setClaimManager(stranger);
        vm.prank(stranger);
        vm.expectRevert();
        claims.setPremiumDistributor(stranger);
        vm.startPrank(governance);
        vm.expectRevert(PremiumDistributor.PremiumDistributor__InvalidParams.selector);
        distributor.setClaimManager(address(0));
        vm.expectRevert(ClaimManager.ClaimManager__InvalidParams.selector);
        claims.setPremiumDistributor(address(0));
        vm.stopPrank();
    }

    /// @notice The distributor takes as premium only money that is there, and
    ///         only as much as is owed.
    function test_theDistributorRefusesAnOffsetThatIsNotThereOrNotOwed() public {
        uint256 id = _onRisk(60_000e6);
        skip(30 days);
        vm.startPrank(address(claims));
        // Nothing arrived: there is nothing to pass on.
        vm.expectRevert();
        distributor.receiveClaimOffset(id, 10_000e6);
        vm.expectRevert(abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__OffsetRefused.selector, id, 0));
        distributor.receiveClaimOffset(id, 0);
        vm.stopPrank();

        usdc.mint(address(distributor), CEDED + 1);
        vm.prank(address(claims));
        vm.expectRevert(
            abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__OffsetRefused.selector, id, CEDED + 1)
        );
        distributor.receiveClaimOffset(id, CEDED + 1);
    }

    /// @notice Fees the distributor holds because they could not be sent are not
    ///         premium: an offset that did not arrive is not paid out of them.
    function test_anOffsetThatDidNotArriveIsNotPaidOutOfTheFeesHeld() public {
        uint256 id = _onRisk(60_000e6);
        address roles = address(stack.protocolRoles());
        vm.prank(governance);
        (bool ok,) = roles.call(abi.encodeWithSignature("setTreasury(address)", address(0)));
        assertTrue(ok);
        _pay(id, 60_000e6);
        uint256 held = distributor.accruedProtocolFees();
        assertGt(held, 0, "a fee with nowhere to go is held");
        assertEq(usdc.balanceOf(address(distributor)), held + distributor.accruedUnderwritingFees());
        skip(30 days);

        vm.prank(address(claims));
        vm.expectRevert(abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__OffsetRefused.selector, id, held));
        distributor.receiveClaimOffset(id, held);

        // The same amount, once the vault has sent it, is taken.
        usdc.mint(address(distributor), held);
        vm.prank(address(claims));
        distributor.receiveClaimOffset(id, held);
        assertEq(distributor.premiumOffset(id), held);
        assertEq(
            usdc.balanceOf(address(distributor)),
            distributor.accruedProtocolFees() + distributor.accruedUnderwritingFees()
        );
    }

    /// @notice A portfolio no vault is bound to has no claim to take premium from.
    function test_nothingIsKeptWhereNoVaultIsBound() public view {
        assertEq(distributor.claimOffset(999, 1_000e6), 0);
    }

    // --- Fuzz -----------------------------------------------------------------------------

    /// @notice Whatever was paid, whatever the claim and whenever it is paid: the
    ///         cedant receives the claim less what it owed and never more, the
    ///         reserve is used in full, and every unit kept is somewhere.
    function testFuzz_theCedantIsPaidTheClaimLessWhatItOwes(uint256 paid, uint256 claim, uint256 elapsed) public {
        paid = bound(paid, 0, CEDED + 10_000e6);
        claim = bound(claim, 1, 60_000e6);
        elapsed = bound(elapsed, 1 days, YEAR - 2 days);
        uint256 id = _onRisk(60_000e6);
        if (paid != 0) _pay(id, paid);
        skip(elapsed);
        uint256 claimId = _approvedClaim(id, claim);

        uint256 owed = distributor.premiumOwed(id);
        assertEq(owed, paid >= CEDED ? 0 : CEDED - paid);
        uint256 kept = owed < claim ? owed : claim;
        assertEq(distributor.claimOffset(id, claim), kept);

        Books memory b = _books(id);
        claims.executeClaim(claimId);
        Books memory a = _books(id);

        assertEq(a.company - b.company, claim - kept);
        assertEq(b.reserve - a.reserve, claim);
        assertEq(distributor.premiumOwed(id), owed - kept);
        assertEq(
            (a.treasury + a.syndicate + a.pool + a.vaultPremium) - (b.treasury + b.syndicate + b.pool + b.vaultPremium),
            kept
        );
        assertEq(usdc.balanceOf(address(distributor)), 0);
        assertEq(usdc.balanceOf(address(claims)), 0);
        assertApproxEqAbs(a.assets - b.assets, _earnedByTheClaim(b.unearned, claim, 60_000e6), 2);
    }

    // --- Helpers ----------------------------------------------------------------------------

    /// @dev Where the money is, at one instant.
    struct Books {
        uint256 company;
        uint256 treasury;
        uint256 syndicate;
        uint256 pool;
        uint256 vaultPremium;
        uint256 reserve;
        uint256 assets;
        uint256 unearned;
    }

    function _books(uint256 id) internal view returns (Books memory b) {
        b.company = usdc.balanceOf(company);
        b.treasury = usdc.balanceOf(governance);
        b.syndicate = usdc.balanceOf(syndicate);
        b.pool = usdc.balanceOf(address(pool));
        b.vaultPremium = vault.portfolioPremium(id);
        b.reserve = vault.totalPendingClaims();
        b.assets = vault.totalAssets();
        (, b.unearned,,,,,,) = vault.getVaultAccounting();
    }

    /// @dev The premium of the part of the line a claim uses, never above the claim.
    function _earnedByTheClaim(uint256 unearned, uint256 claim, uint256 line) internal pure returns (uint256 earned) {
        earned = unearned * claim / line;
        if (earned > claim) earned = claim;
    }

    /// @dev Anna and Bruno in with equal capital, a portfolio of the company on
    ///      risk for a year from now, and a line of `line` on it.
    function _onRisk(uint256 line) internal returns (uint256 id) {
        _deposit(anna, 100_000e6);
        _deposit(bruno, 100_000e6);
        id = _portfolio(start, start + YEAR);
        _line(id, line);
        vm.prank(governance);
        claims.setParametricEligible(id, true);
    }

    /// @dev A claim of the company for a loss now, approved and reserved.
    function _approvedClaim(uint256 id, uint256 amount) internal returns (uint256 claimId) {
        vm.prank(company);
        claimId = claims.submitClaim(
            address(vault),
            id,
            amount,
            ClaimManager.ClaimType.PARAMETRIC,
            keccak256("evidence"),
            uint64(block.timestamp)
        );
        skip(claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
        vm.prank(committee);
        claims.approveClaim(claimId, amount);
    }

    /// @dev Paid what it is owed, to within the rounding, and never more.
    function _assertPaid(uint256 paid, uint256 owed) internal pure {
        assertLe(paid, owed);
        assertGe(paid + 1, owed);
    }

    function _deposit(address lp, uint256 amount) internal {
        usdc.mint(lp, amount);
        vm.startPrank(lp);
        usdc.approve(address(vault), amount);
        vault.deposit(amount, lp);
        vm.stopPrank();
    }

    /// @dev A portfolio of the company, approved, on risk, bound to the vault.
    function _portfolio(uint256 inception, uint256 expiry) internal returns (uint256 id) {
        vm.prank(company);
        id = portfolios.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "EU Property CAT",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Property CAT",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: 2_000_000e6,
                cededPremium: 120_000e6,
                inceptionTime: uint64(inception),
                expiryTime: uint64(expiry)
            })
        );
        vm.startPrank(syndicate);
        portfolios.startReview(id);
        portfolios.approvePortfolio(id, 6_500);
        portfolios.activatePortfolio(id);
        distributor.setPortfolioVault(id, address(vault));
        vm.stopPrank();
    }

    function _line(uint256 id, uint256 amount) internal {
        vm.startPrank(allocatorKey);
        uint256 proposal = allocator.proposeAllocation(address(vault), id, amount);
        allocator.executeAllocation(proposal);
        vm.stopPrank();
    }

    function _pay(uint256 id, uint256 gross) internal {
        usdc.mint(company, gross);
        vm.startPrank(company);
        usdc.approve(address(distributor), gross);
        distributor.receivePremium(id, gross);
        vm.stopPrank();
    }
}

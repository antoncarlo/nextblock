// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";

import {DeployStack} from "../script/DeployStack.s.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {PremiumDistributor} from "../src/PremiumDistributor.sol";
import {VaultAllocator} from "../src/VaultAllocator.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {RefusingTokenHarness} from "./helpers/RefusingTokenHarness.sol";

/// @notice The deployment both suites below run on: DeployStack with separated
///         roles, a treasury that is nobody else, a vault with a Syndicate and
///         no management fee, and one with a management fee of 1% a year.
abstract contract AutomaticFeesFixture is Test, ProtocolRoleConstants {
    /// @dev Anvil default key #0: a publicly known test key.
    uint256 internal constant ANVIL_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    uint256 internal constant FEE_BPS = 100;

    ProtocolRoles internal roles;
    ComplianceRegistry internal compliance;
    PortfolioRegistry internal portfolios;
    PremiumDistributor internal distributor;
    VaultAllocator internal allocator;
    VaultFactory internal factory;
    InsuranceVault internal vaultA;
    InsuranceVault internal vaultFee;
    RefusingTokenHarness internal token;

    address internal governance;
    address internal treasuryAtDeploy;
    address internal safe = makeAddr("safe");
    address internal syndicateA = makeAddr("syndicateA");
    address internal sentinel = makeAddr("sentinel");
    address internal committee = makeAddr("committee");
    address internal allocatorKey = makeAddr("allocatorKey");
    address internal oracleNode = makeAddr("oracleNode");
    address internal cedant = makeAddr("cedant");
    address internal kycOperator = makeAddr("kycOperator");
    address internal lp = makeAddr("lp");
    address internal lp2 = makeAddr("lp2");
    address internal other = makeAddr("other");

    /// @dev `asset` zero deploys the staging token; an address reuses that token,
    ///      which is how a settlement asset that can refuse is put under the stack.
    function _deployOn(address asset) internal {
        governance = vm.addr(ANVIL_PK);
        DeployStack deploy = new DeployStack();
        deploy.runWithRoles(
            ANVIL_PK,
            false,
            asset,
            DeployStack.RoleConfig({
                owner: governance,
                curator: syndicateA,
                sentinel: sentinel,
                committee: committee,
                allocatorBot: allocatorKey,
                oracleNode: oracleNode,
                cedant: cedant,
                kycOperator: kycOperator
            })
        );
        roles = deploy.protocolRoles();
        compliance = deploy.compliance();
        portfolios = deploy.portfolioRegistry();
        distributor = deploy.distributor();
        allocator = deploy.allocator();
        factory = deploy.factory();
        vaultA = deploy.vault();
        // Only `mint` is used beyond the ERC-20 surface, and both tokens have it.
        token = RefusingTokenHarness(address(deploy.usdc()));

        treasuryAtDeploy = roles.treasury();
        vm.prank(governance);
        roles.setTreasury(safe);

        vm.prank(syndicateA);
        vaultFee = InsuranceVault(factory.createVault("Fee vault", "nbFEE", "Fee vault", syndicateA, 2000, FEE_BPS));
        vm.prank(governance);
        vaultFee.setVaultAllocator(address(allocator));

        _screen(lp);
        _screen(lp2);
    }

    function _screen(address who) internal {
        vm.startPrank(kycOperator);
        compliance.setWhitelist(who, true);
        compliance.setKycExpiry(who, uint64(block.timestamp + 20 * 365 days));
        vm.stopPrank();
    }

    /// @dev An active portfolio whose cover lasts `cover` from now, bound to `vault`.
    function _portfolioOn(InsuranceVault vault, uint64 cover) internal returns (uint256 id) {
        vm.prank(cedant);
        id = portfolios.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "EU Property CAT",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Property CAT",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: 500_000e6,
                cededPremium: 20_000e6,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp) + cover
            })
        );
        vm.startPrank(syndicateA);
        portfolios.startReview(id);
        portfolios.approvePortfolio(id, 6_500);
        portfolios.activatePortfolio(id);
        vm.stopPrank();
        // Governance binds: it may for any vault, with or without a Syndicate.
        vm.prank(governance);
        distributor.setPortfolioVault(id, address(vault));
    }

    function _deposit(InsuranceVault vault, address who, uint256 amount) internal {
        token.mint(who, amount);
        vm.startPrank(who);
        token.approve(address(vault), amount);
        vault.deposit(amount, who);
        vm.stopPrank();
    }

    function _line(InsuranceVault vault, uint256 id, uint256 amount) internal {
        vm.startPrank(allocatorKey);
        allocator.executeAllocation(allocator.proposeAllocation(address(vault), id, amount));
        vm.stopPrank();
    }

    function _pay(uint256 id, uint256 gross) internal {
        token.mint(cedant, gross);
        vm.startPrank(cedant);
        token.approve(address(distributor), gross);
        distributor.receivePremium(id, gross);
        vm.stopPrank();
    }

    /// @dev A portfolio on `vault` with capital behind it and a line: ready for premium.
    function _readyForPremium(InsuranceVault vault) internal returns (uint256 id) {
        id = _portfolioOn(vault, 365 days);
        _deposit(vault, lp, 200_000e6);
        _line(vault, id, 50_000e6);
    }

    /// @dev How much of a vault one portfolio may take is the allocator's rule,
    ///      proved in its own tests. Governance lifts it here so that a single
    ///      line can take the whole capacity of the vault, which is the state
    ///      these tests need: every unit of cash backing a line.
    function _oneLineMayTakeTheWholeCapacity() internal {
        vm.prank(governance);
        allocator.setConcentrationLimits(10_000, 10_000);
    }

    function _yearlyFee(uint256 assets) internal pure returns (uint256) {
        return assets * FEE_BPS / 10_000;
    }
}

/// @title AutomaticFeesTest
/// @author Anton Carlo Santoro
/// @notice Fees leave by themselves, for whoever they belong to.
///
///         Every fee the protocol charges used to wait where it arose until
///         governance came to collect it: the two fees taken from a premium in
///         the distributor, the management fee in each vault. Money that waits
///         in a contract is money that can be lost there.
///
///         Rule: the protocol fee and the management fee go to the protocol
///         treasury, and the underwriting fee to the Syndicate of the vault, in
///         the transaction in which they arise (for the management fee, at the
///         next operation of the vault). A vault with no Syndicate charges no
///         underwriting fee. A fee that cannot be sent never stops the premium
///         or a provider's exit: it stays where it is and governance collects it.
contract AutomaticFeesTest is AutomaticFeesFixture {
    uint256 internal constant GROSS = 20_000e6;
    uint256 internal constant PROTOCOL_FEE = 300e6; // 1.5%
    uint256 internal constant UNDERWRITING_FEE = 2_000e6; // 10%

    function setUp() public {
        _deployOn(address(0));
    }

    // --- The treasury ---------------------------------------------------------------------

    function test_theDeploymentNamesItsOwnerAsTreasury() public view {
        assertEq(treasuryAtDeploy, governance, "a deployment never starts with fees going nowhere");
    }

    function test_setTreasury_onlyGovernance() public {
        vm.prank(syndicateA);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, syndicateA, OWNER_ROLE)
        );
        roles.setTreasury(syndicateA);

        vm.expectEmit(true, false, false, false, address(roles));
        emit ProtocolRoles.TreasurySet(other);
        vm.prank(governance);
        roles.setTreasury(other);
        assertEq(roles.treasury(), other);
    }

    // --- The fees of a premium ------------------------------------------------------------

    function test_theFeesOfAPremiumLeaveWithThePremium() public {
        uint256 id = _readyForPremium(vaultA);

        (uint256 lpQuota, uint256 protocolFee, uint256 underwritingFee) = distributor.previewSplit(GROSS);
        assertEq(protocolFee, PROTOCOL_FEE);
        assertEq(underwritingFee, UNDERWRITING_FEE);

        token.mint(cedant, GROSS);
        vm.prank(cedant);
        token.approve(address(distributor), GROSS);

        vm.expectEmit(true, true, false, true, address(distributor));
        emit PremiumDistributor.ProtocolFeePaid(id, safe, PROTOCOL_FEE);
        vm.expectEmit(true, true, false, true, address(distributor));
        emit PremiumDistributor.UnderwritingFeePaid(id, syndicateA, UNDERWRITING_FEE);
        vm.prank(cedant);
        distributor.receivePremium(id, GROSS);

        assertEq(token.balanceOf(safe), PROTOCOL_FEE, "the protocol fee is in the treasury");
        assertEq(token.balanceOf(syndicateA), UNDERWRITING_FEE, "the underwriting fee is with the Syndicate");
        assertEq(vaultA.portfolioPremium(id), lpQuota, "the providers' share is in the vault");
        assertEq(lpQuota + protocolFee + underwritingFee, GROSS);

        assertEq(token.balanceOf(address(distributor)), 0, "nothing waits in the distributor");
        assertEq(distributor.accruedProtocolFees(), 0);
        assertEq(distributor.accruedUnderwritingFees(), 0);
        assertEq(distributor.totalProtocolFeesPaid(), PROTOCOL_FEE);
        assertEq(distributor.totalUnderwritingFeesPaid(), UNDERWRITING_FEE);
    }

    function testFuzz_nothingOfAPremiumStaysInTheDistributor(uint256 gross) public {
        uint256 id = _readyForPremium(vaultA);
        gross = bound(gross, 1, 20_000_000e6);
        uint256 vaultBefore = token.balanceOf(address(vaultA));

        _pay(id, gross);

        assertEq(token.balanceOf(address(distributor)), 0);
        assertEq(
            token.balanceOf(safe) + token.balanceOf(syndicateA) + token.balanceOf(address(vaultA)) - vaultBefore,
            gross,
            "every unit of the premium went to one of the three"
        );
    }

    /// @notice The underwriting fee pays whoever underwrites. Where nobody does,
    ///         none is charged, and that part stays with the providers.
    function test_aVaultWithNoSyndicateChargesNoUnderwritingFee() public {
        vm.startPrank(governance);
        InsuranceVault open = InsuranceVault(factory.createUnassignedVault("Open", "nbOPEN", "Open", 2000, 0));
        open.setVaultAllocator(address(allocator));
        vm.stopPrank();
        uint256 id = _readyForPremium(open);

        (uint256 lpQuota, uint256 protocolFee, uint256 underwritingFee, address syndicate) =
            distributor.previewPortfolioSplit(id, GROSS);
        assertEq(syndicate, address(0));
        assertEq(underwritingFee, 0);
        assertEq(protocolFee, PROTOCOL_FEE);
        assertEq(lpQuota, GROSS - PROTOCOL_FEE);

        _pay(id, GROSS);

        assertEq(open.portfolioPremium(id), GROSS - PROTOCOL_FEE, "the providers keep what no Syndicate earned");
        assertEq(token.balanceOf(safe), PROTOCOL_FEE);
        assertEq(token.balanceOf(address(distributor)), 0);
        assertEq(distributor.accruedUnderwritingFees(), 0);
        assertEq(distributor.totalUnderwritingFeesPaid(), 0);
        assertEq(distributor.getPremiumAccounting(id).underwritingFees, 0);
    }

    /// @notice Being named in the vault is not enough: a Syndicate that no longer
    ///         holds the curator role underwrites nothing and is paid nothing.
    function test_aSyndicateThatLostTheCuratorRoleIsNotPaid() public {
        uint256 id = _readyForPremium(vaultA);
        vm.prank(governance);
        roles.revokeRole(UNDERWRITING_CURATOR_ROLE, syndicateA);

        (,, uint256 underwritingFee, address syndicate) = distributor.previewPortfolioSplit(id, GROSS);
        assertEq(syndicate, address(0));
        assertEq(underwritingFee, 0);

        _pay(id, GROSS);

        assertEq(token.balanceOf(syndicateA), 0);
        assertEq(vaultA.portfolioPremium(id), GROSS - PROTOCOL_FEE);
        assertEq(token.balanceOf(address(distributor)), 0);
    }

    function test_previewPortfolioSplit_saysWhatWillBePaidAndToWhom() public {
        uint256 id = _readyForPremium(vaultA);

        (uint256 lpQuota, uint256 protocolFee, uint256 underwritingFee, address syndicate) =
            distributor.previewPortfolioSplit(id, GROSS);
        assertEq(syndicate, syndicateA);

        _pay(id, GROSS);

        assertEq(vaultA.portfolioPremium(id), lpQuota);
        assertEq(token.balanceOf(safe), protocolFee);
        assertEq(token.balanceOf(syndicateA), underwritingFee);
    }

    function test_previewPortfolioSplit_revertsForAPortfolioWithNoVault() public {
        vm.expectRevert(abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__VaultNotSet.selector, 999));
        distributor.previewPortfolioSplit(999, GROSS);
    }

    /// @notice With no treasury named the protocol fee waits, and is collected by hand.
    function test_withNoTreasuryTheProtocolFeeWaitsForGovernance() public {
        uint256 id = _readyForPremium(vaultA);
        vm.prank(governance);
        roles.setTreasury(address(0));

        _pay(id, GROSS);

        assertEq(distributor.accruedProtocolFees(), PROTOCOL_FEE);
        assertEq(token.balanceOf(address(distributor)), PROTOCOL_FEE, "held, and only that");
        assertEq(distributor.totalProtocolFeesPaid(), 0);
        assertEq(token.balanceOf(syndicateA), UNDERWRITING_FEE, "the Syndicate is paid all the same");

        vm.prank(governance);
        distributor.claimProtocolFees(safe);
        assertEq(token.balanceOf(safe), PROTOCOL_FEE);
        assertEq(token.balanceOf(address(distributor)), 0);
    }

    // --- The management fee of a vault ----------------------------------------------------

    function test_theManagementFeeLeavesAtTheNextOperationOfTheVault() public {
        _deposit(vaultFee, lp, 1_000_000e6);
        vm.warp(block.timestamp + 365 days);

        uint256 fee = _yearlyFee(1_000_000e6);
        uint256 owned = vaultFee.totalAssets();
        assertEq(owned, 1_000_000e6 - fee, "the fee is already off what providers own");
        assertEq(token.balanceOf(safe), 0);

        token.mint(lp2, 1_000e6);
        vm.prank(lp2);
        token.approve(address(vaultFee), 1_000e6);
        vm.expectEmit(true, false, false, true, address(vaultFee));
        emit InsuranceVault.FeesCollected(safe, fee);
        vm.prank(lp2);
        vaultFee.deposit(1_000e6, lp2);

        assertEq(token.balanceOf(safe), fee, "the fee reached the treasury");
        assertEq(vaultFee.accumulatedFees(), 0, "and none of it is left in the vault");
        assertEq(vaultFee.totalAssets(), owned + 1_000e6, "what providers own did not move");
        assertEq(token.balanceOf(address(vaultFee)), owned + 1_000e6);
    }

    /// @notice A provider cannot leave with the fee: what the vault tells them they
    ///         can withdraw is what they get, and the fee goes where it belongs.
    function test_aProviderWhoLeavesAfterAYearLeavesTheFeeBehind() public {
        _deposit(vaultFee, lp, 1_000_000e6);
        vm.warp(block.timestamp + 365 days);

        uint256 fee = _yearlyFee(1_000_000e6);
        uint256 max = vaultFee.maxWithdraw(lp);
        assertApproxEqAbs(max, 1_000_000e6 - fee, 1, "the fee is not theirs to take");

        vm.prank(lp);
        vaultFee.withdraw(max, lp, lp);

        assertEq(token.balanceOf(lp), max, "the vault kept its word");
        assertEq(token.balanceOf(safe), fee);
        assertLe(token.balanceOf(address(vaultFee)), 1, "nothing but rounding dust remains");
    }

    /// @notice A fee is paid out of free cash. Cash that backs a line is not free,
    ///         so the fee waits until there is some.
    function test_theFeeIsNeverPaidOutOfCapitalThatBacksALine() public {
        _oneLineMayTakeTheWholeCapacity();
        uint256 id = _portfolioOn(vaultFee, 730 days);
        _deposit(vaultFee, lp, 500_000e6);
        _line(vaultFee, id, 400_000e6);
        // The provider takes the whole buffer: every unit left backs the line.
        vm.startPrank(lp);
        vaultFee.withdraw(vaultFee.maxWithdraw(lp), lp, lp);
        vm.stopPrank();
        assertEq(token.balanceOf(address(vaultFee)), 400_000e6);

        vm.warp(block.timestamp + 365 days);
        uint256 fee = _yearlyFee(400_000e6);

        // An operation with no free cash: the fee is booked and nothing is sent.
        _deposit(vaultFee, lp2, 1_000e6);
        assertEq(token.balanceOf(safe), 0, "committed capital did not pay the fee");
        assertEq(vaultFee.accumulatedFees(), fee);

        // The next one finds the cash just deposited, and no more than that.
        _deposit(vaultFee, lp2, 1e6);
        assertEq(token.balanceOf(safe), 1_000e6, "paid out of free cash, to the last unit of it");
        assertEq(vaultFee.accumulatedFees(), fee - 1_000e6);
        assertGe(token.balanceOf(address(vaultFee)), vaultFee.totalPortfolioAllocated());
    }

    /// @notice A line that is released frees cash, and the fee that was waiting takes
    ///         it in the same operation: it does not wait for another one.
    function test_theCashAReleasedLineFreesPaysTheFeeAtOnce() public {
        _oneLineMayTakeTheWholeCapacity();
        uint256 id = _portfolioOn(vaultFee, 730 days);
        _deposit(vaultFee, lp, 500_000e6);
        _line(vaultFee, id, 400_000e6);
        vm.startPrank(lp);
        vaultFee.withdraw(vaultFee.maxWithdraw(lp), lp, lp);
        vm.stopPrank();
        vm.warp(block.timestamp + 365 days);
        uint256 fee = _yearlyFee(400_000e6);

        vm.startPrank(allocatorKey);
        allocator.executeAllocation(allocator.proposeDeallocation(address(vaultFee), id, 10_000e6));
        vm.stopPrank();

        assertEq(token.balanceOf(safe), fee, "the fee left with the release");
        assertEq(vaultFee.accumulatedFees(), 0);
        assertGe(
            token.balanceOf(address(vaultFee)), vaultFee.totalPortfolioAllocated(), "the line left is still backed"
        );
    }

    /// @notice A claim comes before a fee that has not left the vault. Reserving a
    ///         claim books the fee and sends nothing, so the reserve can be taken
    ///         out of all the cash the vault holds beyond its liabilities.
    function test_aClaimComesBeforeAFeeThatHasNotLeft() public {
        _oneLineMayTakeTheWholeCapacity();
        uint256 id = _portfolioOn(vaultFee, 730 days);
        _deposit(vaultFee, lp, 500_000e6);
        _line(vaultFee, id, 400_000e6);
        vm.warp(block.timestamp + 365 days);
        uint256 fee = _yearlyFee(500_000e6);

        // The bound claim manager reserves everything the vault holds. Had the
        // fee left first, the vault would have been short by exactly the fee.
        address claimManager = vaultFee.claimManager();
        vm.prank(claimManager);
        vaultFee.reservePortfolioClaim(1, id, 500_000e6);

        assertEq(token.balanceOf(safe), 0, "the fee did not leave ahead of the claim");
        assertEq(vaultFee.totalPendingClaims(), 500_000e6, "the claim is reserved in full");
        assertEq(vaultFee.accumulatedFees(), fee, "the fee is booked and still owed");

        vm.prank(claimManager);
        vaultFee.payPortfolioClaim(1, id, cedant, 500_000e6);
        assertEq(token.balanceOf(cedant), 500_000e6, "the claim was paid in full");
        assertEq(token.balanceOf(safe), 0);
    }

    /// @notice Collecting by hand obeys the same limit as sending.
    function test_collectingByHandTakesFreeCashOnly() public {
        vm.prank(governance);
        roles.setTreasury(address(0));
        _oneLineMayTakeTheWholeCapacity();
        uint256 id = _portfolioOn(vaultFee, 730 days);
        _deposit(vaultFee, lp, 500_000e6);
        _line(vaultFee, id, 400_000e6);
        vm.startPrank(lp);
        vaultFee.withdraw(vaultFee.maxWithdraw(lp), lp, lp);
        vm.stopPrank();
        vm.warp(block.timestamp + 365 days);

        vm.prank(governance);
        vm.expectRevert(InsuranceVault.InsuranceVault__NoFeesToClaim.selector);
        vaultFee.claimFees(governance);

        _deposit(vaultFee, lp2, 1_000e6);
        vm.prank(governance);
        vaultFee.claimFees(other);
        assertEq(token.balanceOf(other), 1_000e6);
        assertEq(vaultFee.accumulatedFees(), _yearlyFee(400_000e6) - 1_000e6);
    }

    /// @notice What the vault says can be committed already leaves the fee out.
    function test_theFeeOwedIsNotCapitalThatCanBeCommitted() public {
        _oneLineMayTakeTheWholeCapacity();
        uint256 id = _portfolioOn(vaultFee, 730 days);
        _deposit(vaultFee, lp, 500_000e6);
        vm.warp(block.timestamp + 365 days);

        uint256 capacity = vaultFee.underwritingCapacity();
        assertEq(capacity, (500_000e6 - _yearlyFee(500_000e6)) * 8_000 / 10_000);

        // One unit more is refused by the vault itself, and the figure it
        // gives in the refusal is the one it gave before sending the fee.
        vm.prank(address(allocator));
        vm.expectRevert(
            abi.encodeWithSelector(
                InsuranceVault.InsuranceVault__AllocationExceedsCapacity.selector, capacity + 1, capacity
            )
        );
        vaultFee.allocateToPortfolio(id, capacity + 1);

        // The figure itself is accepted, through the allocator as always.
        _line(vaultFee, id, capacity);
        assertEq(vaultFee.totalPortfolioAllocated(), capacity);
        assertEq(token.balanceOf(safe), _yearlyFee(500_000e6), "the fee left with that operation");
    }

    /// @notice A paused vault moves no money, fees included.
    function test_aPausedVaultSendsNothing() public {
        uint256 id = _portfolioOn(vaultFee, 730 days);
        _deposit(vaultFee, lp, 500_000e6);
        _line(vaultFee, id, 100_000e6);
        vm.warp(block.timestamp + 365 days);

        vm.prank(sentinel);
        compliance.setVaultPaused(address(vaultFee), true);
        // Reducing risk stays possible while paused, and it is an operation of the vault.
        vm.startPrank(allocatorKey);
        allocator.executeAllocation(allocator.proposeDeallocation(address(vaultFee), id, 50_000e6));
        vm.stopPrank();
        assertEq(token.balanceOf(safe), 0, "nothing left a paused vault");
        assertEq(vaultFee.accumulatedFees(), _yearlyFee(500_000e6));

        vm.prank(sentinel);
        compliance.setVaultPaused(address(vaultFee), false);
        _deposit(vaultFee, lp2, 1e6);
        assertEq(token.balanceOf(safe), _yearlyFee(500_000e6), "and it left once the pause was lifted");
    }

    /// @notice With no treasury named the management fee waits, and is collected by hand.
    function test_withNoTreasuryTheManagementFeeWaitsForGovernance() public {
        vm.prank(governance);
        roles.setTreasury(address(0));
        _deposit(vaultFee, lp, 1_000_000e6);
        vm.warp(block.timestamp + 365 days);
        _deposit(vaultFee, lp2, 1e6);

        uint256 fee = _yearlyFee(1_000_000e6);
        assertEq(vaultFee.accumulatedFees(), fee);

        vm.prank(governance);
        vaultFee.claimFees(safe);
        assertEq(token.balanceOf(safe), fee);
        assertEq(vaultFee.accumulatedFees(), 0);
    }

    /// @notice A fee that is still in the vault is the protocol's money, and bears no
    ///         fee of its own. Charged on the whole cash, a fee that could not be
    ///         sent grew on itself, at the providers' expense.
    function test_aFeeStillInTheVaultBearsNoFee() public {
        vm.prank(governance);
        roles.setTreasury(address(0));
        _deposit(vaultFee, lp, 1_000_000e6);

        vm.warp(block.timestamp + 365 days);
        _deposit(vaultFee, lp2, 1e6);
        uint256 firstYear = _yearlyFee(1_000_000e6);
        assertEq(vaultFee.accumulatedFees(), firstYear, "one year on what providers own");

        vm.warp(block.timestamp + 365 days);
        _deposit(vaultFee, lp2, 1e6);
        // Providers own the cash less the fee already owed: the second year is charged on that.
        uint256 secondYear = _yearlyFee(1_000_000e6 + 1e6 - firstYear);
        assertEq(vaultFee.accumulatedFees(), firstYear + secondYear, "the fee owed bore no fee");
        assertLt(secondYear, _yearlyFee(1_000_000e6 + 1e6));
    }

    /// @notice Sending the fee changes where the cash is, never what providers own.
    function testFuzz_sendingTheFeeNeverChangesWhatProvidersOwn(uint256 first, uint256 elapsed, uint256 second) public {
        first = bound(first, 1e6, 100_000_000e6);
        elapsed = bound(elapsed, 1, 5 * 365 days);
        second = bound(second, 1e6, 1_000_000e6);

        _deposit(vaultFee, lp, first);
        vm.warp(block.timestamp + elapsed);
        uint256 owned = vaultFee.totalAssets();

        _deposit(vaultFee, lp2, second);

        assertEq(vaultFee.totalAssets(), owned + second, "providers own what they owned, plus the deposit");
        assertEq(vaultFee.accumulatedFees(), 0, "the whole fee left");
        assertEq(token.balanceOf(safe) + token.balanceOf(address(vaultFee)), first + second, "no unit was lost");
        assertEq(token.balanceOf(address(vaultFee)), vaultFee.totalAssets(), "the vault holds what providers own");
    }
}

/// @title AutomaticFeesRefusalTest
/// @author Anton Carlo Santoro
/// @notice A recipient that cannot receive never stops the money that is not its own.
///
///         The settlement asset can refuse an address. If a fee were sent with a
///         transfer that must succeed, a refused treasury would block every
///         premium, and every provider's exit from a vault that owes a fee.
///
///         Rule: a fee that cannot be sent stays where it arose, and the
///         premium, or the withdrawal, goes through.
contract AutomaticFeesRefusalTest is AutomaticFeesFixture {
    uint256 internal constant GROSS = 20_000e6;
    uint256 internal constant PROTOCOL_FEE = 300e6;
    uint256 internal constant UNDERWRITING_FEE = 2_000e6;

    function setUp() public {
        _deployOn(address(new RefusingTokenHarness()));
    }

    function test_aTreasuryThatCannotReceiveDoesNotStopThePremium() public {
        uint256 id = _readyForPremium(vaultA);
        token.refuse(safe, true);

        _pay(id, GROSS);

        assertEq(vaultA.portfolioPremium(id), GROSS - PROTOCOL_FEE - UNDERWRITING_FEE, "the premium arrived");
        assertEq(token.balanceOf(syndicateA), UNDERWRITING_FEE, "the Syndicate was paid");
        assertEq(distributor.accruedProtocolFees(), PROTOCOL_FEE, "the protocol fee is held");
        assertEq(token.balanceOf(address(distributor)), PROTOCOL_FEE);
        assertEq(distributor.totalProtocolFeesPaid(), 0);

        vm.prank(governance);
        distributor.claimProtocolFees(other);
        assertEq(token.balanceOf(other), PROTOCOL_FEE);
    }

    function test_aSyndicateThatCannotReceiveDoesNotStopThePremium() public {
        uint256 id = _readyForPremium(vaultA);
        token.refuse(syndicateA, true);

        _pay(id, GROSS);

        assertEq(vaultA.portfolioPremium(id), GROSS - PROTOCOL_FEE - UNDERWRITING_FEE, "the premium arrived");
        assertEq(token.balanceOf(safe), PROTOCOL_FEE, "the treasury was paid");
        assertEq(distributor.accruedUnderwritingFees(), UNDERWRITING_FEE, "the underwriting fee is held");
        assertEq(token.balanceOf(address(distributor)), UNDERWRITING_FEE);
        assertEq(distributor.totalUnderwritingFeesPaid(), 0);

        vm.prank(governance);
        distributor.claimUnderwritingFees(other);
        assertEq(token.balanceOf(other), UNDERWRITING_FEE);
    }

    /// @notice A token that answers false instead of reverting has refused as well.
    function test_aTokenThatAnswersFalseHasRefused() public {
        uint256 id = _readyForPremium(vaultA);
        token.refuse(safe, true);
        token.refuse(syndicateA, true);
        token.setSilent(true);

        _pay(id, GROSS);

        assertEq(distributor.accruedProtocolFees(), PROTOCOL_FEE);
        assertEq(distributor.accruedUnderwritingFees(), UNDERWRITING_FEE);
        assertEq(token.balanceOf(address(distributor)), PROTOCOL_FEE + UNDERWRITING_FEE, "nothing was counted as sent");
        assertEq(distributor.totalProtocolFeesPaid() + distributor.totalUnderwritingFeesPaid(), 0);
    }

    function test_aTreasuryThatCannotReceiveDoesNotStopAProviderFromLeaving() public {
        _deposit(vaultFee, lp, 1_000_000e6);
        vm.warp(block.timestamp + 365 days);
        token.refuse(safe, true);

        uint256 fee = _yearlyFee(1_000_000e6);
        uint256 max = vaultFee.maxWithdraw(lp);

        vm.expectEmit(true, false, false, true, address(vaultFee));
        emit InsuranceVault.FeeForwardFailed(safe, fee);
        vm.prank(lp);
        vaultFee.withdraw(max, lp, lp);

        assertEq(token.balanceOf(lp), max, "the provider left with what was theirs");
        assertEq(vaultFee.accumulatedFees(), fee, "the fee is still owed");
        assertGe(token.balanceOf(address(vaultFee)), fee, "and still there to be paid");

        vm.prank(governance);
        vaultFee.claimFees(other);
        assertEq(token.balanceOf(other), fee);
    }

    function test_aTokenThatAnswersFalseLeavesTheManagementFeeOwed() public {
        _deposit(vaultFee, lp, 1_000_000e6);
        vm.warp(block.timestamp + 365 days);
        token.refuse(safe, true);
        token.setSilent(true);

        _deposit(vaultFee, lp2, 1e6);

        assertEq(vaultFee.accumulatedFees(), _yearlyFee(1_000_000e6), "nothing was counted as sent");
        assertEq(token.balanceOf(safe), 0);
    }
}

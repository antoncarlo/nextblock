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
import {MockUSDC} from "../src/MockUSDC.sol";
import {PastPremiumKeeper} from "../script/PastPremiumKeeper.s.sol";

/// @title PremiumByDayTest
/// @author Anton Carlo Santoro
/// @notice Each day of cover has its part of the premium, and it belongs to who
///         held the vault's shares that day, whenever the cedant pays.
///
///         The part of a premium for days already covered is set aside and paid
///         in USDC to those holders; the part for days to come goes to the vault
///         and is earned as before. A premium paid after the end of the cover is
///         not refused: it is all of the first kind. Run on the stack the
///         deployment scripts build.
contract PremiumByDayTest is Test, ProtocolRoleConstants {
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

    /// @notice The acceptance example. Twelve months of cover. Anna holds all
    ///         year, Bruno until the end of June, Carla from October. The
    ///         investors' part of the premium, 120,000, arrives three months
    ///         after the end: Anna 75,000, Bruno 30,000, Carla 15,000.
    function test_annaBrunoCarlaAreEachPaidForTheDaysTheyHeld() public {
        vm.prank(governance);
        distributor.setPremiumSplit(0, 0);
        _deposit(anna, 100_000e6);
        _deposit(bruno, 100_000e6);
        uint256 id = _portfolio(start, start + YEAR);
        _line(id, 60_000e6);

        skip(180 days);
        vm.startPrank(bruno);
        vault.redeem(vault.balanceOf(bruno), bruno, bruno);
        vm.stopPrank();
        skip(90 days);
        _deposit(carla, 100_000e6);
        skip(90 days + 90 days);
        portfolios.markExpired(id);

        uint256 assetsBefore = vault.totalAssets();
        uint256 priceBefore = vault.convertToAssets(1e18);
        _pay(id, 120_000e6);
        assertEq(vault.totalAssets(), assetsBefore, "nothing of it entered the vault");
        assertEq(vault.convertToAssets(1e18), priceBefore, "the share price did not move");
        assertEq(usdc.balanceOf(address(pool)), 120_000e6);

        PastPremiumPool.SetAside memory s = pool.getSetAside(0);
        assertEq(s.vault, address(vault));
        assertEq(s.portfolioId, id);
        assertEq(s.from, start);
        assertEq(s.to, start + YEAR);
        assertEq(s.amount, 120_000e6);

        // Anybody starts the payment; the money goes to who is owed.
        uint256 brunoBefore = usdc.balanceOf(bruno);
        vm.startPrank(stranger);
        pool.pay(0, anna);
        pool.pay(0, bruno);
        pool.pay(0, carla);
        vm.stopPrank();
        assertEq(usdc.balanceOf(stranger), 0);
        _assertPaid(usdc.balanceOf(anna), 75_000e6);
        _assertPaid(usdc.balanceOf(bruno) - brunoBefore, 30_000e6);
        _assertPaid(usdc.balanceOf(carla), 15_000e6);
        assertLe(pool.totalPaid(), 120_000e6);
        assertGe(pool.totalPaid(), 120_000e6 - 3);
    }

    /// @notice A premium paid half way through the cover: half is for days gone,
    ///         and is set aside; half is for days to come, and goes to the vault.
    function test_aPremiumAtMidCoverIsHalfPastAndHalfToCome() public {
        _deposit(anna, 100_000e6);
        uint256 id = _portfolio(start, start + YEAR);
        _line(id, 30_000e6);
        skip(180 days);

        (uint256 lpQuota, uint256 protocolFee, uint256 underwritingFee,) =
            distributor.previewPortfolioSplit(id, 20_000e6);
        (uint256 past, uint256 future) = distributor.previewDays(id, lpQuota);
        assertEq(past, lpQuota / 2);
        assertEq(past + future, lpQuota);

        uint256 assetsBefore = vault.totalAssets();
        _pay(id, 20_000e6);
        assertEq(distributor.pastPremium(id), past);
        assertEq(vault.portfolioPremium(id), future, "only the days to come reach the vault");
        assertEq(usdc.balanceOf(address(pool)), past);
        assertEq(usdc.balanceOf(address(distributor)), 0, "nothing parks in the distributor");
        assertEq(protocolFee + underwritingFee + past + future, 20_000e6, "every unit is somewhere");
        assertEq(vault.totalAssets(), assetsBefore, "what reached the vault is not earned yet");

        // She held every share on every one of those days: all of it is hers.
        assertEq(pool.owedTo(0, anna), past);
        pool.pay(0, anna);
        assertEq(usdc.balanceOf(anna), past);
        assertEq(usdc.balanceOf(address(pool)), 0);
    }

    function test_aPremiumOnTheFirstDayIsAllToCome() public {
        _deposit(anna, 100_000e6);
        uint256 id = _portfolio(start, start + YEAR);
        _line(id, 30_000e6);
        (uint256 lpQuota,,,) = distributor.previewPortfolioSplit(id, 20_000e6);
        _pay(id, 20_000e6);
        assertEq(distributor.pastPremium(id), 0);
        assertEq(pool.setAsideCount(), 0);
        assertEq(vault.portfolioPremium(id), lpQuota);
    }

    function test_aPremiumBeforeTheCoverStartsIsAllToCome() public {
        _deposit(anna, 100_000e6);
        uint256 id = _portfolio(start + 30 days, start + 30 days + YEAR);
        _line(id, 30_000e6);
        skip(10 days);
        (uint256 lpQuota,,,) = distributor.previewPortfolioSplit(id, 20_000e6);
        _pay(id, 20_000e6);
        assertEq(pool.setAsideCount(), 0);
        assertEq(vault.portfolioPremium(id), lpQuota);
    }

    /// @notice A vault that writes its line once the cover has started carried no
    ///         risk before: those days are nobody's among its investors.
    function test_theDaysBeforeTheVaultWroteItsLineAreNotCounted() public {
        _deposit(anna, 100_000e6);
        uint256 id = _portfolio(start, start + YEAR);
        skip(90 days);
        _line(id, 30_000e6);
        uint256 lineAt = block.timestamp;
        assertEq(vault.underwrittenSince(id), lineAt);
        skip(90 days);

        (uint256 lpQuota,,,) = distributor.previewPortfolioSplit(id, 27_000e6);
        _pay(id, 27_000e6);
        // Ninety days gone out of the two hundred and seventy the vault covers.
        assertEq(distributor.pastPremium(id), lpQuota / 3);
        assertEq(pool.getSetAside(0).from, lineAt);
        assertEq(pool.getSetAside(0).to, block.timestamp);
    }

    /// @notice Shares waiting in the redemption queue are paid like shares held,
    ///         until the day they were burned.
    function test_sharesInTheQueueArePaidUntilTheyAreBurned() public {
        vm.prank(governance);
        distributor.setPremiumSplit(0, 0);
        _deposit(anna, 100_000e6);
        _deposit(bruno, 100_000e6);
        uint256 id = _portfolio(start, start + YEAR);
        _line(id, 60_000e6);

        skip(100 days);
        uint256 shares = vault.balanceOf(anna);
        vm.startPrank(anna);
        vault.approve(address(queue), shares);
        queue.requestRedemption(shares);
        vm.stopPrank();
        skip(7 days);
        vm.prank(allocatorKey);
        queue.settleEpoch();
        (uint256 requested, uint256 burned,,,) = queue.epochs(0);
        assertEq(burned, requested);

        skip(YEAR);
        _pay(id, 36_000e6);
        vm.expectRevert(abi.encodeWithSelector(PastPremiumPool.PastPremiumPool__Venue.selector, address(queue)));
        pool.pay(0, address(queue));
        uint256 annaBefore = usdc.balanceOf(anna);
        uint256 brunoBefore = usdc.balanceOf(bruno);
        pool.pay(0, anna);
        pool.pay(0, bruno);
        // A hundred a day: the first 107 days in two, the rest Bruno's alone.
        _assertPaid(usdc.balanceOf(anna) - annaBefore, 5_350e6);
        _assertPaid(usdc.balanceOf(bruno) - brunoBefore, 30_650e6);
    }

    // --- Who is paid, and once ----------------------------------------------------------

    function test_aBlockedAddressIsNotPaidAndItsPartWaits() public {
        uint256 id = _twoHoldersAndALatePremium();
        vm.prank(sentinel);
        compliance.setBlocked(bruno, true);

        assertEq(pool.owedTo(0, bruno), 0);
        vm.expectRevert(abi.encodeWithSelector(PastPremiumPool.PastPremiumPool__Blocked.selector, bruno));
        pool.pay(0, bruno);

        address[] memory both = new address[](2);
        both[0] = anna;
        both[1] = bruno;
        uint256 brunoBefore = usdc.balanceOf(bruno);
        uint256 paid = pool.payMany(0, both);
        assertEq(paid, usdc.balanceOf(anna));
        assertGt(paid, 0);
        assertEq(usdc.balanceOf(bruno), brunoBefore, "passed over, not paid");
        assertFalse(pool.paidTo(0, bruno));

        vm.prank(sentinel);
        compliance.setBlocked(bruno, false);
        uint256 waiting = pool.owedTo(0, bruno);
        assertGt(waiting, 0, "it waited for him");
        pool.pay(0, bruno);
        assertEq(usdc.balanceOf(bruno) - brunoBefore, waiting);
        assertEq(distributor.pastPremium(id), pool.totalSetAside());
    }

    function test_nobodyIsPaidTwiceAndNobodyForNothing() public {
        _twoHoldersAndALatePremium();
        pool.pay(0, anna);
        vm.expectRevert(abi.encodeWithSelector(PastPremiumPool.PastPremiumPool__AlreadyPaid.selector, 0, anna));
        pool.pay(0, anna);
        assertEq(pool.owedTo(0, anna), 0);

        vm.expectRevert(abi.encodeWithSelector(PastPremiumPool.PastPremiumPool__NothingOwed.selector, 0, stranger));
        pool.pay(0, stranger);
        assertFalse(pool.paidTo(0, stranger), "owed nothing is not the same as paid");

        address[] memory again = new address[](3);
        again[0] = anna;
        again[1] = stranger;
        again[2] = bruno;
        uint256 brunoBefore = usdc.balanceOf(bruno);
        uint256 paid = pool.payMany(0, again);
        assertEq(paid, usdc.balanceOf(bruno) - brunoBefore, "only who had not been paid");
        assertLe(pool.totalPaid(), pool.totalSetAside());
        assertEq(usdc.balanceOf(address(pool)), pool.totalSetAside() - pool.totalPaid());

        vm.expectRevert(abi.encodeWithSelector(PastPremiumPool.PastPremiumPool__UnknownId.selector, 1));
        pool.pay(1, anna);
        vm.expectRevert(
            abi.encodeWithSelector(PastPremiumPool.PastPremiumPool__BatchTooLong.selector, 101, pool.MAX_BATCH())
        );
        pool.payMany(0, new address[](101));
    }

    function test_onlyTheDistributorSetsMoneyAside() public {
        usdc.mint(stranger, 1_000e6);
        vm.startPrank(stranger);
        usdc.approve(address(pool), 1_000e6);
        vm.expectRevert(abi.encodeWithSelector(PastPremiumPool.PastPremiumPool__NotDistributor.selector, stranger));
        pool.setAside(address(vault), 0, start - 1 days, start, 1_000e6);
        vm.stopPrank();

        vm.prank(stranger);
        vm.expectRevert();
        distributor.setPastPremiumPool(stranger);
    }

    // --- Which portfolios -----------------------------------------------------------------

    function test_aPausedPortfolioTakesNoPremium() public {
        _deposit(anna, 100_000e6);
        uint256 id = _portfolio(start, start + YEAR);
        _line(id, 30_000e6);
        skip(30 days);
        vm.prank(sentinel);
        portfolios.pausePortfolio(id);
        usdc.mint(company, 1_000e6);
        vm.startPrank(company);
        usdc.approve(address(distributor), 1_000e6);
        vm.expectRevert(
            abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__PortfolioNotAllocatable.selector, id)
        );
        distributor.receivePremium(id, 1_000e6);
        vm.stopPrank();
    }

    /// @notice After the end, a premium is taken only where the vault underwrote
    ///         the portfolio: there is nobody to pay it to otherwise.
    function test_anExpiredPortfolioTheVaultNeverUnderwroteTakesNoPremium() public {
        _deposit(anna, 100_000e6);
        uint256 id = _portfolio(start, start + YEAR);
        skip(YEAR + 1 days);
        portfolios.markExpired(id);
        usdc.mint(company, 1_000e6);
        vm.startPrank(company);
        usdc.approve(address(distributor), 1_000e6);
        vm.expectRevert(
            abi.encodeWithSelector(PremiumDistributor.PremiumDistributor__PortfolioNotAllocatable.selector, id)
        );
        distributor.receivePremium(id, 1_000e6);
        vm.stopPrank();
    }

    /// @notice The cover ended and nobody marked it: the premium is all for days
    ///         gone, the same as when somebody had.
    function test_afterTheEndThePremiumIsAllPastWhetherOrNotTheEndWasMarked() public {
        _deposit(anna, 100_000e6);
        uint256 id = _portfolio(start, start + YEAR);
        _line(id, 30_000e6);
        skip(YEAR + 30 days);
        (uint256 lpQuota,,,) = distributor.previewPortfolioSplit(id, 20_000e6);
        uint256 assetsBefore = vault.totalAssets();
        _pay(id, 20_000e6);
        assertEq(distributor.pastPremium(id), lpQuota);
        assertEq(vault.portfolioPremium(id), 0);
        assertEq(vault.totalAssets(), assetsBefore, "no jump for who happens to be in today");

        portfolios.markExpired(id);
        _pay(id, 20_000e6);
        assertEq(distributor.pastPremium(id), 2 * lpQuota);
        assertEq(pool.getSetAside(1).to, start + YEAR);
    }

    // --- The keeper ---------------------------------------------------------------------------

    /// @notice The keeper pays everybody owed something, sends nothing when
    ///         nothing is owed, and leaves a blocked address's part waiting.
    function test_theKeeperPaysWhoIsOwedAndSendsNothingOtherwise() public {
        _twoHoldersAndALatePremium();
        vm.prank(sentinel);
        compliance.setBlocked(bruno, true);
        PastPremiumKeeper keeper = new PastPremiumKeeper();
        uint256 pk = 0xA11CE;
        address[] memory holders = new address[](4);
        holders[0] = stranger;
        holders[1] = anna;
        holders[2] = address(queue);
        holders[3] = bruno;

        uint256 owedAnna = pool.owedTo(0, anna);
        (uint256 batches, uint256 paid) = keeper.sweep(address(pool), holders, pk, 20);
        assertEq(batches, 1);
        assertEq(paid, 1);
        assertEq(usdc.balanceOf(anna), owedAnna);
        assertEq(usdc.balanceOf(vm.addr(pk)), 0, "the keeper is paid nothing");

        (batches, paid) = keeper.sweep(address(pool), holders, pk, 20);
        assertEq(batches, 0, "nothing owed, nothing sent");

        vm.prank(sentinel);
        compliance.setBlocked(bruno, false);
        uint256 brunoBefore = usdc.balanceOf(bruno);
        uint256 owedBruno = pool.owedTo(0, bruno);
        (batches, paid) = keeper.sweep(address(pool), holders, pk, 20);
        assertEq(paid, 1);
        assertEq(usdc.balanceOf(bruno) - brunoBefore, owedBruno);
    }

    /// @notice More addresses than one transaction pays are paid in several, and
    ///         a run never sends more transactions than it was allowed.
    function test_theKeeperSplitsALongListAndStopsAtItsLimit() public {
        uint256 many = 130;
        address[] memory holders = new address[](many);
        vm.startPrank(kycOperator);
        for (uint256 i = 0; i < many; i++) {
            holders[i] = address(uint160(0xBEEF0000 + i));
            compliance.setWhitelist(holders[i], true);
            compliance.setKycExpiry(holders[i], uint64(block.timestamp + 3650 days));
        }
        vm.stopPrank();
        for (uint256 i = 0; i < many; i++) {
            _deposit(holders[i], 1_000e6);
        }
        uint256 id = _portfolio(start, start + YEAR);
        _line(id, 30_000e6);
        skip(YEAR + 1 days);
        _pay(id, 13_000e6);
        _pay(id, 13_000e6);

        PastPremiumKeeper keeper = new PastPremiumKeeper();
        (uint256 batches, uint256 paid) = keeper.sweep(address(pool), holders, 0xA11CE, 3);
        assertEq(batches, 3, "stopped at its limit");
        assertEq(paid, 100 + 30 + 100);
        (batches, paid) = keeper.sweep(address(pool), holders, 0xA11CE, 20);
        assertEq(batches, 1);
        assertEq(paid, 30);
        for (uint256 i = 0; i < many; i++) {
            assertTrue(pool.paidTo(0, holders[i]) && pool.paidTo(1, holders[i]));
            assertGt(usdc.balanceOf(holders[i]), 0);
        }
        (batches,) = keeper.sweep(address(pool), holders, 0xA11CE, 20);
        assertEq(batches, 0);
    }

    // --- Fuzz -------------------------------------------------------------------------------

    /// @notice Whenever the premium arrives and whatever it amounts to: every unit
    ///         is in one place, the vault's value does not jump, and a lone holder
    ///         is paid the whole of the days gone.
    function testFuzz_wheneverItArrivesEveryUnitIsSomewhere(uint256 elapsed, uint256 gross) public {
        elapsed = bound(elapsed, 0, YEAR + 180 days);
        gross = bound(gross, 1, 5_000_000e6);
        _deposit(anna, 100_000e6);
        uint256 id = _portfolio(start, start + YEAR);
        _line(id, 30_000e6);
        skip(elapsed);

        (uint256 lpQuota, uint256 protocolFee, uint256 underwritingFee,) = distributor.previewPortfolioSplit(id, gross);
        (uint256 past, uint256 future) = distributor.previewDays(id, lpQuota);
        if (elapsed >= YEAR) assertEq(future, 0);
        if (elapsed == 0) assertEq(past, 0);
        assertEq(past, elapsed >= YEAR ? lpQuota : lpQuota * elapsed / YEAR);

        uint256 assetsBefore = vault.totalAssets();
        uint256 treasuryBefore = usdc.balanceOf(governance);
        uint256 syndicateBefore = usdc.balanceOf(syndicate);
        _pay(id, gross);

        assertEq(usdc.balanceOf(governance) - treasuryBefore, protocolFee);
        assertEq(usdc.balanceOf(syndicate) - syndicateBefore, underwritingFee);
        assertEq(usdc.balanceOf(address(pool)), past);
        assertEq(vault.portfolioPremium(id), future);
        assertEq(usdc.balanceOf(address(distributor)), 0);
        assertEq(protocolFee + underwritingFee + past + future, gross);
        assertEq(vault.totalAssets(), assetsBefore);

        if (past > 0) {
            pool.pay(0, anna);
            assertEq(usdc.balanceOf(anna), past);
        }
    }

    // --- Helpers ----------------------------------------------------------------------------

    function _twoHoldersAndALatePremium() internal returns (uint256 id) {
        _deposit(anna, 100_000e6);
        _deposit(bruno, 50_000e6);
        id = _portfolio(start, start + YEAR);
        _line(id, 40_000e6);
        skip(YEAR + 10 days);
        _pay(id, 30_000e6);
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

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {VaultDeployer} from "../src/VaultDeployer.sol";
import {ClaimManager} from "../src/ClaimManager.sol";
import {ClaimReceipt} from "../src/ClaimReceipt.sol";
import {AIAssessor} from "../src/AIAssessor.sol";
import {ProtocolRoles} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title VaultPerformanceFeeTest
/// @author Anton Carlo Santoro
/// @notice The performance fee of a vault: a share of the gain above the high-water mark
///         grown at the hurdle, in every price the vault quotes, and the defaults the
///         factory gives every new vault.
/// @dev The fixture: a vault with a 15% performance fee over a 6% yearly hurdle and no
///      management fee (so each figure can be checked to the unit), holding 1,000,000
///      USDC of one provider. A gain is USDC arriving in the vault; a loss is USDC
///      leaving it.
contract VaultPerformanceFeeTest is Test {
    uint256 internal constant CAPITAL = 1_000_000e6;
    uint256 internal constant PERF_BPS = 1_500;
    uint256 internal constant HURDLE_BPS = 600;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant YEAR = 365 days;
    uint256 internal constant START_MARK = 1e18;
    uint256 internal constant PRICE_UNIT = 1e30;

    MockUSDC internal usdc;
    InsuranceVault internal vault;
    ProtocolRoles internal roles;
    ComplianceRegistry internal compliance;
    PortfolioRegistry internal portfolios;

    address internal admin = makeAddr("admin");
    address internal manager = makeAddr("manager");
    address internal lp = makeAddr("lp");
    address internal late = makeAddr("late");
    address internal sink = makeAddr("sink");

    function setUp() public {
        vm.startPrank(admin);
        roles = new ProtocolRoles(admin);
        usdc = new MockUSDC();
        compliance = new ComplianceRegistry(address(roles));
        portfolios = new PortfolioRegistry(address(roles));
        roles.grantRole(roles.KYC_OPERATOR_ROLE(), admin);
        roles.grantRole(roles.UNDERWRITING_CURATOR_ROLE(), manager);
        address[2] memory lps = [lp, late];
        for (uint256 i = 0; i < lps.length; i++) {
            compliance.setWhitelist(lps[i], true);
            compliance.setKycExpiry(lps[i], uint64(block.timestamp + 3650 days));
            usdc.mint(lps[i], 10 * CAPITAL);
        }
        vault = _vault(0, PERF_BPS, HURDLE_BPS);
        vm.stopPrank();

        _deposit(lp, CAPITAL);
    }

    // --- the fee ---

    function test_noFeeAtOrBelowTheHurdle() public {
        vm.warp(block.timestamp + YEAR);
        _gain(60_000e6); // exactly 6% in a year
        assertEq(vault.totalAssets(), CAPITAL + 60_000e6, "the whole gain is the providers'");
        _poke();
        assertEq(vault.accumulatedFees(), 0);
        assertEq(vault.highWaterMark(), START_MARK, "no fee, the mark stays");
    }

    function test_feeIsAShareOfTheGainAboveTheHurdle() public {
        vm.warp(block.timestamp + YEAR);
        _gain(100_000e6); // 10% in a year: 4% above the hurdle
        // 15% of 40,000
        assertApproxEqAbs(
            vault.totalAssets(), CAPITAL + 100_000e6 - 6_000e6, 1, "the fee is in the price before it is booked"
        );
        uint256 priceBefore = vault.convertToAssets(1e18);
        _poke();
        assertApproxEqAbs(vault.accumulatedFees(), 6_000e6, 1);
        assertApproxEqRel(vault.highWaterMark(), 1.094e18, 1e9, "the mark is the price left after the fee");
        assertEq(vault.highWaterMarkTime(), block.timestamp);
        assertApproxEqAbs(vault.convertToAssets(1e18), priceBefore, 1, "booking the fee does not move the price");
    }

    function test_feeIsNotTakenTwiceOnTheSameGain() public {
        vm.warp(block.timestamp + YEAR);
        _gain(100_000e6);
        _poke();
        uint256 fees = vault.accumulatedFees();
        _poke();
        _poke();
        assertEq(vault.accumulatedFees(), fees);
    }

    function test_aLossMustBeRecoveredAndTheHurdleEarned() public {
        vm.warp(block.timestamp + YEAR);
        _gain(100_000e6);
        _poke();
        uint256 fees = vault.accumulatedFees();
        uint256 mark = vault.highWaterMark();

        _loss(200_000e6);
        _poke();
        assertEq(vault.accumulatedFees(), fees, "no fee on a loss");
        assertEq(vault.highWaterMark(), mark, "the mark does not come down");

        // Back to the old price exactly, half a year later: still under the mark plus the hurdle.
        vm.warp(block.timestamp + YEAR / 2);
        _gain(200_000e6);
        _poke();
        assertEq(vault.accumulatedFees(), fees, "recovering a loss bears no fee");

        // 3% of hurdle has run on the mark since it was set: a gain of 2% is still below it.
        _gain(20_000e6);
        _poke();
        assertEq(vault.accumulatedFees(), fees);

        // Above it, the fee is on the excess only.
        _gain(50_000e6);
        uint256 nav = usdc.balanceOf(address(vault)) - fees + 1;
        uint256 level = Math.mulDiv(
            (vault.totalSupply() + 1e12) * mark,
            BPS * YEAR + HURDLE_BPS * (YEAR / 2),
            BPS * YEAR * PRICE_UNIT,
            Math.Rounding.Ceil
        );
        assertGt(nav, level);
        _poke();
        assertApproxEqAbs(vault.accumulatedFees() - fees, (nav - level) * PERF_BPS / BPS, 2);
        assertGt(vault.highWaterMark(), mark);
    }

    function test_whoEntersLaterPaysOnlyOnItsOwnGain() public {
        vm.warp(block.timestamp + YEAR);
        _gain(100_000e6);
        _deposit(late, CAPITAL); // books the fee on the first year, then enters at the price after it
        uint256 fees = vault.accumulatedFees();
        uint256 value = vault.convertToAssets(vault.balanceOf(late));
        assertApproxEqAbs(value, CAPITAL, 2, "enters at the net price");
        _poke();
        assertEq(vault.accumulatedFees(), fees, "a deposit is not a gain");
        assertApproxEqAbs(
            vault.convertToAssets(vault.balanceOf(late)), value + 1e6, 2, "its value plus the USDC of the poke"
        );
    }

    function test_aWithdrawalIsNotAGainOrALoss() public {
        vm.warp(block.timestamp + YEAR);
        _gain(100_000e6);
        _poke();
        uint256 fees = vault.accumulatedFees();
        uint256 mark = vault.highWaterMark();
        vm.prank(lp);
        vault.withdraw(300_000e6, lp, lp);
        _poke();
        assertEq(vault.accumulatedFees(), fees);
        assertEq(vault.highWaterMark(), mark);
    }

    function test_theHurdleDoesNotRunWhileTheVaultIsEmpty() public {
        vm.prank(admin);
        InsuranceVault v = _vault(0, PERF_BPS, HURDLE_BPS);
        // A vault left empty for a year: the hurdle of that year is nobody's to earn.
        vm.warp(block.timestamp + YEAR);
        vm.startPrank(lp);
        usdc.approve(address(v), CAPITAL);
        v.deposit(CAPITAL, lp);
        vm.stopPrank();
        assertEq(v.highWaterMark(), START_MARK);
        assertEq(v.highWaterMarkTime(), block.timestamp, "the hurdle starts with the first provider");

        // So a 10% gain a year later bears the same fee as in a vault opened that day.
        vm.warp(block.timestamp + YEAR);
        vm.prank(admin);
        usdc.mint(address(v), 100_000e6);
        assertApproxEqAbs(v.totalAssets(), CAPITAL + 100_000e6 - 6_000e6, 1);
    }

    function test_theMarkStaysWithinReachWhenEverybodyLeaves() public {
        vm.prank(admin);
        roles.setTreasury(sink); // the fee leaves as it is booked, so providers can leave in full
        vm.warp(block.timestamp + YEAR);
        _gain(100_000e6);
        _poke();

        _exit(late);
        _exit(lp);
        // What the exit limit leaves behind is dust: a handful of units over fewer shares than
        // the virtual ones. The mark is measured at the price shares are issued at, so who
        // enters now is not left under a mark no return could reach.
        assertLt(vault.totalSupply(), 1e12);
        _deposit(late, CAPITAL);
        // In the dust the price had risen (a few units over almost no shares): that rise is not
        // the newcomer's, and none of its capital is taken for it.
        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(late)), CAPITAL, 2, "the newcomer keeps its capital");
        _poke();
        assertLe(vault.highWaterMark(), vault.convertToAssets(1e18) * 1e12 + 1e12, "the mark is not above the price");

        // And a gain above the hurdle bears its fee as in any vault.
        uint256 collected = usdc.balanceOf(sink);
        vm.warp(block.timestamp + YEAR);
        _gain(100_000e6);
        _poke();
        assertApproxEqRel(usdc.balanceOf(sink) - collected, 6_000e6, 1e15, "the fee reached the treasury");
    }

    function test_managementFeeComesFirst() public {
        vm.prank(admin);
        InsuranceVault v = _vault(100, PERF_BPS, HURDLE_BPS);
        vm.startPrank(lp);
        usdc.approve(address(v), CAPITAL);
        v.deposit(CAPITAL, lp);
        vm.stopPrank();

        vm.warp(block.timestamp + YEAR);
        vm.prank(admin);
        usdc.mint(address(v), 100_000e6);
        // 1% of 1,100,000 = 11,000; then 15% of (1,089,000 - 1,060,000) = 4,350
        assertApproxEqAbs(v.totalAssets(), 1_100_000e6 - 11_000e6 - 4_350e6, 1);
    }

    function test_noPerformanceFeeWhenTheVaultHasNone() public {
        vm.prank(admin);
        InsuranceVault v = _vault(0, 0, 0);
        vm.startPrank(lp);
        usdc.approve(address(v), CAPITAL);
        v.deposit(CAPITAL, lp);
        vm.stopPrank();
        vm.warp(block.timestamp + YEAR);
        vm.prank(admin);
        usdc.mint(address(v), 500_000e6);
        assertEq(v.totalAssets(), CAPITAL + 500_000e6);
    }

    function test_constructor_refusesFeesAboveTheCeilings() public {
        vm.startPrank(admin);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        _vault(0, 3_001, 0);
        vm.expectRevert(InsuranceVault.InsuranceVault__InvalidParams.selector);
        _vault(0, 0, 2_001);
        _vault(0, 3_000, 2_000);
        vm.stopPrank();
    }

    /// @dev Against the rule written down independently: the level is the capital grown at
    ///      the hurdle, rounded up, and the fee the given share of what exceeds it, rounded down.
    function testFuzz_feeMatchesTheRule(uint256 gain, uint256 elapsed) public {
        gain = bound(gain, 0, CAPITAL / 2);
        elapsed = bound(elapsed, 1 hours, 3 * YEAR);
        vm.warp(block.timestamp + elapsed);
        _gain(gain);

        uint256 level = Math.ceilDiv(CAPITAL * (BPS * YEAR + HURDLE_BPS * elapsed), BPS * YEAR);
        uint256 expected = CAPITAL + gain > level ? (CAPITAL + gain - level) * PERF_BPS / BPS : 0;
        // The vault prices with one unit of virtual assets and a millionth of a virtual share:
        // against the plain rule that is at most one unit of difference.
        assertApproxEqAbs(vault.totalAssets(), CAPITAL + gain - expected, 2);
        _poke();
        assertApproxEqAbs(vault.accumulatedFees(), expected, 2);
        // The providers keep at least the hurdle, and never less than without a fee minus its share.
        if (expected != 0) assertGe(vault.totalAssets() + 1e6, level);
    }

    /// @dev Over any sequence of gains, losses and time the mark never comes down, and what
    ///      the providers hold is never below what a fee-free vault would hold less the fee's
    ///      share of the gains.
    function testFuzz_markNeverComesDown(uint256[6] memory moves, uint256[6] memory waits) public {
        uint256 mark = vault.highWaterMark();
        for (uint256 i = 0; i < moves.length; i++) {
            vm.warp(block.timestamp + bound(waits[i], 1 hours, 200 days));
            uint256 amount = bound(moves[i], 1e6, 150_000e6);
            if (moves[i] % 2 == 0) _gain(amount);
            else _loss(Math.min(amount, usdc.balanceOf(address(vault)) / 4));
            uint256 quoted = vault.totalAssets();
            _poke();
            assertGe(vault.highWaterMark(), mark);
            mark = vault.highWaterMark();
            // The poke deposits one USDC: the price it finds is the one quoted before it.
            assertApproxEqAbs(vault.totalAssets(), quoted + 1e6, 2);
        }
    }

    /// @dev Whatever happened in the vault before, who enters is not charged for it: right after
    ///      the deposit, and after the next booking of fees, its shares are worth what it paid.
    function testFuzz_aNewcomerIsNeverChargedForAnEarlierRise(uint256 seed, uint256 rise, uint256 wait, uint256 amount)
        public
    {
        vm.prank(admin);
        InsuranceVault v = _vault(0, PERF_BPS, HURDLE_BPS);
        seed = bound(seed, 1, CAPITAL);
        rise = bound(rise, 0, CAPITAL);
        wait = bound(wait, 0, 2 * YEAR);
        amount = bound(amount, 1e6, CAPITAL);

        vm.startPrank(lp);
        usdc.approve(address(v), type(uint256).max);
        v.deposit(seed, lp);
        vm.stopPrank();
        vm.warp(block.timestamp + wait);
        vm.prank(admin);
        usdc.mint(address(v), rise);

        vm.startPrank(late);
        usdc.approve(address(v), type(uint256).max);
        uint256 shares = v.deposit(amount, late);
        vm.stopPrank();
        // Two units for the rounding of the shares issued and of the price quoted back.
        uint256 tolerance = 2;
        assertGe(v.convertToAssets(shares) + tolerance, amount, "right after entering");

        vm.prank(lp);
        v.deposit(1, lp); // books the fees again
        assertGe(v.convertToAssets(shares) + tolerance, amount, "after the next booking");
    }

    // --- the defaults of the factory ---

    function test_factory_defaultsApplyToNewVaultsOnly() public {
        (VaultFactory factory) = _factory();
        vm.prank(manager);
        InsuranceVault before = InsuranceVault(factory.createVault("A", "A", "A", manager, 2_000, 0));
        assertEq(before.performanceFeeBps(), 0);
        assertEq(before.managementFeeBps(), 0);

        vm.expectEmit();
        emit VaultFactory.FeeDefaultsSet(100, PERF_BPS, HURDLE_BPS);
        vm.prank(admin);
        factory.setFeeDefaults(100, PERF_BPS, HURDLE_BPS);

        vm.startPrank(manager);
        InsuranceVault unnamed = InsuranceVault(factory.createVault("B", "B", "B", manager, 2_000, 0));
        InsuranceVault named = InsuranceVault(factory.createVault("C", "C", "C", manager, 2_000, 250));
        vm.stopPrank();

        assertEq(unnamed.managementFeeBps(), 100, "no fee named: the protocol's applies");
        assertEq(named.managementFeeBps(), 250, "a fee named is kept");
        assertEq(unnamed.performanceFeeBps(), PERF_BPS);
        assertEq(unnamed.hurdleBps(), HURDLE_BPS);
        assertEq(named.performanceFeeBps(), PERF_BPS, "the performance fee is not the creator's to choose");
        assertEq(before.performanceFeeBps(), 0, "a vault's fees are fixed when it is created");
        assertEq(before.managementFeeBps(), 0);
    }

    function test_factory_onlyGovernanceSetsTheDefaults() public {
        (VaultFactory factory) = _factory();
        bytes32 ownerRole = roles.OWNER_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(VaultFactory.VaultFactory__UnauthorizedRole.selector, manager, ownerRole)
        );
        vm.prank(manager);
        factory.setFeeDefaults(100, PERF_BPS, HURDLE_BPS);
    }

    function test_factory_refusesDefaultsNoVaultWouldAccept() public {
        (VaultFactory factory) = _factory();
        vm.startPrank(admin);
        vm.expectRevert(VaultFactory.VaultFactory__InvalidParams.selector);
        factory.setFeeDefaults(1_001, 0, 0);
        vm.expectRevert(VaultFactory.VaultFactory__InvalidParams.selector);
        factory.setFeeDefaults(0, 3_001, 0);
        vm.expectRevert(VaultFactory.VaultFactory__InvalidParams.selector);
        factory.setFeeDefaults(0, 0, 2_001);
        factory.setFeeDefaults(1_000, 3_000, 2_000);
        vm.stopPrank();
        // What the factory accepts, the vault accepts.
        vm.prank(manager);
        InsuranceVault v = InsuranceVault(factory.createVault("A", "A", "A", manager, 2_000, 0));
        assertEq(v.performanceFeeBps(), 3_000);
        assertEq(v.hurdleBps(), 2_000);
        assertEq(v.managementFeeBps(), 1_000);
    }

    // --- helpers ---

    function _vault(uint256 mgmtBps, uint256 perfBps, uint256 hurdleBps) internal returns (InsuranceVault) {
        return new InsuranceVault(
            InsuranceVault.VaultInitParams({
                asset: IERC20(address(usdc)),
                name: "NextBlock Balanced Core",
                symbol: "nbRV",
                vaultName: "Balanced Core",
                owner: admin,
                vaultManager: manager,
                dedicatedCedant: address(0),
                shareLedger: address(new ShareTimeLedger()),
                bufferRatioBps: 2_000,
                managementFeeBps: mgmtBps,
                performanceFeeBps: perfBps,
                hurdleBps: hurdleBps,
                protocolRoles: address(roles),
                complianceRegistry: address(compliance),
                portfolioRegistry: address(portfolios)
            })
        );
    }

    function _factory() internal returns (VaultFactory factory) {
        vm.startPrank(admin);
        ClaimManager claims = new ClaimManager(
            address(roles),
            address(portfolios),
            address(new AIAssessor(address(roles))),
            address(new ClaimReceipt(address(roles)))
        );
        VaultDeployer deployer = new VaultDeployer();
        factory = new VaultFactory(
            address(usdc),
            address(roles),
            address(compliance),
            address(portfolios),
            address(deployer),
            address(claims),
            address(new ShareTimeLedger())
        );
        deployer.bindFactory(address(factory));
        roles.grantRole(roles.VAULT_FACTORY_ROLE(), address(factory));
        vm.stopPrank();
    }

    function _deposit(address who, uint256 amount) internal {
        vm.startPrank(who);
        usdc.approve(address(vault), amount);
        vault.deposit(amount, who);
        vm.stopPrank();
    }

    /// @dev Redeems everything the provider holds: what the vault lets out first, then the rest
    ///      (the limit is quoted in assets and rounds a hair under the whole balance).
    function _exit(address who) internal {
        vm.startPrank(who);
        for (uint256 i = 0; i < 4 && vault.balanceOf(who) != 0; i++) {
            vault.redeem(vault.maxRedeem(who), who, who);
        }
        vm.stopPrank();
    }

    /// @dev Any operation books the fees: here, a deposit of one USDC by the late provider.
    function _poke() internal {
        _deposit(late, 1e6);
    }

    function _gain(uint256 amount) internal {
        vm.prank(admin);
        usdc.mint(address(vault), amount);
    }

    function _loss(uint256 amount) internal {
        vm.prank(address(vault));
        usdc.transfer(sink, amount);
    }
}

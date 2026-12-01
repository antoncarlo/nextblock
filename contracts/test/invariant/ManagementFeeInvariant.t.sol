// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {RegisteredVaultHelper} from "../helpers/RegisteredVault.sol";
import {RefusingTokenHarness} from "../helpers/RefusingTokenHarness.sol";

import {ProtocolRoles} from "../../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../../src/PortfolioRegistry.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";

/// @title ManagementFeeHandler
/// @author Anton Carlo Santoro
/// @notice Bounded-action handler for a vault that charges a management fee and
///         sends it to the protocol treasury by itself: providers deposit and
///         leave, time passes, lines are written and released, premium arrives,
///         and everything that decides whether the fee can leave changes under
///         it. Governance names and un-names the treasury, the Sentinel pauses
///         and resumes the vault, the settlement asset refuses the treasury, and
///         governance collects by hand.
/// @dev The campaign runs with fail-on-revert: an operation the vault's own
///      views said was possible and that then reverts fails it. That is how
///      "the view already counts the fee about to leave" is asserted, for
///      `maxWithdraw` and for `underwritingCapacity`. The handler also asserts,
///      call by call, that no fee reaches a treasury that cannot be paid, and
///      that an operation changes what providers own by its own amount only.
contract ManagementFeeHandler is Test {
    InsuranceVault public vault;
    RefusingTokenHarness public usdc;
    ProtocolRoles public roles;
    ComplianceRegistry public compliance;

    address public admin;
    address public treasury;
    address public feeSink;
    address[] public lps;
    uint256[] public portfolioIds;

    uint256 public immutable feeBps;

    // --- Ghost variables (monotonic) ---
    uint256 public ghost_deposited;
    uint256 public ghost_withdrawn;
    uint256 public ghost_premiums;
    uint256 public ghost_sentToTreasury;
    uint256 public ghost_collectedByHand;
    /// @notice The most the fee can have come to: the vault's cash, times the
    ///         rate, times the time that passed, summed over every stretch.
    uint256 public ghost_feeCeiling;
    /// @notice Operations that found a fee owed and no cash free to pay it, and sent nothing.
    uint256 public ghost_feeWaitedForCash;

    /// @dev Set by the one operation that frees cash before the fee is sent.
    bool internal freedCash;

    struct HandlerConfig {
        InsuranceVault vault;
        RefusingTokenHarness usdc;
        ProtocolRoles roles;
        ComplianceRegistry compliance;
        address admin;
        address treasury;
        address feeSink;
        address[] lps;
        uint256[] portfolioIds;
        uint256 feeBps;
    }

    constructor(HandlerConfig memory c) {
        vault = c.vault;
        usdc = c.usdc;
        roles = c.roles;
        compliance = c.compliance;
        admin = c.admin;
        treasury = c.treasury;
        feeSink = c.feeSink;
        lps = c.lps;
        portfolioIds = c.portfolioIds;
        feeBps = c.feeBps;
    }

    /// @dev Wraps every operation of the vault: measures what reached the
    ///      treasury, and refuses any of it when the treasury could not be paid
    ///      or when the vault had no free cash to pay it with.
    modifier observed() {
        bool payable_ =
            roles.treasury() == treasury && !usdc.refused(treasury) && !compliance.vaultPaused(address(vault));
        bool noFreeCash = _aFeeIsOwedAndNoCashIsFree();
        uint256 before = usdc.balanceOf(treasury);
        _;
        uint256 sent = usdc.balanceOf(treasury) - before;
        if (!payable_) assertEq(sent, 0, "a fee left for a treasury that could not be paid");
        // An operation that frees no cash has nothing to pay a waiting fee with.
        // Releasing a line does free some, and the fee may take it at once; that
        // it takes no more is the invariant on reserved cash.
        if (noFreeCash && !freedCash) {
            assertEq(sent, 0, "a fee was paid out of cash that backs something");
            ghost_feeWaitedForCash += 1;
        }
        freedCash = false;
        ghost_sentToTreasury += sent;
    }

    function deposit(uint256 lpSeed, uint256 amount) external observed {
        address lp = lps[lpSeed % lps.length];
        amount = bound(amount, 1e6, 2_000_000e6);
        if (vault.maxDeposit(lp) < amount) return;

        uint256 owned = vault.totalAssets();
        usdc.mint(lp, amount);
        vm.startPrank(lp);
        usdc.approve(address(vault), amount);
        vault.deposit(amount, lp);
        vm.stopPrank();

        assertEq(vault.totalAssets(), owned + amount, "a deposit changed what providers own by more than itself");
        ghost_deposited += amount;
    }

    /// @notice A provider takes part of what the vault says they can take, or all of it.
    function withdraw(uint256 lpSeed, uint256 amount, bool everything) external observed {
        address lp = lps[lpSeed % lps.length];
        uint256 max = vault.maxWithdraw(lp);
        if (max == 0) return;
        amount = everything ? max : bound(amount, 1, max);

        uint256 owned = vault.totalAssets();
        // Must not revert: what the view promised is there after the fee has left.
        vm.prank(lp);
        vault.withdraw(amount, lp, lp);

        assertEq(vault.totalAssets(), owned - amount, "a withdrawal changed what providers own by more than itself");
        ghost_withdrawn += amount;
    }

    function passTime(uint256 secs) external {
        secs = bound(secs, 1 hours, 45 days);
        // The fee accrues on no more than the cash of the vault, which does not
        // change between two operations.
        ghost_feeCeiling += Math.mulDiv(
            usdc.balanceOf(address(vault)), feeBps * secs, 10_000 * 365 days, Math.Rounding.Ceil
        );
        vm.warp(block.timestamp + secs);
    }

    /// @notice The allocator writes a line: part of the capacity the vault states, or all of it.
    function allocate(uint256 pidSeed, uint256 amount, bool everything) external observed {
        if (compliance.vaultPaused(address(vault))) return;
        uint256 pid = portfolioIds[pidSeed % portfolioIds.length];
        uint256 most = vault.underwritingCapacity();
        if (most == 0) return;
        amount = everything ? most : bound(amount, 1, most);

        uint256 owned = vault.totalAssets();
        // Must not revert: the capacity stated already leaves the fee out.
        vm.prank(admin);
        vault.allocateToPortfolio(pid, amount);

        assertEq(vault.totalAssets(), owned, "writing a line changed what providers own");
    }

    function deallocate(uint256 pidSeed, uint256 amount) external observed {
        uint256 pid = portfolioIds[pidSeed % portfolioIds.length];
        uint256 allocated = vault.portfolioAllocation(pid);
        if (allocated == 0) return;
        amount = bound(amount, 1, allocated);

        freedCash = true;
        vm.prank(admin);
        vault.deallocateFromPortfolio(pid, amount);
    }

    function payPremium(uint256 pidSeed, uint256 amount) external observed {
        if (compliance.vaultPaused(address(vault))) return;
        uint256 pid = portfolioIds[pidSeed % portfolioIds.length];
        if (vault.portfolioAllocation(pid) == 0) return;
        amount = bound(amount, 1e6, 200_000e6);

        usdc.mint(admin, amount);
        vm.startPrank(admin);
        usdc.approve(address(vault), amount);
        vault.recordPortfolioPremium(pid, amount);
        vm.stopPrank();
        ghost_premiums += amount;
    }

    /// @notice Governance collects what the vault holds. Refused when nothing can be paid.
    function collectByHand() external observed {
        uint256 before = usdc.balanceOf(feeSink);
        vm.prank(admin);
        try vault.claimFees(feeSink) {} catch {}
        ghost_collectedByHand += usdc.balanceOf(feeSink) - before;
    }

    /// @notice Governance names the treasury, or leaves the protocol without one.
    function nameTreasury(bool named) external {
        vm.prank(admin);
        roles.setTreasury(named ? treasury : address(0));
    }

    /// @notice The Sentinel pauses the vault, or resumes it.
    function setPaused(bool on) external {
        vm.prank(admin);
        compliance.setVaultPaused(address(vault), on);
    }

    /// @notice The settlement asset refuses the treasury, or stops refusing it.
    function setRefusal(bool on) external {
        usdc.refuse(treasury, on);
    }

    /// @notice A refusal is said with a revert, or with a false.
    function setSilent(bool on) external {
        usdc.setSilent(on);
    }

    /// @dev True when the vault owes a fee and every unit of its cash backs
    ///      something: the state in which the fee must wait. The fee owed is read
    ///      as what stands between the vault's assets after reserves and what
    ///      providers own, so that a fee accrued but not yet booked counts.
    function _aFeeIsOwedAndNoCashIsFree() internal view returns (bool) {
        (uint256 balance, uint256 unearned, uint256 pending,, uint256 allocated,,,) = vault.getVaultAccounting();
        uint256 owed = balance - unearned - pending - vault.totalAssets();
        return owed > 0 && balance <= unearned + pending + allocated;
    }
}

/// @title ManagementFeeInvariantTest
/// @author Anton Carlo Santoro
/// @notice Stateful invariants for the management fee that leaves by itself:
///         it is never paid out of cash that backs a claim, an unearned premium
///         or a line; no unit of the vault's cash goes anywhere unaccounted;
///         and the fee taken never exceeds the rate on the cash, however many
///         times it is sent, refused, collected or left waiting.
/// @dev The other invariant worlds run their vaults with no management fee, to
///      keep their own accounting exact. This one exists so that the fee, and
///      its sending at every operation, run under invariants too. The
///      settlement asset is the refusing harness, so that a treasury that
///      cannot receive is part of the world.
/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 64
/// forge-config: default.invariant.fail-on-revert = true
contract ManagementFeeInvariantTest is Test, RegisteredVaultHelper {
    ProtocolRoles internal roles;
    ComplianceRegistry internal compliance;
    PortfolioRegistry internal portfolioRegistry;
    RefusingTokenHarness internal usdc;
    InsuranceVault internal vault;
    ManagementFeeHandler internal handler;

    address internal admin = makeAddr("admin");
    address internal managerA = makeAddr("managerA");
    address internal treasury = makeAddr("protocolTreasury");
    address internal feeSink = makeAddr("feeSink");

    /// @dev 2% a year.
    uint256 internal constant FEE_BPS = 200;

    address[] internal lpsArr;
    uint256[] internal portfolioIdsArr;

    function setUp() public {
        vm.startPrank(admin);
        roles = new ProtocolRoles(admin);
        usdc = new RefusingTokenHarness();
        compliance = new ComplianceRegistry(address(roles));
        portfolioRegistry = new PortfolioRegistry(address(roles));

        roles.grantRole(roles.UNDERWRITING_CURATOR_ROLE(), admin);
        roles.grantRole(roles.UNDERWRITING_CURATOR_ROLE(), managerA);
        roles.grantRole(roles.AUTHORIZED_CEDANT_ROLE(), admin); // submits portfolios in setUp
        roles.grantRole(roles.KYC_OPERATOR_ROLE(), admin);
        roles.grantRole(roles.SENTINEL_ROLE(), admin); // pauses and resumes the vault
        // Premium is recorded straight into the vault: the split is the distributor's own suite.
        roles.grantRole(roles.PREMIUM_DEPOSITOR_ROLE(), admin);
        roles.setTreasury(treasury);

        (, vault) = _registeredVault(
            RegisteredVaultParams({
                usdc: address(usdc),
                roles: address(roles),
                compliance: address(compliance),
                portfolios: address(portfolioRegistry),
                claimManager: address(0),
                name: "NextBlock Reinsurance Vault",
                symbol: "nbRV",
                vaultName: "Fee-charging",
                manager: managerA,
                bufferRatioBps: 2000,
                managementFeeBps: FEE_BPS
            })
        );
        vault.setVaultAllocator(admin);

        portfolioIdsArr.push(_activePortfolio("Fee CAT"));
        portfolioIdsArr.push(_activePortfolio("Fee Marine"));

        for (uint256 i; i < 3; ++i) {
            address lp = makeAddr(string.concat("lp", vm.toString(i)));
            compliance.setWhitelist(lp, true);
            compliance.setKycExpiry(lp, uint64(block.timestamp + 20 * 365 days));
            lpsArr.push(lp);
        }
        vm.stopPrank();

        handler = new ManagementFeeHandler(
            ManagementFeeHandler.HandlerConfig({
                vault: vault,
                usdc: usdc,
                roles: roles,
                compliance: compliance,
                admin: admin,
                treasury: treasury,
                feeSink: feeSink,
                lps: lpsArr,
                portfolioIds: portfolioIdsArr,
                feeBps: FEE_BPS
            })
        );

        targetContract(address(handler));
        bytes4[] memory sels = new bytes4[](14);
        sels[0] = ManagementFeeHandler.deposit.selector;
        sels[1] = ManagementFeeHandler.deposit.selector;
        sels[2] = ManagementFeeHandler.withdraw.selector;
        sels[3] = ManagementFeeHandler.withdraw.selector;
        sels[4] = ManagementFeeHandler.passTime.selector;
        sels[5] = ManagementFeeHandler.passTime.selector;
        sels[6] = ManagementFeeHandler.allocate.selector;
        sels[7] = ManagementFeeHandler.deallocate.selector;
        sels[8] = ManagementFeeHandler.payPremium.selector;
        sels[9] = ManagementFeeHandler.collectByHand.selector;
        sels[10] = ManagementFeeHandler.nameTreasury.selector;
        sels[11] = ManagementFeeHandler.setPaused.selector;
        sels[12] = ManagementFeeHandler.setRefusal.selector;
        sels[13] = ManagementFeeHandler.setSilent.selector;
        targetSelector(StdInvariant.FuzzSelector({addr: address(handler), selectors: sels}));
    }

    /// @dev A cover long enough that no line expires within a campaign.
    function _activePortfolio(string memory name) internal returns (uint256 pid) {
        pid = portfolioRegistry.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: name,
                metadataURI: "ipfs://mf",
                documentHash: keccak256(bytes(name)),
                lineOfBusiness: "Mixed",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: 1_000_000_000e6,
                cededPremium: 1_000e6,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp + 15 * 365 days)
            })
        );
        portfolioRegistry.startReview(pid);
        portfolioRegistry.approvePortfolio(pid, 6_500);
        portfolioRegistry.activatePortfolio(pid);
    }

    // -----------------------------------------------------------------
    // INVARIANTS
    // -----------------------------------------------------------------

    /// @notice The fee never takes cash that backs something: the vault always
    ///         holds what it owes as unearned premium and as claim reserves, and
    ///         what it has committed to lines.
    function invariant_cashCoversWhatIsReserved() public view {
        (uint256 balance, uint256 unearned, uint256 pending,, uint256 allocated,,,) = vault.getVaultAccounting();
        assertGe(balance, unearned + pending + allocated, "cash fell below what is reserved and committed");
    }

    /// @notice Every unit that entered the vault is still there, or left to a
    ///         provider, to the treasury, or to governance's collection.
    function invariant_everyUnitIsAccountedFor() public view {
        assertEq(
            usdc.balanceOf(address(vault)) + handler.ghost_withdrawn() + handler.ghost_sentToTreasury()
                + handler.ghost_collectedByHand(),
            handler.ghost_deposited() + handler.ghost_premiums(),
            "USDC conservation violated"
        );
    }

    /// @notice The fee taken, by any path, and the fee still owed never exceed
    ///         the rate on the vault's cash over the time that passed. A fee
    ///         sent twice, or one that grew on itself, would.
    function invariant_theFeeNeverExceedsTheRate() public view {
        assertLe(
            handler.ghost_sentToTreasury() + handler.ghost_collectedByHand() + vault.accumulatedFees(),
            handler.ghost_feeCeiling(),
            "more fee than the rate allows"
        );
    }

    /// @notice What providers own never includes the fee owed.
    function invariant_providersNeverOwnTheFee() public view {
        (uint256 balance, uint256 unearned, uint256 pending,,,,,) = vault.getVaultAccounting();
        assertLe(
            vault.totalAssets() + vault.accumulatedFees() + unearned + pending,
            balance,
            "providers' assets include money owed elsewhere"
        );
    }

    /// @notice Nobody but the vault pays the treasury in this world, and every
    ///         payment was seen by the handler: the measure above is complete.
    function invariant_theTreasuryHoldsWhatTheVaultSent() public view {
        assertEq(usdc.balanceOf(treasury), handler.ghost_sentToTreasury(), "treasury balance != fees sent to it");
    }

    /// @notice Each state of the fee is reachable in the world these invariants run over.
    /// @dev A property of the TEST, not of the protocol. The invariants above
    ///      hold vacuously where no fee is ever sent, held, collected or left
    ///      waiting for cash. Driving the handler directly asserts reachability
    ///      and cannot flake.
    function test_everyStateOfTheFeeIsReachableInThisWorld() public {
        // Sent: a deposit, a year, an operation.
        handler.deposit(0, 1_000_000e6);
        for (uint256 i; i < 9; ++i) {
            handler.passTime(45 days);
        }
        handler.deposit(1, 1e6);
        assertGt(handler.ghost_sentToTreasury(), 0, "the fee must be able to reach the treasury");
        assertEq(vault.accumulatedFees(), 0);

        // Held because the treasury cannot receive, then collected by hand.
        uint256 sent = handler.ghost_sentToTreasury();
        handler.setRefusal(true);
        handler.passTime(45 days);
        handler.deposit(1, 1e6);
        assertEq(handler.ghost_sentToTreasury(), sent, "nothing reaches a refused treasury");
        assertGt(vault.accumulatedFees(), 0, "the fee must be able to wait in the vault");
        handler.collectByHand();
        assertGt(handler.ghost_collectedByHand(), 0, "what is held must be collectable by hand");
        handler.setRefusal(false);

        // Waiting for cash: every unit backs a line, and the fee is not paid out of it.
        handler.allocate(0, 0, true);
        handler.withdraw(0, 0, true);
        handler.withdraw(1, 0, true);
        handler.passTime(45 days);
        sent = handler.ghost_sentToTreasury();
        handler.payPremium(0, 10_000e6);
        assertGt(handler.ghost_feeWaitedForCash(), 0, "a fee must be able to wait for free cash");
        assertEq(handler.ghost_sentToTreasury(), sent, "a premium frees no cash for the fee");

        // A released line frees cash, and the fee takes it in the same operation.
        handler.deallocate(0, 1e6);
        assertEq(handler.ghost_sentToTreasury(), sent + 1e6, "the cash a released line frees pays the fee");
    }
}

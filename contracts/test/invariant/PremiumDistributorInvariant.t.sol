// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {RegisteredVaultHelper} from "../helpers/RegisteredVault.sol";
import {RefusingTokenHarness} from "../helpers/RefusingTokenHarness.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";

import {ProtocolRoles} from "../../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../../src/PortfolioRegistry.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {PremiumDistributor} from "../../src/PremiumDistributor.sol";

/// @title PremiumDistributorHandler
/// @author Anton Carlo Santoro
/// @notice Bounded-action handler for the distributor that splits a premium and
///         sends each part where it belongs: cedant premium receipts across
///         portfolios, split reconfiguration, and everything that decides where
///         a fee can go. Governance names and un-names the treasury, the
///         Syndicate loses and regains the curator role, the settlement asset
///         refuses the treasury or the Syndicate, and governance collects by
///         hand what was held.
/// @dev Nothing here is taken from the distributor's own previews: every figure
///      is a balance measured before and after the call. The handler also
///      asserts, call by call, that each fee went where the state of the world
///      said it had to go. Ghost variables are additive-only so the invariants
///      assert additive equalities without handler subtractions.
contract PremiumDistributorHandler is Test {
    PremiumDistributor public distributor;
    InsuranceVault public vault;
    RefusingTokenHarness public usdc;
    ProtocolRoles public roles;

    address public admin;
    address public cedant;
    address public feeSink;
    address public treasury;
    address public syndicate;
    uint256[] public portfolioIds;

    // --- Ghost variables (monotonic) ---
    uint256 public ghost_grossReceived;
    uint256 public ghost_lpForwarded;
    uint256 public ghost_sentToTreasury;
    uint256 public ghost_sentToSyndicate;
    uint256 public ghost_protocolHeld;
    uint256 public ghost_underwritingHeld;
    uint256 public ghost_protocolClaimed;
    uint256 public ghost_underwritingClaimed;
    /// @notice Premiums paid while the vault had nobody underwriting for it.
    uint256 public ghost_premiumsWithNoUnderwriter;

    uint256 internal constant MAX_PROTOCOL_FEE_BPS = 500;
    uint256 internal constant MAX_UNDERWRITING_FEE_BPS = 2_000;

    struct HandlerConfig {
        PremiumDistributor distributor;
        InsuranceVault vault;
        RefusingTokenHarness usdc;
        ProtocolRoles roles;
        address admin;
        address cedant;
        address feeSink;
        address treasury;
        address syndicate;
        uint256[] portfolioIds;
    }

    /// @dev Where the money of the world is, read in one place.
    struct Balances {
        uint256 vault;
        uint256 treasury;
        uint256 syndicate;
        uint256 heldProtocol;
        uint256 heldUnderwriting;
    }

    constructor(HandlerConfig memory c) {
        distributor = c.distributor;
        vault = c.vault;
        usdc = c.usdc;
        roles = c.roles;
        admin = c.admin;
        cedant = c.cedant;
        feeSink = c.feeSink;
        treasury = c.treasury;
        syndicate = c.syndicate;
        portfolioIds = c.portfolioIds;
    }

    function receivePremium(uint256 pidSeed, uint256 amount) external {
        uint256 pid = portfolioIds[pidSeed % portfolioIds.length];
        amount = bound(amount, 1, 1_000_000e6);

        // What the world says about each recipient, before the premium arrives.
        bool treasuryReceives = roles.treasury() == treasury && !usdc.refused(treasury);
        bool underwriter = roles.hasRole(roles.UNDERWRITING_CURATOR_ROLE(), syndicate);
        bool syndicateReceives = underwriter && !usdc.refused(syndicate);

        Balances memory b = _balances();
        usdc.mint(cedant, amount);
        vm.startPrank(cedant);
        usdc.approve(address(distributor), amount);
        distributor.receivePremium(pid, amount);
        vm.stopPrank();
        Balances memory a = _balances();

        uint256 toTreasury = a.treasury - b.treasury;
        uint256 toSyndicate = a.syndicate - b.syndicate;
        uint256 heldProtocol = a.heldProtocol - b.heldProtocol;
        uint256 heldUnderwriting = a.heldUnderwriting - b.heldUnderwriting;

        // A fee is either sent or held, never both, and which one is decided by
        // whether its recipient exists and can receive.
        if (treasuryReceives) {
            assertEq(heldProtocol, 0, "a protocol fee waited though the treasury could receive");
        } else {
            assertEq(toTreasury, 0, "a protocol fee reached a treasury that could not receive");
        }
        if (syndicateReceives) {
            assertEq(heldUnderwriting, 0, "an underwriting fee waited though the Syndicate could receive");
        } else {
            assertEq(toSyndicate, 0, "an underwriting fee reached a Syndicate that could not receive");
        }
        if (!underwriter) {
            assertEq(heldUnderwriting, 0, "an underwriting fee was charged with nobody underwriting");
            ghost_premiumsWithNoUnderwriter += 1;
        }

        ghost_grossReceived += amount;
        ghost_lpForwarded += a.vault - b.vault;
        ghost_sentToTreasury += toTreasury;
        ghost_sentToSyndicate += toSyndicate;
        ghost_protocolHeld += heldProtocol;
        ghost_underwritingHeld += heldUnderwriting;
    }

    function claimProtocol() external {
        uint256 accrued = distributor.accruedProtocolFees();
        if (accrued == 0) return;
        vm.prank(admin);
        distributor.claimProtocolFees(feeSink);
        ghost_protocolClaimed += accrued;
    }

    function claimUnderwriting() external {
        uint256 accrued = distributor.accruedUnderwritingFees();
        if (accrued == 0) return;
        vm.prank(admin);
        distributor.claimUnderwritingFees(feeSink);
        ghost_underwritingClaimed += accrued;
    }

    function setSplit(uint256 pSeed, uint256 uSeed) external {
        uint256 p = bound(pSeed, 0, MAX_PROTOCOL_FEE_BPS);
        uint256 u = bound(uSeed, 0, MAX_UNDERWRITING_FEE_BPS);
        vm.prank(admin);
        distributor.setPremiumSplit(p, u);
    }

    /// @notice Governance names the treasury, or leaves the protocol without one.
    function nameTreasury(bool named) external {
        vm.prank(admin);
        roles.setTreasury(named ? treasury : address(0));
    }

    /// @notice The Syndicate of the vault loses, or regains, the curator role.
    function setSyndicateStanding(bool inStanding) external {
        bytes32 role = roles.UNDERWRITING_CURATOR_ROLE();
        vm.prank(admin);
        if (inStanding) roles.grantRole(role, syndicate);
        else roles.revokeRole(role, syndicate);
    }

    /// @notice The settlement asset refuses, or stops refusing, one of the two recipients.
    function setRefusal(bool theTreasury, bool on) external {
        usdc.refuse(theTreasury ? treasury : syndicate, on);
    }

    /// @notice A refusal is said with a revert, or with a false.
    function setSilent(bool on) external {
        usdc.setSilent(on);
    }

    function _balances() internal view returns (Balances memory b) {
        b.vault = usdc.balanceOf(address(vault));
        b.treasury = usdc.balanceOf(treasury);
        b.syndicate = usdc.balanceOf(syndicate);
        b.heldProtocol = distributor.accruedProtocolFees();
        b.heldUnderwriting = distributor.accruedUnderwritingFees();
    }
}

/// @title PremiumDistributorInvariantTest
/// @author Anton Carlo Santoro
/// @notice Stateful invariants for the split of a premium and for where each
///         part ends up: the distributor holds exactly the fees it could not
///         send (the LP quota never parks there), every unit of premium is in
///         one of five places, and the contract's own counters agree with the
///         balances of the treasury and of the Syndicate.
/// @dev The settlement asset is the refusing harness, so that a recipient that
///      cannot receive is part of the world these invariants run over.
/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 48
/// forge-config: default.invariant.fail-on-revert = true
contract PremiumDistributorInvariantTest is Test, RegisteredVaultHelper {
    ProtocolRoles internal roles;
    ComplianceRegistry internal compliance;
    PortfolioRegistry internal portfolioRegistry;
    RefusingTokenHarness internal usdc;
    InsuranceVault internal vault;
    PremiumDistributor internal distributor;
    PremiumDistributorHandler internal handler;

    address internal admin = makeAddr("admin");
    address internal managerA = makeAddr("managerA");
    address internal cedant = makeAddr("cedant");
    address internal feeSink = makeAddr("feeSink");
    address internal treasury = makeAddr("protocolTreasury");
    address internal lineFunder = makeAddr("lineFunder");

    /// @dev LP capital behind the lines the vault holds on the two books.
    uint256 internal constant LINE_CAPITAL = 400_000e6;

    uint256[] internal portfolioIdsArr;

    function setUp() public {
        vm.startPrank(admin);
        roles = new ProtocolRoles(admin);
        usdc = new RefusingTokenHarness();
        compliance = new ComplianceRegistry(address(roles));
        portfolioRegistry = new PortfolioRegistry(address(roles));
        distributor = new PremiumDistributor(address(usdc), address(roles), address(portfolioRegistry));

        roles.grantRole(roles.UNDERWRITING_CURATOR_ROLE(), admin);
        roles.grantRole(roles.UNDERWRITING_CURATOR_ROLE(), managerA);
        roles.grantRole(roles.AUTHORIZED_CEDANT_ROLE(), cedant);
        roles.grantRole(roles.AUTHORIZED_CEDANT_ROLE(), admin); // submits portfolios in setUp
        // The distributor forwards the LP quota into the vault via recordPortfolioPremium.
        roles.grantRole(roles.PREMIUM_DEPOSITOR_ROLE(), address(distributor));
        roles.setTreasury(treasury);

        VaultFactory vaultFactory;
        (vaultFactory, vault) = _registeredVault(
            RegisteredVaultParams({
                usdc: address(usdc),
                roles: address(roles),
                compliance: address(compliance),
                portfolios: address(portfolioRegistry),
                claimManager: address(0),
                name: "NextBlock Reinsurance Vault",
                symbol: "nbRV",
                vaultName: "Balanced Core",
                manager: managerA,
                bufferRatioBps: 2000,
                managementFeeBps: 0 // isolate distributor accounting (no vault fee bleed)
            })
        );
        distributor.setVaultFactory(address(vaultFactory));

        portfolioIdsArr.push(_activePortfolio("Premium CAT", 500_000e6));
        portfolioIdsArr.push(_activePortfolio("Premium Marine", 300_000e6));
        distributor.setPortfolioVault(portfolioIdsArr[0], address(vault));
        distributor.setPortfolioVault(portfolioIdsArr[1], address(vault));

        // A vault takes premium only where it holds a line: an LP funds the vault
        // and the allocator writes a line on each book.
        roles.grantRole(roles.KYC_OPERATOR_ROLE(), admin);
        compliance.setWhitelist(lineFunder, true);
        compliance.setKycExpiry(lineFunder, uint64(block.timestamp + 3650 days));
        usdc.mint(lineFunder, LINE_CAPITAL);
        vault.setVaultAllocator(admin);
        vm.stopPrank();

        vm.startPrank(lineFunder);
        usdc.approve(address(vault), LINE_CAPITAL);
        vault.deposit(LINE_CAPITAL, lineFunder);
        vm.stopPrank();

        vm.startPrank(admin);
        vault.allocateToPortfolio(portfolioIdsArr[0], 100_000e6);
        vault.allocateToPortfolio(portfolioIdsArr[1], 100_000e6);
        vm.stopPrank();

        handler = new PremiumDistributorHandler(
            PremiumDistributorHandler.HandlerConfig({
                distributor: distributor,
                vault: vault,
                usdc: usdc,
                roles: roles,
                admin: admin,
                cedant: cedant,
                feeSink: feeSink,
                treasury: treasury,
                syndicate: managerA,
                portfolioIds: portfolioIdsArr
            })
        );
        targetContract(address(handler));
        bytes4[] memory sels = new bytes4[](10);
        sels[0] = PremiumDistributorHandler.receivePremium.selector;
        sels[1] = PremiumDistributorHandler.receivePremium.selector;
        sels[2] = PremiumDistributorHandler.receivePremium.selector;
        sels[3] = PremiumDistributorHandler.claimProtocol.selector;
        sels[4] = PremiumDistributorHandler.claimUnderwriting.selector;
        sels[5] = PremiumDistributorHandler.setSplit.selector;
        sels[6] = PremiumDistributorHandler.nameTreasury.selector;
        sels[7] = PremiumDistributorHandler.setSyndicateStanding.selector;
        sels[8] = PremiumDistributorHandler.setRefusal.selector;
        sels[9] = PremiumDistributorHandler.setSilent.selector;
        targetSelector(StdInvariant.FuzzSelector({addr: address(handler), selectors: sels}));
    }

    function _activePortfolio(string memory name, uint256 coverage) internal returns (uint256 pid) {
        pid = portfolioRegistry.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: name,
                metadataURI: "ipfs://pd",
                documentHash: keccak256(bytes(name)),
                lineOfBusiness: "Mixed",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: coverage,
                cededPremium: 1_000e6,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp + 3650 days)
            })
        );
        portfolioRegistry.startReview(pid);
        portfolioRegistry.approvePortfolio(pid, 6_500);
        portfolioRegistry.activatePortfolio(pid);
    }

    // -----------------------------------------------------------------
    // INVARIANTS
    // -----------------------------------------------------------------

    /// @notice The distributor holds EXACTLY the fees it could not send: the LP
    ///         quota is forwarded atomically, a fee that can be sent is sent,
    ///         and neither ever parks here.
    function invariant_balanceEqualsHeldFees() public view {
        assertEq(
            usdc.balanceOf(address(distributor)),
            distributor.accruedProtocolFees() + distributor.accruedUnderwritingFees(),
            "distributor balance != fees held"
        );
    }

    /// @notice Every unit of premium ever received is in exactly one of five
    ///         places: the vault, the treasury, the Syndicate, or held here as
    ///         one fee or the other.
    function invariant_grossSplitConservation() public view {
        assertEq(
            handler.ghost_grossReceived(),
            handler.ghost_lpForwarded() + handler.ghost_sentToTreasury() + handler.ghost_sentToSyndicate()
                + handler.ghost_protocolHeld() + handler.ghost_underwritingHeld(),
            "gross != vault + treasury + Syndicate + held fees"
        );
    }

    /// @notice The contract's own gross counter matches the ghost.
    function invariant_totalGrossMatchesGhost() public view {
        assertEq(distributor.totalGrossReceived(), handler.ghost_grossReceived(), "totalGrossReceived drift");
    }

    /// @notice Held fees == ever-held − collected by hand (additive form, both sides).
    function invariant_heldFeeLedger() public view {
        assertEq(
            distributor.accruedProtocolFees() + handler.ghost_protocolClaimed(),
            handler.ghost_protocolHeld(),
            "protocol fee ledger drift"
        );
        assertEq(
            distributor.accruedUnderwritingFees() + handler.ghost_underwritingClaimed(),
            handler.ghost_underwritingHeld(),
            "underwriting fee ledger drift"
        );
    }

    /// @notice What the contract says it sent is what the recipients hold, and
    ///         what the handler saw arrive. Nobody else pays these two addresses.
    function invariant_sentFeesReachedTheirRecipients() public view {
        assertEq(distributor.totalProtocolFeesPaid(), handler.ghost_sentToTreasury(), "protocol fees paid drift");
        assertEq(usdc.balanceOf(treasury), handler.ghost_sentToTreasury(), "treasury balance != fees sent to it");
        assertEq(
            distributor.totalUnderwritingFeesPaid(), handler.ghost_sentToSyndicate(), "underwriting fees paid drift"
        );
        assertEq(usdc.balanceOf(managerA), handler.ghost_sentToSyndicate(), "Syndicate balance != fees sent to it");
    }

    /// @notice The forwarded LP quota fully reconciles with the vault's USDC
    ///         (no LP deposits and zero vault fee in this harness).
    function invariant_lpQuotaReachesVault() public view {
        // The vault also holds the LP capital behind its lines, which no handler moves.
        assertEq(
            usdc.balanceOf(address(vault)) - LINE_CAPITAL,
            handler.ghost_lpForwarded(),
            "vault USDC != forwarded LP quota"
        );
    }

    /// @notice Every destination of a fee is reachable in the world these invariants run over.
    /// @dev A property of the TEST, not of the protocol. The invariants above
    ///      hold vacuously on a world where fees are never sent, never held, or
    ///      always charged; a change that made one of those branches unreachable
    ///      would leave them green over an empty set. Driving the handler
    ///      directly asserts reachability and cannot flake.
    function test_everyDestinationOfAFeeIsReachableInThisWorld() public {
        handler.receivePremium(0, 100_000e6);
        assertGt(handler.ghost_sentToTreasury(), 0, "a protocol fee must be able to reach the treasury");
        assertGt(handler.ghost_sentToSyndicate(), 0, "an underwriting fee must be able to reach the Syndicate");
        assertEq(handler.ghost_protocolHeld() + handler.ghost_underwritingHeld(), 0);

        handler.setRefusal(true, true);
        handler.setRefusal(false, true);
        handler.receivePremium(1, 100_000e6);
        assertGt(handler.ghost_protocolHeld(), 0, "a protocol fee must be able to wait here");
        assertGt(handler.ghost_underwritingHeld(), 0, "an underwriting fee must be able to wait here");

        handler.claimProtocol();
        handler.claimUnderwriting();
        assertEq(handler.ghost_protocolClaimed(), handler.ghost_protocolHeld());
        assertEq(handler.ghost_underwritingClaimed(), handler.ghost_underwritingHeld());

        handler.setRefusal(false, false);
        handler.setSyndicateStanding(false);
        uint256 sentBefore = handler.ghost_sentToSyndicate();
        handler.receivePremium(0, 100_000e6);
        assertEq(handler.ghost_premiumsWithNoUnderwriter(), 1, "a premium must be payable with nobody underwriting");
        assertEq(handler.ghost_sentToSyndicate(), sentBefore);

        handler.setRefusal(true, false);
        handler.nameTreasury(false);
        uint256 heldBefore = handler.ghost_protocolHeld();
        handler.receivePremium(1, 100_000e6);
        assertGt(handler.ghost_protocolHeld(), heldBefore, "with no treasury the protocol fee waits");
    }
}

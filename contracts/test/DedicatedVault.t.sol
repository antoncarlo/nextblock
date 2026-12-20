// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {DeployStack} from "../script/DeployStack.s.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {PremiumDistributor} from "../src/PremiumDistributor.sol";
import {VaultAllocator} from "../src/VaultAllocator.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {ClaimManager} from "../src/ClaimManager.sol";
import {NextBlockLens} from "../src/NextBlockLens.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

/// @title DedicatedVaultTest
/// @author Anton Carlo Santoro
/// @notice A vault is born either dedicated to one company or shared.
///
///         A shared vault behaves as vaults always have: portfolios of several
///         companies, premium from any authorised source. A dedicated vault
///         takes one company only: its portfolios are the only ones bound to
///         it, the only ones it writes a line on, and that company is the only
///         one that pays premium there and, as a consequence, the only one that
///         can claim there.
///
///         Dedicated does not mean the company decides what leaves the vault.
///         The money is the providers': the company never holds the role that
///         approves portfolios, and never curates its own vault.
///
///         Every rule below is shown by breaking it. The stack is the one the
///         deployment script builds, with one key per role.
contract DedicatedVaultTest is Test, ProtocolRoleConstants {
    /// @dev Anvil default key #0: a publicly known test key.
    uint256 internal constant ANVIL_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    DeployStack internal deploy;
    ProtocolRoles internal roles;
    ComplianceRegistry internal compliance;
    PortfolioRegistry internal portfolios;
    PremiumDistributor internal distributor;
    VaultAllocator internal allocator;
    VaultFactory internal factory;
    ClaimManager internal claims;
    NextBlockLens internal lens;
    InsuranceVault internal shared;
    InsuranceVault internal dedicated;
    MockUSDC internal usdc;

    address internal governance;
    address internal syndicate = makeAddr("syndicate");
    address internal sentinel = makeAddr("sentinel");
    address internal committee = makeAddr("committee");
    address internal allocatorKey = makeAddr("allocatorKey");
    address internal oracleNode = makeAddr("oracleNode");
    address internal company = makeAddr("company");
    address internal otherCompany = makeAddr("otherCompany");
    address internal depositor = makeAddr("premiumDepositor");
    address internal kycOperator = makeAddr("kycOperator");
    address internal lp = makeAddr("lp");

    uint256 internal constant CAPITAL = 1_000_000e6;
    uint256 internal constant COVERAGE = 2_000_000e6;
    uint256 internal constant PREMIUM = 20_000e6;
    bytes32 internal constant EVIDENCE = keccak256("loss");

    /// @dev A portfolio of the company and one of another company, both approved.
    uint256 internal ownPid;
    uint256 internal foreignPid;

    function setUp() public {
        governance = vm.addr(ANVIL_PK);
        deploy = new DeployStack();
        deploy.runWithRoles(
            ANVIL_PK,
            false,
            address(0),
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
        roles = deploy.protocolRoles();
        compliance = deploy.compliance();
        portfolios = deploy.portfolioRegistry();
        distributor = deploy.distributor();
        allocator = deploy.allocator();
        factory = deploy.factory();
        claims = deploy.claimManager();
        lens = deploy.lens();
        shared = deploy.vault();
        usdc = deploy.usdc();

        vm.startPrank(governance);
        roles.grantRole(AUTHORIZED_CEDANT_ROLE, otherCompany);
        roles.grantRole(PREMIUM_DEPOSITOR_ROLE, depositor);
        dedicated = InsuranceVault(factory.createDedicatedVault("Company Re", "nbCO", "Company Re", company, 2_000, 0));
        dedicated.setVaultAllocator(address(allocator));
        vm.stopPrank();

        vm.startPrank(kycOperator);
        compliance.setWhitelist(lp, true);
        compliance.setKycExpiry(lp, uint64(block.timestamp + 3650 days));
        vm.stopPrank();

        ownPid = _approvedPortfolio(company);
        foreignPid = _approvedPortfolio(otherCompany);
    }

    // --- How a dedicated vault is born ------------------------------------------------

    function test_aDedicatedVaultNamesItsCompanyAndHasNoSyndicate() public {
        vm.prank(governance);
        InsuranceVault v = InsuranceVault(factory.createDedicatedVault("Second", "nbSEC", "Second", company, 2_000, 50));

        assertEq(v.dedicatedCedant(), company, "names the company");
        assertEq(v.vaultManager(), address(0), "born with no syndicate");
        assertTrue(v.isAwaitingCuration());
        assertTrue(factory.isVault(address(v)), "the factory's list names it");
        assertEq(v.claimManager(), address(claims), "able to settle a claim from birth");
        assertEq(v.managementFeeBps(), 50);
    }

    function test_theDedicationEventIsEmittedByTheFactory() public {
        vm.expectEmit(false, true, false, false, address(factory));
        emit VaultFactory.DedicatedVaultCreated(address(0), company);
        vm.prank(governance);
        factory.createDedicatedVault("Second", "nbSEC", "Second", company, 2_000, 0);
    }

    function test_vaultsMadeTheOtherTwoWaysAreShared() public {
        assertEq(shared.dedicatedCedant(), address(0), "the curator's vault is shared");

        vm.prank(governance);
        InsuranceVault free = InsuranceVault(factory.createUnassignedVault("Free", "nbFREE", "Free", 2_000, 0));
        assertEq(free.dedicatedCedant(), address(0), "an unassigned vault is shared");
    }

    function testFuzz_onlyGovernanceCreatesADedicatedVault(address caller) public {
        vm.assume(caller != governance);
        vm.prank(caller);
        vm.expectRevert(
            abi.encodeWithSelector(VaultFactory.VaultFactory__UnauthorizedRole.selector, caller, OWNER_ROLE)
        );
        factory.createDedicatedVault("X", "nbX", "X", company, 2_000, 0);
    }

    function test_aSyndicateCannotCreateADedicatedVault() public {
        vm.prank(syndicate);
        vm.expectRevert(
            abi.encodeWithSelector(VaultFactory.VaultFactory__UnauthorizedRole.selector, syndicate, OWNER_ROLE)
        );
        factory.createDedicatedVault("X", "nbX", "X", company, 2_000, 0);
    }

    function test_noDedicationToNobody() public {
        vm.prank(governance);
        vm.expectRevert(VaultFactory.VaultFactory__InvalidParams.selector);
        factory.createDedicatedVault("X", "nbX", "X", address(0), 2_000, 0);
    }

    function test_noDedicationToAnAddressThatIsNotACedant() public {
        vm.prank(governance);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.VaultFactory__NotACedant.selector, lp));
        factory.createDedicatedVault("X", "nbX", "X", lp, 2_000, 0);
    }

    /// @notice Whoever cedes the risk does not approve it.
    function test_noDedicationToACompanyThatIsAlsoACurator() public {
        vm.prank(governance);
        roles.grantRole(UNDERWRITING_CURATOR_ROLE, company);

        vm.prank(governance);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.VaultFactory__CedantIsCurator.selector, company));
        factory.createDedicatedVault("X", "nbX", "X", company, 2_000, 0);
    }

    // --- Only its portfolios are bound to it ------------------------------------------

    function test_theCompanysPortfolioIsBoundToItsVault() public {
        vm.prank(governance);
        distributor.setPortfolioVault(ownPid, address(dedicated));
        assertEq(distributor.portfolioVault(ownPid), address(dedicated));
    }

    /// @notice Not even governance binds another company's portfolio there.
    function test_anotherCompanysPortfolioIsNotBoundToADedicatedVault() public {
        vm.prank(governance);
        vm.expectRevert(
            abi.encodeWithSelector(
                PremiumDistributor.PremiumDistributor__NotDedicatedCedant.selector,
                foreignPid,
                address(dedicated),
                otherCompany
            )
        );
        distributor.setPortfolioVault(foreignPid, address(dedicated));
        assertEq(distributor.portfolioVault(foreignPid), address(0));
    }

    /// @notice A syndicate assigned to the vault later is bound by the same rule.
    function test_theSyndicateOfADedicatedVaultCannotBindAForeignPortfolio() public {
        vm.prank(governance);
        dedicated.assignSyndicate(syndicate);

        vm.prank(syndicate);
        vm.expectRevert(
            abi.encodeWithSelector(
                PremiumDistributor.PremiumDistributor__NotDedicatedCedant.selector,
                foreignPid,
                address(dedicated),
                otherCompany
            )
        );
        distributor.setPortfolioVault(foreignPid, address(dedicated));

        vm.prank(syndicate);
        distributor.setPortfolioVault(ownPid, address(dedicated));
        assertEq(distributor.portfolioVault(ownPid), address(dedicated));
    }

    // --- Only on its portfolios a line is written -------------------------------------

    /// @notice The second barrier: a line does not need the premium route, so the
    ///         vault refuses a foreign portfolio by itself.
    function test_noLineOnAnotherCompanysPortfolio() public {
        _fund(dedicated, CAPITAL);

        vm.prank(allocatorKey);
        uint256 proposal = allocator.proposeAllocation(address(dedicated), foreignPid, 100_000e6);
        vm.prank(allocatorKey);
        vm.expectRevert(
            abi.encodeWithSelector(InsuranceVault.InsuranceVault__NotDedicatedCedant.selector, foreignPid, otherCompany)
        );
        allocator.executeAllocation(proposal);

        assertEq(dedicated.portfolioAllocation(foreignPid), 0);
        assertFalse(dedicated.underwrites(foreignPid), "never on risk for it");
    }

    function test_aLineIsWrittenOnTheCompanysPortfolio() public {
        _fund(dedicated, CAPITAL);
        _line(dedicated, ownPid, 100_000e6);
        assertEq(dedicated.portfolioAllocation(ownPid), 100_000e6);
        assertTrue(dedicated.underwrites(ownPid));
    }

    // --- Only the company pays premium there ------------------------------------------

    function test_theCompanyPaysPremiumIntoItsVault() public {
        _dedicatedLine(100_000e6);
        _pay(company, ownPid, PREMIUM);
        assertEq(distributor.getPremiumAccounting(ownPid).gross, PREMIUM);
        assertGt(dedicated.portfolioPremium(ownPid), 0, "the providers' share reached the vault");
    }

    function test_anotherCedantCannotPayPremiumIntoADedicatedVault() public {
        _dedicatedLine(100_000e6);
        _expectNotPayer(otherCompany);
    }

    /// @notice The depositor role opens every shared vault and no dedicated one.
    function test_aPremiumDepositorCannotPayIntoADedicatedVault() public {
        _dedicatedLine(100_000e6);
        _expectNotPayer(depositor);
    }

    function testFuzz_onlyTheCompanyPaysIntoItsVault(address payer) public {
        vm.assume(payer != company && payer != address(0));
        _dedicatedLine(100_000e6);
        // The role is given on purpose: the refusal must come from the dedication.
        vm.prank(governance);
        roles.grantRole(PREMIUM_DEPOSITOR_ROLE, payer);
        _expectNotPayer(payer);
    }

    // --- Only the company claims there ------------------------------------------------

    /// @notice Shown, not assumed: another company finds no way to a claim on a
    ///         dedicated vault. Its own portfolio was never underwritten there,
    ///         and the company's portfolio is not its own.
    function test_anotherCompanyCannotClaimOnADedicatedVault() public {
        _dedicatedLine(500_000e6);
        vm.startPrank(syndicate);
        portfolios.activatePortfolio(ownPid);
        portfolios.activatePortfolio(foreignPid);
        vm.stopPrank();
        uint64 lossTime = uint64(block.timestamp);

        vm.prank(otherCompany);
        vm.expectRevert(
            abi.encodeWithSelector(
                ClaimManager.ClaimManager__VaultDoesNotUnderwrite.selector, address(dedicated), foreignPid
            )
        );
        claims.submitClaim(
            address(dedicated), foreignPid, 1e6, ClaimManager.ClaimType.NON_PARAMETRIC, EVIDENCE, lossTime
        );

        vm.prank(otherCompany);
        vm.expectRevert(
            abi.encodeWithSelector(ClaimManager.ClaimManager__NotPortfolioCedant.selector, ownPid, otherCompany)
        );
        claims.submitClaim(address(dedicated), ownPid, 1e6, ClaimManager.ClaimType.NON_PARAMETRIC, EVIDENCE, lossTime);

        vm.prank(company);
        uint256 claimId = claims.submitClaim(
            address(dedicated), ownPid, 1e6, ClaimManager.ClaimType.NON_PARAMETRIC, EVIDENCE, lossTime
        );
        assertEq(claims.getClaim(claimId).claimant, company);
    }

    // --- The company never decides for the providers ----------------------------------

    /// @notice A company given the curator role after the vault was created
    ///         could approve its own portfolios: the vault writes no line while
    ///         it holds it.
    function test_noNewLineWhileTheCompanyIsAlsoACurator() public {
        _fund(dedicated, CAPITAL);
        vm.prank(governance);
        roles.grantRole(UNDERWRITING_CURATOR_ROLE, company);

        vm.prank(allocatorKey);
        uint256 proposal = allocator.proposeAllocation(address(dedicated), ownPid, 100_000e6);
        vm.prank(allocatorKey);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__CedantIsCurator.selector, company));
        allocator.executeAllocation(proposal);

        // The role taken back, the same proposal goes through.
        vm.prank(governance);
        roles.revokeRole(UNDERWRITING_CURATOR_ROLE, company);
        vm.prank(allocatorKey);
        allocator.executeAllocation(proposal);
        assertEq(dedicated.portfolioAllocation(ownPid), 100_000e6);
    }

    /// @notice The underwriting fee on its own premium would come straight back.
    function test_theCompanyNeverCuratesItsOwnVault() public {
        vm.prank(governance);
        roles.grantRole(UNDERWRITING_CURATOR_ROLE, company);

        vm.prank(governance);
        vm.expectRevert(abi.encodeWithSelector(InsuranceVault.InsuranceVault__CedantIsCurator.selector, company));
        dedicated.assignSyndicate(company);
        assertEq(dedicated.vaultManager(), address(0));
    }

    function test_aDedicatedVaultMayBeGivenAnIndependentSyndicate() public {
        vm.prank(governance);
        dedicated.assignSyndicate(syndicate);
        assertEq(dedicated.vaultManager(), syndicate);
        assertEq(dedicated.dedicatedCedant(), company, "still the company's");
    }

    // --- The dedication never changes -------------------------------------------------

    /// @notice There is no function that writes it. The names somebody might try
    ///         are refused by every key, governance included.
    function test_theDedicationCannotBeChanged() public {
        bytes[4] memory attempts = [
            abi.encodeWithSignature("setDedicatedCedant(address)", otherCompany),
            abi.encodeWithSignature("setCedant(address)", otherCompany),
            abi.encodeWithSignature("dedicate(address)", otherCompany),
            abi.encodeWithSignature("assignCedant(address)", otherCompany)
        ];
        address[3] memory keys = [governance, company, syndicate];
        for (uint256 k = 0; k < keys.length; k++) {
            for (uint256 i = 0; i < attempts.length; i++) {
                vm.prank(keys[k]);
                (bool ok,) = address(dedicated).call(attempts[i]);
                assertFalse(ok, "no such door");
            }
        }
        assertEq(dedicated.dedicatedCedant(), company);

        // A shared vault cannot be turned into a dedicated one either.
        vm.prank(governance);
        (bool turned,) = address(shared).call(abi.encodeWithSignature("setDedicatedCedant(address)", company));
        assertFalse(turned);
        assertEq(shared.dedicatedCedant(), address(0));
    }

    // --- Concentration limits ---------------------------------------------------------

    /// @notice A dedicated vault is concentrated on its company by construction,
    ///         so the two percentage limits do not apply to it. The same line on
    ///         a shared vault is refused.
    function test_thePercentageLimitsAreLeftOutOnADedicatedVaultOnly() public {
        _fund(dedicated, CAPITAL);
        _fund(shared, CAPITAL);
        uint256 amount = 700_000e6; // 87.5% of an investable base of 800,000

        _line(dedicated, ownPid, amount);
        assertEq(dedicated.portfolioAllocation(ownPid), amount);
        assertFalse(allocator.isInPassiveBreach(address(dedicated), ownPid), "no percentage limit to breach");

        uint256 limit = allocator.investableBase(address(shared)) * allocator.maxPortfolioConcentrationBps() / 10_000;
        vm.prank(allocatorKey);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultAllocator.VaultAllocator__PortfolioConcentrationExceeded.selector, ownPid, amount, limit
            )
        );
        allocator.proposeAllocation(address(shared), ownPid, amount);
    }

    /// @notice What protects the providers on a dedicated vault are the absolute
    ///         ceilings: all of them still apply.
    function test_theAbsoluteCeilingsStillBindADedicatedVault() public {
        _fund(dedicated, CAPITAL);

        vm.prank(governance);
        allocator.setAbsoluteExposureCaps(300_000e6, 0);
        vm.prank(allocatorKey);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultAllocator.VaultAllocator__PortfolioExposureCapExceeded.selector, ownPid, 300_000e6 + 1, 300_000e6
            )
        );
        allocator.proposeAllocation(address(dedicated), ownPid, 300_000e6 + 1);
        _line(dedicated, ownPid, 300_000e6);

        // The cedant ceiling counts what every vault holds on the company.
        uint256 secondPid = _approvedPortfolio(company);
        vm.prank(governance);
        allocator.setAbsoluteExposureCaps(300_000e6, 400_000e6);
        vm.prank(allocatorKey);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultAllocator.VaultAllocator__CedantExposureCapExceeded.selector, company, 400_000e6 + 1, 400_000e6
            )
        );
        allocator.proposeAllocation(address(dedicated), secondPid, 100_000e6 + 1);
        _line(dedicated, secondPid, 100_000e6);
    }

    function testFuzz_aDedicatedVaultWritesAnyLineItsCapacityAllows(uint256 amount) public {
        _fund(dedicated, CAPITAL);
        uint256 capacity = dedicated.underwritingCapacity();
        amount = bound(amount, 1, capacity);

        _line(dedicated, ownPid, amount);
        assertEq(dedicated.portfolioAllocation(ownPid), amount);
        assertEq(dedicated.underwritingCapacity(), capacity - amount, "the view said what the vault would do");
    }

    // --- A shared vault behaves as before ---------------------------------------------

    function test_aSharedVaultTakesSeveralCompaniesAndAnyAuthorisedPayer() public {
        _fund(shared, CAPITAL);
        vm.startPrank(syndicate);
        distributor.setPortfolioVault(ownPid, address(shared));
        distributor.setPortfolioVault(foreignPid, address(shared));
        vm.stopPrank();
        _line(shared, ownPid, 100_000e6);
        _line(shared, foreignPid, 100_000e6);

        // The depositor pays for one company, another cedant for the other's portfolio.
        _pay(depositor, ownPid, PREMIUM);
        _pay(company, foreignPid, PREMIUM);
        assertEq(distributor.getPremiumAccounting(ownPid).gross, PREMIUM);
        assertEq(distributor.getPremiumAccounting(foreignPid).gross, PREMIUM);

        // The percentage limits hold: 40% of the base per portfolio.
        uint256 limit = allocator.investableBase(address(shared)) * 4_000 / 10_000;
        vm.prank(allocatorKey);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultAllocator.VaultAllocator__PortfolioConcentrationExceeded.selector, ownPid, limit + 1, limit
            )
        );
        allocator.proposeAllocation(address(shared), ownPid, limit + 1 - 100_000e6);
    }

    // --- From one end to the other ----------------------------------------------------

    /// @notice Creation, binding, capital, a line past 60%, premium, a claim paid:
    ///         each step by the key that owns it.
    function test_fromCreationToAPaidClaim() public {
        vm.prank(governance);
        InsuranceVault v = InsuranceVault(factory.createDedicatedVault("E2E", "nbE2E", "E2E", company, 2_000, 0));
        vm.prank(governance);
        v.setVaultAllocator(address(allocator));
        uint256 pid = _approvedPortfolio(company);
        vm.prank(governance);
        distributor.setPortfolioVault(pid, address(v));

        _fund(v, CAPITAL);
        uint256 lineAmount = 600_000e6; // 75% of the investable base
        _line(v, pid, lineAmount);
        vm.prank(syndicate);
        portfolios.activatePortfolio(pid);

        (uint256 lpQuota,,) = distributor.previewSplit(PREMIUM);
        (uint256 forVault,,,) = distributor.previewPortfolioSplit(pid, PREMIUM);
        assertGt(forVault, lpQuota, "no syndicate, no underwriting fee");
        _pay(company, pid, PREMIUM);
        assertEq(v.portfolioPremium(pid), forVault);

        uint256 loss = 250_000e6;
        vm.prank(governance);
        claims.setParametricEligible(pid, true);
        uint64 lossTime = uint64(block.timestamp);
        vm.prank(company);
        uint256 claimId =
            claims.submitClaim(address(v), pid, loss, ClaimManager.ClaimType.PARAMETRIC, EVIDENCE, lossTime);
        vm.warp(block.timestamp + claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
        vm.prank(committee);
        claims.approveClaim(claimId, loss);

        uint256 before = usdc.balanceOf(company);
        claims.executeClaim(claimId);
        // The stack charges the claims fee: 0.3% of the claim goes to the treasury, out of the company's payment.
        assertEq(usdc.balanceOf(company) - before, loss - (loss * 30 + 9_999) / 10_000, "the company is paid its claim");
        assertEq(v.portfolioAllocation(pid), lineAmount - loss, "the claim consumed the line");
    }

    // --- The read model ---------------------------------------------------------------

    function test_theLensSaysWhoAVaultIsDedicatedTo() public view {
        assertEq(lens.dedicatedCedantOf(address(dedicated)), company);
        assertEq(lens.dedicatedCedantOf(address(shared)), address(0));
        assertEq(lens.dedicatedCedantOf(address(0)), address(0));
        assertEq(lens.dedicatedCedantOf(lp), address(0), "an address with no code");
        // A contract that does not know the question is answered as shared.
        assertEq(lens.dedicatedCedantOf(address(usdc)), address(0));
    }

    // --- Helpers ----------------------------------------------------------------------

    function _approvedPortfolio(address cedant) internal returns (uint256 id) {
        vm.prank(cedant);
        id = portfolios.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "EU Property CAT",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Property CAT",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: COVERAGE,
                cededPremium: PREMIUM,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(block.timestamp + 365 days)
            })
        );
        vm.startPrank(syndicate);
        portfolios.startReview(id);
        portfolios.approvePortfolio(id, 6_500);
        vm.stopPrank();
    }

    function _fund(InsuranceVault v, uint256 amount) internal {
        usdc.mint(lp, amount);
        vm.startPrank(lp);
        usdc.approve(address(v), amount);
        v.deposit(amount, lp);
        vm.stopPrank();
    }

    function _line(InsuranceVault v, uint256 pid, uint256 amount) internal {
        vm.startPrank(allocatorKey);
        uint256 proposal = allocator.proposeAllocation(address(v), pid, amount);
        allocator.executeAllocation(proposal);
        vm.stopPrank();
    }

    /// @dev The company's portfolio bound to its vault, capital in, a line written.
    function _dedicatedLine(uint256 amount) internal {
        vm.prank(governance);
        distributor.setPortfolioVault(ownPid, address(dedicated));
        _fund(dedicated, CAPITAL);
        _line(dedicated, ownPid, amount);
    }

    function _pay(address payer, uint256 pid, uint256 amount) internal {
        usdc.mint(payer, amount);
        vm.startPrank(payer);
        usdc.approve(address(distributor), amount);
        distributor.receivePremium(pid, amount);
        vm.stopPrank();
    }

    function _expectNotPayer(address payer) internal {
        usdc.mint(payer, PREMIUM);
        vm.startPrank(payer);
        usdc.approve(address(distributor), PREMIUM);
        vm.expectRevert(
            abi.encodeWithSelector(
                PremiumDistributor.PremiumDistributor__NotDedicatedPayer.selector, payer, address(dedicated)
            )
        );
        distributor.receivePremium(ownPid, PREMIUM);
        vm.stopPrank();
        assertEq(distributor.getPremiumAccounting(ownPid).gross, 0, "nothing was taken");
    }
}

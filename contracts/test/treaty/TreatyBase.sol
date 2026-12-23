// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {VaultAllocator} from "../../src/VaultAllocator.sol";
import {ClaimManager} from "../../src/ClaimManager.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {PortfolioRegistry} from "../../src/PortfolioRegistry.sol";
import {PremiumDistributor} from "../../src/PremiumDistributor.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {StrategyVault} from "../../src/strategy/StrategyVault.sol";
import {CapitalTerms} from "../../src/treaty/CapitalTerms.sol";
import {TreatyDesk} from "../../src/treaty/TreatyDesk.sol";
import {StrategyBase} from "../strategy/StrategyVault.t.sol";

/// @title TreatyBase
/// @author Anton Carlo Santoro
/// @notice The real stack with a treaty desk: companies with their dedicated vaults, the
///         allocator that writes the lines, and strategies whose capital has terms.
abstract contract TreatyBase is StrategyBase {
    PortfolioRegistry internal portfolios;
    ClaimManager internal claims;
    VaultAllocator internal allocator;
    TreatyDesk internal desk;
    PremiumDistributor internal distributor;

    address internal cedant = makeAddr("cedant");
    address internal committee = makeAddr("committee");
    address internal lp3 = makeAddr("lp3");

    uint256 internal constant M = 1_000_000e6;
    uint256 internal constant YEAR = 365 days;

    function setUp() public virtual override {
        super.setUp();
        vm.warp(1_800_000_000);
        portfolios = PortfolioRegistry(vaultFactory.portfolioRegistry());
        claims = ClaimManager(vaultFactory.claimManagerAddr());
        vm.startPrank(admin);
        allocator = new VaultAllocator(address(roles), address(portfolios), address(0));
        desk = new TreatyDesk(address(vaultFactory), address(portfolios), address(allocator));
        allocator.setTreatyDesk(address(desk));
        compliance.setApprovedVenue(address(desk), true);
        distributor = new PremiumDistributor(address(usdc), address(roles), address(portfolios));
        distributor.setVaultFactory(address(vaultFactory));
        roles.grantRole(roles.PREMIUM_DEPOSITOR_ROLE(), address(distributor));
        roles.grantRole(roles.AUTHORIZED_CEDANT_ROLE(), cedant);
        roles.grantRole(roles.CLAIMS_COMMITTEE_ROLE(), committee);
        claims.claimReceipt().setAuthorizedMinter(address(claims), true);
        _kyc(lp1);
        _kyc(lp2);
        _kyc(lp3);
        _kyc(treasury);
        vm.stopPrank();
    }

    /// @dev A vault dedicated to the company, under the allocator, with its queue.
    function _treatyVault() internal returns (InsuranceVault v, RedemptionQueue q) {
        vm.startPrank(admin);
        v = InsuranceVault(vaultFactory.createDedicatedVault("Treaty", "nbRV-T", "Treaty", cedant, 1_000, 0));
        v.setVaultAllocator(address(allocator));
        q = _bindQueue(address(v));
        vm.stopPrank();
    }

    /// @dev An approved portfolio of the company.
    function _portfolio(uint256 cover, uint64 inception, uint64 expiry) internal returns (uint256 pid) {
        vm.prank(cedant);
        pid = portfolios.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "Surety 2027",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Surety",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: cover,
                cededPremium: cover / 10,
                inceptionTime: inception,
                expiryTime: expiry
            })
        );
        vm.startPrank(admin);
        portfolios.startReview(pid);
        portfolios.approvePortfolio(pid, 500);
        portfolios.activatePortfolio(pid);
        claims.setParametricEligible(pid, true);
        vm.stopPrank();
    }

    /// @dev Opens the treaty: cover of one year from `startsIn` seconds from now.
    function _open(InsuranceVault v, uint256 target, uint64 startsIn) internal returns (uint256 id, uint256 pid) {
        uint64 inception = uint64(block.timestamp) + startsIn;
        pid = _portfolio(target, inception, inception + uint64(YEAR));
        vm.prank(syndicate);
        id = desk.open(address(v), pid, target, inception);
    }

    function _commit(InsuranceVault v, address who, uint256 assets) internal {
        usdc.mint(who, assets);
        vm.startPrank(who);
        usdc.approve(address(desk), assets);
        desk.commit(address(v), assets);
        vm.stopPrank();
    }

    /// @dev Writes the line through the allocator, as the allocator bot does.
    function _write(InsuranceVault v, uint256 pid, uint256 amount) internal {
        vm.startPrank(keeper);
        allocator.executeAllocation(allocator.proposeAllocation(address(v), pid, amount));
        vm.stopPrank();
    }

    function _releaseLine(InsuranceVault v, uint256 pid) internal {
        vm.startPrank(keeper);
        allocator.executeAllocation(allocator.proposeDeallocation(address(v), pid, v.portfolioAllocation(pid)));
        vm.stopPrank();
    }

    function _file(InsuranceVault v, uint256 pid, uint256 amount) internal returns (uint256 id) {
        vm.prank(cedant);
        id = claims.submitClaim(
            address(v), pid, amount, ClaimManager.ClaimType.PARAMETRIC, keccak256("loss"), uint64(block.timestamp)
        );
    }

    function _approve(uint256 id, uint256 amount) internal {
        vm.warp(block.timestamp + claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
        vm.prank(committee);
        claims.approveClaim(id, amount);
    }

    function _settleQueue(RedemptionQueue q) internal {
        vm.warp(block.timestamp + EPOCH + 1);
        vm.prank(keeper);
        q.settleEpoch();
    }

    /// @dev A strategy of 100 million at most, 80% in one vault, a fifth in cash, no fees.
    function _strategyWithTerms(uint256 softCap) internal returns (StrategyVault s, CapitalTerms terms) {
        StrategyVault.Mandate memory m = _mandate();
        m.maxWeightBps = 8_000;
        m.managementFeeBps = 0;
        m.performanceFeeBps = 0;
        m.softCap = softCap;
        m.hardCap = 100 * M;
        vm.prank(syndicate);
        s = StrategyVault(factory.createStrategy("Treaty Strategy", "nbST-T", treasury, m));
        terms = new CapitalTerms(address(s), address(desk));
        vm.startPrank(admin);
        _kyc(address(s));
        _bindQueue(address(s));
        compliance.setApprovedVenue(address(terms), true);
        s.bindTreaties(address(desk), address(terms));
        vm.stopPrank();
        _publish(s);
    }

    function _invest(CapitalTerms terms, address who, uint256 assets, uint8 term) internal returns (uint256 id) {
        usdc.mint(who, assets);
        vm.startPrank(who);
        usdc.approve(address(terms), assets);
        id = terms.deposit(assets, term);
        vm.stopPrank();
    }

    function _worth(CapitalTerms terms, uint256 id) internal returns (uint256 worth) {
        (worth,,) = terms.refresh(id);
    }

    /// @dev USDC the strategy earns from outside, in the price after a week.
    function _earn(StrategyVault s, uint256 amount) internal {
        usdc.mint(address(s), amount);
        s.harvest();
        vm.warp(block.timestamp + s.PROFIT_UNLOCK_PERIOD());
    }
}

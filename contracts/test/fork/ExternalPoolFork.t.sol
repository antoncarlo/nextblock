// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {Test} from "forge-std/Test.sol";

import {ComplianceRegistry} from "../../src/ComplianceRegistry.sol";
import {ProtocolRoles} from "../../src/ProtocolRoles.sol";
import {PremiumDistributor} from "../../src/PremiumDistributor.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {ShareTimeLedger} from "../../src/ShareTimeLedger.sol";
import {ClaimReceipt} from "../../src/ClaimReceipt.sol";
import {AIAssessor} from "../../src/AIAssessor.sol";
import {ClaimManager} from "../../src/ClaimManager.sol";
import {PortfolioRegistry} from "../../src/PortfolioRegistry.sol";
import {VaultDeployer} from "../../src/VaultDeployer.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {ExternalPoolDeployer} from "../../src/external/ExternalPoolDeployer.sol";
import {ExternalPoolVault} from "../../src/external/ExternalPoolVault.sol";
import {PoolListing} from "../../src/external/PoolListing.sol";

/// @title ExternalPoolForkTest
/// @author Anton Carlo Santoro
/// @notice Lists a pool that really runs on Base Mainnet and takes real USDC
///         through it and back: proposal, assessment, listing, deposit, order,
///         time, exit through the queue.
/// @dev The pool is a lending vault, NOT a reinsurance one: on the day this was
///      written no reinsurance pool on Base was an open ERC-4626 vault in USDC.
///      It proves the standard path, not a partnership.
///
///      Self-skips without an endpoint. To run:
///        BASE_MAINNET_RPC_URL=https://mainnet.base.org \
///          forge test --match-path "test/fork/ExternalPoolFork*" -vv
contract ExternalPoolForkTest is Test {
    /// @dev Circle's USDC on Base: https://developers.circle.com/stablecoins/usdc-contract-addresses
    address internal constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    /// @dev "Steakhouse USDC", read on-chain on 2026-12-16 (asset, name, totalAssets).
    address internal constant POOL = 0xbeeF010f9cb27031ad51e3333f9aF9C6B1228183;

    address internal admin = makeAddr("admin");
    address internal curator = makeAddr("curator");
    address internal partner = makeAddr("partner");
    address internal keeper = makeAddr("keeper");
    address internal lp = makeAddr("lp");

    ComplianceRegistry internal compliance;
    PoolListing internal listing;
    ExternalPoolVault internal vault;
    RedemptionQueue internal queue;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_MAINNET_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        assertEq(block.chainid, 8453);

        vm.startPrank(admin);
        ProtocolRoles roles = new ProtocolRoles(admin);
        compliance = new ComplianceRegistry(address(roles));
        address portfolios = address(new PortfolioRegistry(address(roles)));
        address ledger = address(new ShareTimeLedger());
        address claims = address(
            new ClaimManager(
                address(roles),
                portfolios,
                address(new AIAssessor(address(roles))),
                address(new ClaimReceipt(address(roles)))
            )
        );
        VaultFactory factory = new VaultFactory(
            USDC, address(roles), address(compliance), portfolios, address(new VaultDeployer()), claims, ledger
        );
        roles.grantRole(roles.KYC_OPERATOR_ROLE(), admin);
        roles.grantRole(roles.UNDERWRITING_CURATOR_ROLE(), curator);
        roles.grantRole(roles.ALLOCATOR_ROLE(), keeper);
        _kyc(partner);
        _kyc(lp);
        listing = new PoolListing(
            address(roles),
            USDC,
            address(compliance),
            ledger,
            address(factory),
            address(new PremiumDistributor(USDC, address(roles), portfolios)),
            address(new ExternalPoolDeployer())
        );
        vm.stopPrank();

        vm.prank(partner);
        uint256 id = listing.propose(POOL, keccak256("documents"));
        vm.prank(curator);
        listing.assess(id, keccak256("assessment"));
        vm.startPrank(admin);
        vault = ExternalPoolVault(
            listing.list(
                id,
                "NextBlock External Pool",
                "nbXP-F",
                0,
                ExternalPoolVault.Limits({
                    cap: 5_000_000e6, bufferBps: 1000, maxYearlyGrowthBps: 3000, maxDropBps: 100, toleranceBps: 10
                })
            )
        );
        queue = new RedemptionQueue(address(roles), address(vault), 7 days);
        compliance.setApprovedVenue(address(queue), true);
        compliance.setExitQueue(address(vault), address(queue));
        vm.stopPrank();
    }

    function _kyc(address who) internal {
        compliance.setWhitelist(who, true);
        compliance.setKycExpiry(who, uint64(block.timestamp + 365 days));
    }

    function test_Fork_realUsdc_goesThroughARealPool_andComesBack() public {
        uint256 amount = 100_000e6;
        deal(USDC, lp, amount);
        vm.startPrank(lp);
        IERC20(USDC).approve(address(vault), amount);
        uint256 shares = vault.deposit(amount, lp);
        vm.stopPrank();

        vm.prank(keeper);
        uint256 received = vault.invest(90_000e6);
        assertEq(IERC4626(POOL).balanceOf(address(vault)), received);
        assertApproxEqAbs(vault.totalAssets(), amount, 2, "the order moved no price");

        // The pool earns by itself: its own accounting, its own borrowers.
        vm.warp(block.timestamp + 7 days);
        uint256 worth = vault.totalAssets();
        assertGt(worth, amount, "a week of real interest");
        assertFalse(vault.exitsHeld(), "and within the allowed growth");

        vm.startPrank(lp);
        vault.approve(address(queue), shares);
        queue.requestRedemption(shares);
        vm.stopPrank();
        vault.fundQueue();
        vm.prank(keeper);
        queue.settleEpoch();
        vm.prank(lp);
        (uint256 paid,) = queue.claim(0);
        assertApproxEqAbs(paid, worth, 3);
        assertEq(IERC20(USDC).balanceOf(lp), paid);
        emit log_named_decimal_uint("paid back, USDC", paid, 6);
    }
}

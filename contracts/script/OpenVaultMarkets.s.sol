// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {LendingMarket} from "../src/lending/LendingMarket.sol";
import {LendingMarketFactory} from "../src/lending/LendingMarketFactory.sol";
import {LendingSupplyVault} from "../src/lending/LendingSupplyVault.sol";

/// @title OpenVaultMarkets
/// @author Anton Carlo Santoro
/// @notice Opens one lending market for every vault that has none: each vault its own
///         market, its own price and its own losses. Every market gets the supply vault
///         through which the other vaults may lend in it. Run it again when new vaults are
///         created: the vaults that already have a market are left as they are.
///
///         It does not choose where each vault lends its free cash: that is governance's
///         call, with `InsuranceVault.setIdleVenue`, one market at a time per vault.
///         A market lends only once its vault has a fresh attested NAV.
///
///         DEPLOYMENT_RECORD=deployments/84532-sim.json FEE_RECIPIENT=0x... PRIVATE_KEY=... \
///           forge script script/OpenVaultMarkets.s.sol --rpc-url base_sepolia --broadcast --slow
contract OpenVaultMarkets is Script, ProtocolRoleConstants {
    /// @notice Neither Base Sepolia nor a local node.
    error OpenVaultMarkets__UnexpectedChain(uint256 chainId);
    /// @notice The deployer lacks OWNER_ROLE, needed to approve the markets and borrow two roles.
    error OpenVaultMarkets__NotOwner(address deployer);

    /// @notice Borrow up to 70%, liquidation above 80%, 5% to the liquidator, 10% protocol fee.
    uint256 public constant LLTV_BPS = 7_000;
    uint256 public constant LIQ_LTV_BPS = 8_000;
    uint256 public constant LIQ_INCENTIVE_BPS = 500;
    uint256 public constant PROTOCOL_FEE_BPS = 1_000;
    /// @notice The same rate curve as the first market.
    uint256 public constant SLOPE_PER_SECOND_WAD = 1e10;
    /// @notice Eligibility given to the supply vaults.
    uint64 public constant ELIGIBLE_FOR = 3650 days;

    address[] public markets;
    address[] public supplyVaults;

    /// @dev CLI entrypoint.
    function run() external {
        string memory book = vm.readFile(vm.envString("DEPLOYMENT_RECORD"));
        runWithConfig(
            vm.envUint("PRIVATE_KEY"),
            LendingMarketFactory(vm.parseJsonAddress(book, ".lendingFactory")),
            VaultFactory(vm.parseJsonAddress(book, ".vaultFactory")),
            vm.envAddress("FEE_RECIPIENT")
        );
    }

    /// @notice Opens the missing markets.
    /// @param pk Deployer key, holding OWNER_ROLE
    /// @param lending The generation's market factory
    /// @param vaults The generation's vault factory
    /// @param feeRecipient Who receives the protocol fee of the markets
    function runWithConfig(uint256 pk, LendingMarketFactory lending, VaultFactory vaults, address feeRecipient) public {
        if (block.chainid != 84532 && block.chainid != 31337) {
            revert OpenVaultMarkets__UnexpectedChain(block.chainid);
        }
        address deployer = vm.addr(pk);
        ProtocolRoles roles = lending.protocolRoles();
        if (!roles.hasRole(OWNER_ROLE, deployer)) revert OpenVaultMarkets__NotOwner(deployer);
        bool hadCurator = roles.hasRole(UNDERWRITING_CURATOR_ROLE, deployer);
        bool hadKyc = roles.hasRole(KYC_OPERATOR_ROLE, deployer);

        vm.startBroadcast(pk);
        if (!hadCurator) roles.grantRole(UNDERWRITING_CURATOR_ROLE, deployer);
        if (!hadKyc) roles.grantRole(KYC_OPERATOR_ROLE, deployer);
        address[] memory all = vaults.getVaults();
        for (uint256 i = 0; i < all.length; i++) {
            if (!hasMarket(lending, all[i])) _open(lending, vaults, all[i], feeRecipient);
        }
        if (!hadCurator) roles.revokeRole(UNDERWRITING_CURATOR_ROLE, deployer);
        if (!hadKyc) roles.revokeRole(KYC_OPERATOR_ROLE, deployer);
        vm.stopBroadcast();
        console2.log("vaults:", all.length, "markets opened now:", markets.length);
    }

    /// @notice Whether `vault` is the collateral of a market already.
    /// @param lending The market factory
    /// @param vault The vault
    /// @return True when it is
    function hasMarket(LendingMarketFactory lending, address vault) public view returns (bool) {
        address[] memory all = lending.getMarkets();
        for (uint256 i = 0; i < all.length; i++) {
            if (address(LendingMarket(all[i]).collateralToken()) == vault) return true;
        }
        return false;
    }

    function _open(LendingMarketFactory lending, VaultFactory vaults, address vault, address feeRecipient) internal {
        address market = lending.createMarket(
            LendingMarketFactory.CreateParams({
                collateralVault: vault,
                lltvBps: LLTV_BPS,
                liqLtvBps: LIQ_LTV_BPS,
                liqIncentiveBps: LIQ_INCENTIVE_BPS,
                protocolFeeBps: PROTOCOL_FEE_BPS,
                supplyCap: 0,
                borrowCap: 0,
                feeRecipient: feeRecipient,
                baseRatePerSecondWad: 0,
                slopePerSecondWad: SLOPE_PER_SECOND_WAD
            })
        );
        ComplianceRegistry compliance = ComplianceRegistry(lending.compliance());
        compliance.setApprovedVenue(market, true);
        ShareTimeLedger(vaults.shareLedger()).syncHolder(vault, market);
        LendingSupplyVault supply = new LendingSupplyVault(LendingMarket(market), address(vaults));
        compliance.setWhitelist(address(supply), true);
        compliance.setKycExpiry(address(supply), uint64(block.timestamp + ELIGIBLE_FOR));
        markets.push(market);
        supplyVaults.push(address(supply));
        console2.log("vault:", vault);
        console2.log("  market:      ", market);
        console2.log("  supply vault:", address(supply));
    }
}

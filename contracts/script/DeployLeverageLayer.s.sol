// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {LendingMarket} from "../src/lending/LendingMarket.sol";
import {LendingSupplyVault} from "../src/lending/LendingSupplyVault.sol";
import {BondReserve} from "../src/lending/BondReserve.sol";
import {MultiplyVault} from "../src/leverage/MultiplyVault.sol";

/// @title DeployLeverageLayer
/// @author Anton Carlo Santoro
/// @notice Adds to a generation that already has its lending market: the supply vault
///         through which the vaults lend their free cash in the market, the Multiply
///         2x position on the market's collateral vault, their eligibility, and the
///         venue for free cash on every vault of the factory (25% of the free capital),
///         the collateral vault excepted, since it may not lend against its own shares.
///         With a custodian it also opens the book of the government bonds bought with
///         the USDC of the market nobody borrows.
///
///         Eligibility is the KYC operator's: the deployer, which holds OWNER_ROLE on a
///         staging or simulation generation, borrows the role for the script and gives
///         it back, as DeployLendingLayer does with the curator's. Vaults created later
///         get their venue from whoever creates them.
///
///         DEPLOYMENT_RECORD=deployments/84532-sim.json BOND_CUSTODIAN=0x... PRIVATE_KEY=... \
///           forge script script/DeployLeverageLayer.s.sol --rpc-url base_sepolia --broadcast --slow
contract DeployLeverageLayer is Script, ProtocolRoleConstants {
    /// @notice Neither Base Sepolia nor a local node.
    error DeployLeverageLayer__UnexpectedChain(uint256 chainId);
    /// @notice The deployer lacks OWNER_ROLE, needed to set venues and borrow the KYC role.
    error DeployLeverageLayer__NotOwner(address deployer);

    /// @notice Most of the free capital each vault may lend: the rest stays as cash.
    uint256 public constant IDLE_MAX_BPS = 2_500;
    /// @notice Multiply 2x: built to 50% loan-to-value, brought back above 60%.
    uint256 public constant TARGET_LTV_BPS = 5_000;
    uint256 public constant MAX_LTV_BPS = 6_000;
    /// @notice Eligibility given to the two contracts.
    uint64 public constant ELIGIBLE_FOR = 3650 days;

    LendingSupplyVault public supplyVault;
    MultiplyVault public multiply;
    BondReserve public reserve;

    /// @dev CLI entrypoint.
    function run() external {
        string memory path = vm.envString("DEPLOYMENT_RECORD");
        string memory book = vm.readFile(path);
        runWithConfig(
            vm.envUint("PRIVATE_KEY"),
            LendingMarket(vm.parseJsonAddress(book, ".lendingMarket")),
            VaultFactory(vm.parseJsonAddress(book, ".vaultFactory")),
            vm.envAddress("BOND_CUSTODIAN")
        );
        vm.writeJson(vm.toString(address(supplyVault)), path, ".lendingSupplyVault");
        vm.writeJson(vm.toString(address(multiply)), path, ".multiplyVault");
        if (address(reserve) != address(0)) vm.writeJson(vm.toString(address(reserve)), path, ".bondReserve");
    }

    /// @notice Deploys and wires the layer.
    /// @param pk Deployer key, holding OWNER_ROLE
    /// @param market The generation's lending market
    /// @param vaults The generation's vault factory
    /// @param custodian Who receives the USDC of the bonds and returns it; zero for no bonds
    function runWithConfig(uint256 pk, LendingMarket market, VaultFactory vaults, address custodian) public {
        if (block.chainid != 84532 && block.chainid != 31337) {
            revert DeployLeverageLayer__UnexpectedChain(block.chainid);
        }
        address deployer = vm.addr(pk);
        ProtocolRoles roles = market.protocolRoles();
        ComplianceRegistry compliance = ComplianceRegistry(address(market.compliance()));
        if (!roles.hasRole(OWNER_ROLE, deployer)) revert DeployLeverageLayer__NotOwner(deployer);
        bool hadKyc = roles.hasRole(KYC_OPERATOR_ROLE, deployer);
        address collateral = address(market.collateralToken());

        vm.startBroadcast(pk);
        supplyVault = new LendingSupplyVault(market, address(vaults));
        multiply = new MultiplyVault(market, "NextBlock Multiply 2x", "nbMUL2", TARGET_LTV_BPS, MAX_LTV_BPS);

        if (custodian != address(0)) {
            reserve = new BondReserve(market, custodian, address(supplyVault));
            market.setBondReserve(address(reserve));
        }

        if (!hadKyc) roles.grantRole(KYC_OPERATOR_ROLE, deployer);
        uint64 until = uint64(block.timestamp + ELIGIBLE_FOR);
        compliance.setWhitelist(address(supplyVault), true);
        compliance.setKycExpiry(address(supplyVault), until);
        compliance.setWhitelist(address(multiply), true);
        compliance.setKycExpiry(address(multiply), until);
        if (!hadKyc) roles.revokeRole(KYC_OPERATOR_ROLE, deployer);

        address[] memory all = vaults.getVaults();
        for (uint256 i = 0; i < all.length; i++) {
            if (all[i] == collateral) continue;
            InsuranceVault(all[i]).setIdleVenue(address(supplyVault), IDLE_MAX_BPS);
        }
        vm.stopBroadcast();

        console2.log("=== NextBlock leverage layer deployed ===");
        console2.log("supply vault:", address(supplyVault));
        console2.log("multiply 2x: ", address(multiply));
        console2.log("bond reserve:", address(reserve));
        console2.log("vaults lending free cash:", all.length - (_contains(all, collateral) ? 1 : 0));
    }

    function _contains(address[] memory list, address a) internal pure returns (bool) {
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i] == a) return true;
        }
        return false;
    }
}

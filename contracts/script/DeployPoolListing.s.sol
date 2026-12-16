// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {ExternalPoolDeployer} from "../src/external/ExternalPoolDeployer.sol";
import {PoolListing} from "../src/external/PoolListing.sol";
import {TrancheDeployer} from "../src/tranche/TrancheDeployer.sol";
import {TrancheFactory} from "../src/tranche/TrancheFactory.sol";
import {DeployStrategyFactory} from "./DeployStrategyFactory.s.sol";

/// @title DeployPoolListing
/// @author Anton Carlo Santoro
/// @notice Deploys the PoolListing and the TrancheFactory on top of a recorded
///         generation and writes them there as `poolListing` and
///         `trancheFactory`. They need no role. Strategies already created keep reading the VaultFactory: only a StrategyFactory deployed
///         after this one makes strategies that can buy the listed pools.
///
///         DEPLOYMENT_RECORD=deployments/84532-staging.json \
///           forge script script/DeployPoolListing.s.sol \
///           --rpc-url base_sepolia --account <keystore> --broadcast --verify
contract DeployPoolListing is Script {
    /// @notice Base Sepolia.
    uint256 public constant BASE_SEPOLIA = 84532;

    /// @notice The chain is not Base Sepolia.
    error DeployPoolListing__WrongChain(uint256 chainId);
    /// @notice The record names no PremiumDistributor with code.
    error DeployPoolListing__NoDistributor(address at);

    /// @notice CLI entrypoint: Base Sepolia only.
    /// @return listing The deployed PoolListing
    /// @return tranches The deployed TrancheFactory
    function run() external returns (PoolListing listing, TrancheFactory tranches) {
        if (block.chainid != BASE_SEPOLIA) revert DeployPoolListing__WrongChain(block.chainid);
        (listing, tranches) = deployFrom(vm.envString("DEPLOYMENT_RECORD"), vm.envOr("WRITE_DEPLOYMENT_JSON", true));
    }

    /// @notice Deploy from a record at `path`, optionally writing the address back.
    /// @param path Deployment record
    /// @param writeBack Whether to write the two addresses into the record
    /// @return listing The deployed PoolListing
    /// @return tranches The deployed TrancheFactory
    function deployFrom(string memory path, bool writeBack)
        public
        returns (PoolListing listing, TrancheFactory tranches)
    {
        DeployStrategyFactory reader = new DeployStrategyFactory();
        DeployStrategyFactory.Inputs memory i = reader.readInputs(path);
        // Those being replaced, if any, do not have to be consistent.
        i.poolListing = address(0);
        i.trancheFactory = address(0);
        reader.check(i);
        address distributor = vm.parseJsonAddress(vm.readFile(path), ".premiumDistributor");
        if (distributor.code.length == 0) revert DeployPoolListing__NoDistributor(distributor);
        vm.startBroadcast();
        listing = new PoolListing(
            i.protocolRoles,
            i.usdc,
            i.complianceRegistry,
            i.shareTimeLedger,
            i.vaultFactory,
            distributor,
            address(new ExternalPoolDeployer())
        );
        tranches = new TrancheFactory(
            i.protocolRoles, i.complianceRegistry, i.shareTimeLedger, address(listing), address(new TrancheDeployer())
        );
        vm.stopBroadcast();
        if (writeBack) {
            vm.writeJson(vm.toString(address(listing)), path, ".poolListing");
            vm.writeJson(vm.toString(address(tranches)), path, ".trancheFactory");
        }
        console2.log("PoolListing:   ", address(listing));
        console2.log("TrancheFactory:", address(tranches));
    }
}

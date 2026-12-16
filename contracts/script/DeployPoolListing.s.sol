// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {PoolListing} from "../src/external/PoolListing.sol";
import {DeployStrategyFactory} from "./DeployStrategyFactory.s.sol";

/// @title DeployPoolListing
/// @author Anton Carlo Santoro
/// @notice Deploys the PoolListing on top of a recorded generation and writes its
///         address there as `poolListing`. It needs no role. Strategies already
///         created keep reading the VaultFactory: only a StrategyFactory deployed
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

    /// @notice CLI entrypoint: Base Sepolia only.
    /// @return listing The deployed PoolListing
    function run() external returns (PoolListing listing) {
        if (block.chainid != BASE_SEPOLIA) revert DeployPoolListing__WrongChain(block.chainid);
        listing = deployFrom(vm.envString("DEPLOYMENT_RECORD"), vm.envOr("WRITE_DEPLOYMENT_JSON", true));
    }

    /// @notice Deploy from a record at `path`, optionally writing the address back.
    /// @param path Deployment record
    /// @param writeBack Whether to write `poolListing` into the record
    /// @return listing The deployed PoolListing
    function deployFrom(string memory path, bool writeBack) public returns (PoolListing listing) {
        DeployStrategyFactory reader = new DeployStrategyFactory();
        DeployStrategyFactory.Inputs memory i = reader.readInputs(path);
        // The one being replaced, if any, does not have to be consistent.
        i.poolListing = address(0);
        reader.check(i);
        vm.startBroadcast();
        listing = new PoolListing(i.protocolRoles, i.usdc, i.complianceRegistry, i.shareTimeLedger, i.vaultFactory);
        vm.stopBroadcast();
        if (writeBack) vm.writeJson(vm.toString(address(listing)), path, ".poolListing");
        console2.log("PoolListing:", address(listing));
    }
}

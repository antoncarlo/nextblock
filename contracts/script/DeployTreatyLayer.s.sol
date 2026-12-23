// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {VaultAllocator} from "../src/VaultAllocator.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {StrategyVault} from "../src/strategy/StrategyVault.sol";
import {CapitalTerms} from "../src/treaty/CapitalTerms.sol";
import {TreatyDesk} from "../src/treaty/TreatyDesk.sol";

/// @title DeployTreatyLayer
/// @author Anton Carlo Santoro
/// @notice Adds to a generation the desk that raises the capital of the treaties, and gives
///         a strategy the terms of its capital. Two steps, since a strategy is created by a
///         syndicate later on:
///         1. `run`: the TreatyDesk, named in the allocator and approved as a venue;
///         2. `runStrategy`: the CapitalTerms of one strategy, approved as a venue and bound
///            to it. The strategy must have no nbST yet, so it goes before its publication.
///
///         On a staging or simulation generation the deployer holds OWNER_ROLE and signs all
///         of it. Where OWNER_ROLE is the timelock's, the same calls go through it.
///
///         DEPLOYMENT_RECORD=deployments/84532-sim.json PRIVATE_KEY=... \
///           forge script script/DeployTreatyLayer.s.sol --rpc-url base_sepolia --broadcast --slow
///         ... STRATEGY=0x... forge script script/DeployTreatyLayer.s.sol --sig "runStrategy()" ...
contract DeployTreatyLayer is Script, ProtocolRoleConstants {
    /// @notice Neither Base Sepolia nor a local node.
    error DeployTreatyLayer__UnexpectedChain(uint256 chainId);
    /// @notice The deployer lacks OWNER_ROLE.
    error DeployTreatyLayer__NotOwner(address deployer);

    TreatyDesk public desk;
    CapitalTerms public terms;

    /// @dev CLI entrypoint of the first step.
    function run() external {
        string memory path = vm.envString("DEPLOYMENT_RECORD");
        string memory book = vm.readFile(path);
        deployDesk(
            vm.envUint("PRIVATE_KEY"),
            VaultFactory(vm.parseJsonAddress(book, ".vaultFactory")),
            VaultAllocator(vm.parseJsonAddress(book, ".vaultAllocator"))
        );
        vm.writeJson(vm.toString(address(desk)), path, ".treatyDesk");
    }

    /// @dev CLI entrypoint of the second step.
    function runStrategy() external {
        string memory book = vm.readFile(vm.envString("DEPLOYMENT_RECORD"));
        bindStrategy(
            vm.envUint("PRIVATE_KEY"),
            StrategyVault(vm.envAddress("STRATEGY")),
            TreatyDesk(vm.parseJsonAddress(book, ".treatyDesk"))
        );
    }

    /// @notice Deploys the desk and names it in the allocator.
    /// @param pk Deployer key, holding OWNER_ROLE
    /// @param vaults The generation's vault factory
    /// @param allocator The generation's allocator
    function deployDesk(uint256 pk, VaultFactory vaults, VaultAllocator allocator) public {
        _check(pk, vaults.protocolRoles());
        vm.startBroadcast(pk);
        desk = new TreatyDesk(address(vaults), vaults.portfolioRegistry(), address(allocator));
        allocator.setTreatyDesk(address(desk));
        ComplianceRegistry(vaults.complianceRegistry()).setApprovedVenue(address(desk), true);
        vm.stopBroadcast();
        console2.log("treaty desk:", address(desk));
    }

    /// @notice Deploys the terms of `strategy` and binds them to it.
    /// @param pk Deployer key, holding OWNER_ROLE
    /// @param strategy A strategy with no nbST yet
    /// @param desk_ The desk
    function bindStrategy(uint256 pk, StrategyVault strategy, TreatyDesk desk_) public {
        _check(pk, strategy.protocolRoles());
        vm.startBroadcast(pk);
        terms = new CapitalTerms(address(strategy), address(desk_));
        ComplianceRegistry(strategy.complianceRegistry()).setApprovedVenue(address(terms), true);
        ShareTimeLedger(strategy.shareLedger()).syncHolder(address(strategy), address(terms));
        strategy.bindTreaties(address(desk_), address(terms));
        vm.stopBroadcast();
        console2.log("strategy:     ", address(strategy));
        console2.log("capital terms:", address(terms));
    }

    function _check(uint256 pk, ProtocolRoles roles) internal view {
        if (block.chainid != 84532 && block.chainid != 31337) {
            revert DeployTreatyLayer__UnexpectedChain(block.chainid);
        }
        if (!roles.hasRole(OWNER_ROLE, vm.addr(pk))) revert DeployTreatyLayer__NotOwner(vm.addr(pk));
    }
}

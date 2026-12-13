// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {VaultFactory} from "../src/VaultFactory.sol";
import {StrategyFactory} from "../src/strategy/StrategyFactory.sol";

/// @title DeployStrategyFactory
/// @author Anton Carlo Santoro
/// @notice Deploys the StrategyFactory on top of the generation recorded in
///         deployments/84532-staging.json and writes its address there as
///         `strategyFactory`. The factory needs no role: syndicates create
///         strategies with their own UNDERWRITING_CURATOR_ROLE, and publication
///         waits for SIMULATION_ATTESTER_ROLE, which this script does not grant.
///
///         forge script script/DeployStrategyFactory.s.sol \
///           --rpc-url base_sepolia --account <keystore> --broadcast --verify
contract DeployStrategyFactory is Script {
    /// @notice The deployment record of Base Sepolia.
    string public constant BOOK = "deployments/84532-staging.json";
    /// @notice Base Sepolia.
    uint256 public constant BASE_SEPOLIA = 84532;

    /// @notice What the factory is built on, read from the record.
    struct Inputs {
        address protocolRoles;
        address usdc;
        address complianceRegistry;
        address shareTimeLedger;
        address vaultFactory;
        address vault;
    }

    /// @notice The chain is not Base Sepolia.
    error DeployStrategyFactory__WrongChain(uint256 chainId);
    /// @notice A recorded address has no code on this chain.
    error DeployStrategyFactory__NoCode(string key, address at);
    /// @notice The recorded vault is not a vault of the recorded factory.
    error DeployStrategyFactory__RecordInconsistent();

    /// @notice CLI entrypoint: Base Sepolia only, reads and updates the record.
    /// @return factory The deployed StrategyFactory
    function run() external returns (StrategyFactory factory) {
        if (block.chainid != BASE_SEPOLIA) revert DeployStrategyFactory__WrongChain(block.chainid);
        factory = deployFrom(BOOK, vm.envOr("WRITE_DEPLOYMENT_JSON", true));
    }

    /// @notice Deploy from a record at `path`, optionally writing the address back.
    /// @param path Deployment record
    /// @param writeBack Whether to write `strategyFactory` into the record
    /// @return factory The deployed StrategyFactory
    function deployFrom(string memory path, bool writeBack) public returns (StrategyFactory factory) {
        Inputs memory i = readInputs(path);
        check(i);
        vm.startBroadcast();
        factory = new StrategyFactory(i.protocolRoles, i.usdc, i.complianceRegistry, i.shareTimeLedger, i.vaultFactory);
        vm.stopBroadcast();
        if (writeBack) vm.writeJson(vm.toString(address(factory)), path, ".strategyFactory");
        console2.log("StrategyFactory:", address(factory));
        console2.log("Publication needs SIMULATION_ATTESTER_ROLE:", vm.toString(factory.SIMULATION_ATTESTER_ROLE()));
    }

    /// @notice Read the addresses the factory is built on.
    /// @param path Deployment record
    /// @return i The inputs
    function readInputs(string memory path) public view returns (Inputs memory i) {
        string memory book = vm.readFile(path);
        i.protocolRoles = vm.parseJsonAddress(book, ".protocolRoles");
        i.usdc = vm.parseJsonAddress(book, ".usdc");
        i.complianceRegistry = vm.parseJsonAddress(book, ".complianceRegistry");
        i.shareTimeLedger = vm.parseJsonAddress(book, ".shareTimeLedger");
        i.vaultFactory = vm.parseJsonAddress(book, ".vaultFactory");
        i.vault = vm.parseJsonAddress(book, ".vault");
    }

    /// @notice Every recorded address must have code, and the record must agree with itself.
    /// @param i The inputs
    function check(Inputs memory i) public view {
        _code("protocolRoles", i.protocolRoles);
        _code("usdc", i.usdc);
        _code("complianceRegistry", i.complianceRegistry);
        _code("shareTimeLedger", i.shareTimeLedger);
        _code("vaultFactory", i.vaultFactory);
        if (!VaultFactory(i.vaultFactory).isVault(i.vault)) revert DeployStrategyFactory__RecordInconsistent();
        if (VaultFactory(i.vaultFactory).shareLedger() != i.shareTimeLedger) {
            revert DeployStrategyFactory__RecordInconsistent();
        }
    }

    function _code(string memory key, address at) internal view {
        if (at.code.length == 0) revert DeployStrategyFactory__NoCode(key, at);
    }
}

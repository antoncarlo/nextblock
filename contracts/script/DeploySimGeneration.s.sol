// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {DeployStack} from "./DeployStack.s.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {ProtocolRoles} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {RedemptionQueue} from "../src/RedemptionQueue.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {ExternalPoolDeployer} from "../src/external/ExternalPoolDeployer.sol";
import {PoolListing} from "../src/external/PoolListing.sol";
import {StrategyFactory} from "../src/strategy/StrategyFactory.sol";
import {TrancheDeployer} from "../src/tranche/TrancheDeployer.sol";
import {TrancheFactory} from "../src/tranche/TrancheFactory.sol";

/// @title DeploySimGeneration
/// @author Anton Carlo Santoro
/// @notice A second, separate generation of the protocol on Base Sepolia for the
///         agent simulation at volume: the same contracts, settled in a MockUSDC
///         the deployer can mint, so the agents can move millions. It never touches
///         the generation the app reads: its record is deployments/84532-sim.json.
///
///         The roles go straight to the simulation roster (keys.map.json, public
///         addresses only); the owner is the operator, so no timelock delay slows a
///         sandbox. The deployer mints the test dollars to the LPs and the payers.
///
///         SIM_KEYMAP_JSON="$(cat keys.map.json)" forge script script/DeploySimGeneration.s.sol \
///           --rpc-url https://sepolia.base.org --account <keystore> --sender <address> --broadcast
contract DeploySimGeneration is Script {
    /// @notice Test dollars minted in total, 6 decimals.
    uint256 public constant TOTAL_MINT = 10_000_000e6;

    /// @notice Chain is neither Base Sepolia nor a local node.
    error DeploySimGeneration__WrongChain(uint256 chainId);
    /// @notice An identity is missing from the key map.
    error DeploySimGeneration__MissingIdentity(string id);

    struct Roster {
        address curator;
        address strategist;
        address allocator;
        address sentinel;
        address committee;
        address oracle;
        address kyc;
        address premium;
        address[3] cedants;
        address[10] lps;
    }

    /// @notice CLI entrypoint: the sender is the operator's keystore address.
    function run() external {
        if (block.chainid != 84532 && block.chainid != 31337) revert DeploySimGeneration__WrongChain(block.chainid);
        // The key map's content, not its path: it lives on the operator's machine,
        // outside the folders a script may read.
        deploy(msg.sender, vm.envString("SIM_KEYMAP_JSON"), true);
    }

    /// @notice Deploys the generation, its queue and strategy factory, grants the
    ///         remaining roles and mints the test dollars.
    /// @param sender The operator
    /// @param keyMap The public key map, as JSON
    /// @param writeJson Whether to write the record
    /// @return stack The deployed stack
    function deploy(address sender, string memory keyMap, bool writeJson) public returns (DeployStack stack) {
        Roster memory r = roster(keyMap);
        stack = new DeployStack();
        stack.runAsSender(
            sender,
            writeJson,
            address(0),
            DeployStack.RoleConfig({
                owner: sender,
                curator: r.curator,
                sentinel: r.sentinel,
                committee: r.committee,
                allocatorBot: r.allocator,
                oracleNode: r.oracle,
                cedant: r.cedants[0],
                kycOperator: r.kyc
            }),
            "sim"
        );

        ProtocolRoles roles = stack.protocolRoles();
        ComplianceRegistry compliance = stack.compliance();
        MockUSDC usdc = MockUSDC(address(stack.usdc()));

        vm.startBroadcast(sender);
        roles.grantRole(roles.UNDERWRITING_CURATOR_ROLE(), r.strategist);
        roles.grantRole(roles.PREMIUM_DEPOSITOR_ROLE(), r.premium);
        roles.grantRole(roles.AUTHORIZED_CEDANT_ROLE(), r.cedants[1]);
        roles.grantRole(roles.AUTHORIZED_CEDANT_ROLE(), r.cedants[2]);

        RedemptionQueue queue = new RedemptionQueue(address(roles), address(stack.vault()), 7 days);
        compliance.setApprovedVenue(address(queue), true);
        compliance.setExitQueue(address(stack.vault()), address(queue));
        stack.shareLedger().syncHolder(address(stack.vault()), address(queue));

        // Strategies read the widest list: our vaults, listed partner pools, and the
        // senior and junior shares of either.
        PoolListing listing = new PoolListing(
            address(roles),
            address(usdc),
            address(compliance),
            address(stack.shareLedger()),
            address(stack.factory()),
            address(stack.distributor()),
            address(new ExternalPoolDeployer())
        );
        TrancheFactory tranches = new TrancheFactory(
            address(roles),
            address(compliance),
            address(stack.shareLedger()),
            address(listing),
            address(new TrancheDeployer())
        );
        StrategyFactory factory = new StrategyFactory(
            address(roles), address(usdc), address(compliance), address(stack.shareLedger()), address(tranches)
        );

        // 8M to the LPs, 1.5M to the cedants, 0.5M to the premium payer.
        for (uint256 i = 0; i < 10; i++) {
            usdc.mint(r.lps[i], 800_000e6);
        }
        for (uint256 i = 0; i < 3; i++) {
            usdc.mint(r.cedants[i], 500_000e6);
        }
        usdc.mint(r.premium, 500_000e6);
        vm.stopBroadcast();

        if (writeJson) {
            string memory path = string.concat("deployments/", vm.toString(block.chainid), "-sim.json");
            vm.writeJson(vm.toString(address(queue)), path, ".redemptionQueue");
            vm.writeJson(vm.toString(address(factory)), path, ".strategyFactory");
            vm.writeJson(vm.toString(address(listing)), path, ".poolListing");
            vm.writeJson(vm.toString(address(tranches)), path, ".trancheFactory");
            vm.writeJson(vm.toString(address(stack.shareLedger())), path, ".shareTimeLedger");
        }
        console2.log("sim generation  usdc:", address(usdc));
        console2.log("                vault:", address(stack.vault()));
        console2.log("                queue:", address(queue));
        console2.log("      strategyFactory:", address(factory));
        console2.log("          poolListing:", address(listing));
        console2.log("       trancheFactory:", address(tranches));
        console2.log("test dollars minted:", TOTAL_MINT / 1e6);
    }

    /// @notice The roster read from the key map, by identity.
    /// @param keyMap The public key map, as JSON
    /// @return r The roster
    function roster(string memory keyMap) public view returns (Roster memory r) {
        r.curator = _id(keyMap, "curator");
        r.strategist = _id(keyMap, "safe-signer-1");
        r.allocator = _id(keyMap, "allocator");
        r.sentinel = _id(keyMap, "sentinel");
        r.committee = _id(keyMap, "committee");
        r.oracle = _id(keyMap, "oracle-node");
        r.kyc = _id(keyMap, "kyc-operator");
        r.premium = _id(keyMap, "premium-depositor");
        r.cedants = [_id(keyMap, "cedant-1"), _id(keyMap, "cedant-2"), _id(keyMap, "cedant-3")];
        r.lps = [
            _id(keyMap, "lp-holder-1"),
            _id(keyMap, "lp-holder-2"),
            _id(keyMap, "lp-recurring-1"),
            _id(keyMap, "lp-recurring-2"),
            _id(keyMap, "lp-panic-1"),
            _id(keyMap, "lp-panic-2"),
            _id(keyMap, "lp-whale"),
            _id(keyMap, "lp-levered"),
            _id(keyMap, "lp-smart-owner-1"),
            _id(keyMap, "lp-smart-owner-2")
        ];
    }

    function _id(string memory keyMap, string memory id) internal view returns (address) {
        // The key map is a list; the address of an identity is found by its id.
        for (uint256 i = 0; i < 40; i++) {
            string memory base = string.concat(".accounts[", vm.toString(i), "]");
            if (!vm.keyExistsJson(keyMap, base)) break;
            if (keccak256(bytes(vm.parseJsonString(keyMap, string.concat(base, ".id")))) == keccak256(bytes(id))) {
                return vm.parseJsonAddress(keyMap, string.concat(base, ".address"));
            }
        }
        revert DeploySimGeneration__MissingIdentity(id);
    }
}

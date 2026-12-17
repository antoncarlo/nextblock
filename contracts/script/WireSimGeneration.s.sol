// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {RedemptionQueue} from "../src/RedemptionQueue.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {TrancheFactory} from "../src/tranche/TrancheFactory.sol";
import {TranchePool} from "../src/tranche/TranchePool.sol";

/// @title WireSimGeneration
/// @author Anton Carlo Santoro
/// @notice Gives every vault of the simulation generation an exit queue, and splits
///         the vaults named in TRANCHE_VAULTS in senior and junior shares, each class
///         with its own queue. Run by the owner of the generation; whatever is already
///         in place is left as it is, so it can be run again after new vaults appear.
///         The KYC of each TranchePool, which holds vault shares, is the KYC
///         operator's and is done by the swarm.
///
///         DEPLOYMENT_RECORD=deployments/84532-sim.json TRANCHE_VAULTS=0x..,0x.. \
///           forge script script/WireSimGeneration.s.sol --rpc-url base_sepolia --account <keystore> --broadcast
contract WireSimGeneration is Script {
    /// @notice Epoch of the queues created here: a day, so the simulation moves.
    uint64 public constant EPOCH = 1 days;

    /// @notice Neither Base Sepolia nor a local node.
    error WireSimGeneration__WrongChain(uint256 chainId);

    struct Generation {
        address roles;
        ComplianceRegistry compliance;
        ShareTimeLedger ledger;
        VaultFactory vaults;
        TrancheFactory tranches;
    }

    /// @notice CLI entrypoint.
    function run() external {
        if (block.chainid != 84532 && block.chainid != 31337) revert WireSimGeneration__WrongChain(block.chainid);
        string memory book = vm.readFile(vm.envString("DEPLOYMENT_RECORD"));
        Generation memory g = Generation({
            roles: vm.parseJsonAddress(book, ".protocolRoles"),
            compliance: ComplianceRegistry(vm.parseJsonAddress(book, ".complianceRegistry")),
            ledger: ShareTimeLedger(vm.parseJsonAddress(book, ".shareTimeLedger")),
            vaults: VaultFactory(vm.parseJsonAddress(book, ".vaultFactory")),
            tranches: TrancheFactory(vm.parseJsonAddress(book, ".trancheFactory"))
        });
        address[] memory split = vm.envOr("TRANCHE_VAULTS", ",", new address[](0));

        vm.startBroadcast();
        address[] memory all = g.vaults.getVaults();
        for (uint256 i = 0; i < all.length; i++) {
            _bind(g, all[i]);
        }
        if (g.tranches.pools().length == 0) {
            for (uint256 i = 0; i < split.length; i++) {
                // The first pool pays 6% to a senior behind a fifth of junior; the others
                // 8% behind 30%: a safer and a richer senior.
                TranchePool.Terms memory t = i == 0
                    ? TranchePool.Terms({juniorMinBps: 2000, seniorRateBps: 600, cap: 30_000_000e6})
                    : TranchePool.Terms({juniorMinBps: 3000, seniorRateBps: 800, cap: 10_000_000e6});
                string memory n = vm.toString(i + 1);
                TranchePool pool = g.tranches
                    .createTranches(split[i], string.concat("NextBlock Tranche ", n), string.concat("nbTR", n), t);
                _bind(g, address(pool.senior()));
                _bind(g, address(pool.junior()));
                console2.log("tranche pool", address(pool), "over", split[i]);
            }
        }
        vm.stopBroadcast();
    }

    function _bind(Generation memory g, address vault) internal {
        if (g.compliance.exitQueue(vault) != address(0)) return;
        RedemptionQueue q = new RedemptionQueue(g.roles, vault, EPOCH);
        g.compliance.setApprovedVenue(address(q), true);
        g.compliance.setExitQueue(vault, address(q));
        g.ledger.syncHolder(vault, address(q));
        console2.log("queue", address(q), "for", vault);
    }
}

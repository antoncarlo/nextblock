// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {ProtocolTimelock} from "../src/ProtocolTimelock.sol";
import {RedemptionQueue} from "../src/RedemptionQueue.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {StrategyVault} from "../src/strategy/StrategyVault.sol";

/// @title WireStrategy
/// @author Anton Carlo Santoro
/// @notice Prepares a strategy created by a syndicate to hold nbRV and to let its
///         holders leave through a queue. It deploys the strategy's RedemptionQueue
///         (anyone may) and prints the calls the roles must sign, in order:
///         1. KYC operator: whitelist the strategy and set its KYC expiry, so the
///            vaults give it nbRV (it is a screened holder, not a venue, so the
///            late premium paid on its nbRV is owed to it);
///         2. Safe, through the ProtocolTimelock: approve the queue as a venue and
///            bind it as the strategy's exit queue (one batch, then the delay);
///         3. anyone, after the batch: sync the queue in the share ledger.
///         `status` tells which of these is still missing.
///
///         STRATEGY=0x... forge script script/WireStrategy.s.sol \
///           --rpc-url base_sepolia --account <keystore> --broadcast
contract WireStrategy is Script {
    /// @notice The deployment record of Base Sepolia.
    string public constant BOOK = "deployments/84532-staging.json";

    /// @notice The calls the roles sign, ready to paste.
    struct Calls {
        address registry;
        bytes whitelist;
        bytes kycExpiry;
        address timelock;
        bytes scheduleBatch;
        bytes executeBatch;
        address ledger;
        bytes syncHolder;
    }

    /// @notice What is still missing for a strategy.
    struct Status {
        bool whitelisted;
        bool kycValid;
        bool queueIsVenue;
        bool queueBound;
        bool ledgerSynced;
    }

    /// @notice CLI entrypoint.
    /// @return queue The strategy's RedemptionQueue
    /// @return calls The calls to sign
    function run() external returns (RedemptionQueue queue, Calls memory calls) {
        string memory book = vm.readFile(BOOK);
        address strategy = vm.envAddress("STRATEGY");
        uint64 epoch = uint64(vm.envOr("REDEMPTION_EPOCH_SECONDS", uint256(7 days)));
        uint64 kycDays = uint64(vm.envOr("STRATEGY_KYC_DAYS", uint256(365)));
        vm.startBroadcast();
        queue = new RedemptionQueue(vm.parseJsonAddress(book, ".protocolRoles"), strategy, epoch);
        vm.stopBroadcast();
        calls = prepare(
            strategy,
            address(queue),
            vm.parseJsonAddress(book, ".protocolTimelock"),
            uint64(block.timestamp) + kycDays * 1 days
        );
        _print(strategy, address(queue), calls);
    }

    /// @notice The calls that wire `strategy` to `queue`.
    /// @param strategy A StrategyVault
    /// @param queue Its RedemptionQueue
    /// @param timelock The ProtocolTimelock holding OWNER_ROLE
    /// @param kycExpiry KYC expiry of the strategy
    /// @return c The calls
    function prepare(address strategy, address queue, address timelock, uint64 kycExpiry)
        public
        view
        returns (Calls memory c)
    {
        StrategyVault s = StrategyVault(strategy);
        c.registry = s.complianceRegistry();
        c.whitelist = abi.encodeCall(ComplianceRegistry.setWhitelist, (strategy, true));
        c.kycExpiry = abi.encodeCall(ComplianceRegistry.setKycExpiry, (strategy, kycExpiry));
        c.timelock = timelock;
        address[] memory targets = new address[](2);
        targets[0] = c.registry;
        targets[1] = c.registry;
        uint256[] memory values = new uint256[](2);
        bytes[] memory payloads = new bytes[](2);
        payloads[0] = abi.encodeCall(ComplianceRegistry.setApprovedVenue, (queue, true));
        payloads[1] = abi.encodeCall(ComplianceRegistry.setExitQueue, (strategy, queue));
        bytes32 salt = keccak256(abi.encode("wire-strategy", strategy, queue));
        uint256 delay = ProtocolTimelock(payable(timelock)).getMinDelay();
        c.scheduleBatch = abi.encodeWithSignature(
            "scheduleBatch(address[],uint256[],bytes[],bytes32,bytes32,uint256)",
            targets,
            values,
            payloads,
            bytes32(0),
            salt,
            delay
        );
        c.executeBatch = abi.encodeWithSignature(
            "executeBatch(address[],uint256[],bytes[],bytes32,bytes32)", targets, values, payloads, bytes32(0), salt
        );
        c.ledger = s.shareLedger();
        c.syncHolder = abi.encodeCall(ShareTimeLedger.syncHolder, (strategy, queue));
    }

    /// @notice Which steps are done for `strategy` and `queue`.
    /// @param strategy A StrategyVault
    /// @param queue Its RedemptionQueue
    /// @return st The status
    function status(address strategy, address queue) public view returns (Status memory st) {
        StrategyVault s = StrategyVault(strategy);
        ComplianceRegistry r = ComplianceRegistry(s.complianceRegistry());
        st.whitelisted = r.whitelisted(strategy);
        st.kycValid = r.kycExpiry(strategy) >= block.timestamp;
        st.queueIsVenue = r.approvedVenue(queue);
        st.queueBound = r.exitQueue(strategy) == queue;
        st.ledgerSynced = !ShareTimeLedger(s.shareLedger()).needsSync(strategy, queue);
    }

    function _print(address strategy, address queue, Calls memory c) internal pure {
        console2.log("strategy:", strategy);
        console2.log("queue:   ", queue);
        console2.log("1. KYC operator -> ComplianceRegistry", c.registry);
        console2.logBytes(c.whitelist);
        console2.logBytes(c.kycExpiry);
        console2.log("2. Safe -> ProtocolTimelock (schedule, then execute after the delay)", c.timelock);
        console2.logBytes(c.scheduleBatch);
        console2.logBytes(c.executeBatch);
        console2.log("3. anyone -> ShareTimeLedger", c.ledger);
        console2.logBytes(c.syncHolder);
    }
}

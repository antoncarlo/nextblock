// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ProtocolTimelock} from "../../src/ProtocolTimelock.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {StrategyVault} from "../../src/strategy/StrategyVault.sol";
import {StrategyFactory} from "../../src/strategy/StrategyFactory.sol";
import {DeployStrategyFactory} from "../../script/DeployStrategyFactory.s.sol";
import {WireStrategy} from "../../script/WireStrategy.s.sol";
import {StrategyBase} from "./StrategyVault.t.sol";

/// @title StrategyScriptsTest
/// @author Anton Carlo Santoro
/// @notice The deploy of the StrategyFactory reads and updates a deployment
///         record; the wiring of a strategy, signed by the roles as printed,
///         leaves a strategy that can buy nbRV and let its holders leave.
contract StrategyScriptsTest is StrategyBase {
    address internal safe = makeAddr("safe");
    ProtocolTimelock internal timelock;
    WireStrategy internal wire;

    string internal constant RECORD = "deployments/test-strategy-factory.json";

    function setUp() public override {
        super.setUp();
        address[] memory proposers = new address[](1);
        proposers[0] = safe;
        timelock = new ProtocolTimelock(1 days, proposers, proposers, address(0));
        bytes32 ownerRole = roles.OWNER_ROLE();
        vm.prank(admin);
        roles.grantRole(ownerRole, address(timelock));
        wire = new WireStrategy();
    }

    function _call(address from, address target, bytes memory data) internal {
        vm.prank(from);
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function test_wire_printedCallsMakeTheStrategyOperational() public {
        vm.prank(syndicate);
        StrategyVault s =
            StrategyVault(factory.createStrategy("NextBlock Wired Strategy", "nbST-W", treasury, _mandate()));
        RedemptionQueue q = new RedemptionQueue(address(roles), address(s), EPOCH);

        WireStrategy.Status memory st = wire.status(address(s), address(q));
        assertFalse(st.whitelisted || st.queueIsVenue || st.queueBound);

        WireStrategy.Calls memory c =
            wire.prepare(address(s), address(q), address(timelock), uint64(block.timestamp + 365 days));
        _call(admin, c.registry, c.whitelist);
        _call(admin, c.registry, c.kycExpiry);
        _call(safe, c.timelock, c.scheduleBatch);
        vm.expectRevert();
        this.callAs(safe, c.timelock, c.executeBatch);
        vm.warp(block.timestamp + 1 days);
        _call(safe, c.timelock, c.executeBatch);
        _call(outsider, c.ledger, c.syncHolder);

        st = wire.status(address(s), address(q));
        assertTrue(st.whitelisted && st.kycValid && st.queueIsVenue && st.queueBound && st.ledgerSynced);

        // Operational: it buys nbRV, and a holder leaves through its queue.
        _publish(s);
        _deposit(s, lp1, 100_000e6);
        s.activate();
        vm.prank(syndicate);
        s.allocate(address(vaultA), 30_000e6, "");
        uint256 shares = s.balanceOf(lp1) / 2;
        vm.startPrank(lp1);
        s.approve(address(q), shares);
        q.requestRedemption(shares);
        vm.stopPrank();
        assertEq(q.escrowedShares(), shares);
    }

    /// @dev External hop so an expected revert can be asserted on a prank call.
    function callAs(address from, address target, bytes memory data) external {
        _call(from, target, data);
    }

    function test_deploy_readsTheRecord_andWritesTheFactoryBack() public {
        string memory json = string.concat(
            '{"protocolRoles":"',
            vm.toString(address(roles)),
            '","usdc":"',
            vm.toString(address(usdc)),
            '","complianceRegistry":"',
            vm.toString(address(compliance)),
            '","shareTimeLedger":"',
            vm.toString(ledger),
            '","vaultFactory":"',
            vm.toString(address(vaultFactory)),
            '","vault":"',
            vm.toString(address(vaultA)),
            '"}'
        );
        vm.writeFile(RECORD, json);
        DeployStrategyFactory script = new DeployStrategyFactory();
        StrategyFactory f = script.deployFrom(RECORD, true);
        assertEq(address(f.protocolRoles()), address(roles));
        assertEq(f.vaultFactory(), address(vaultFactory));
        assertEq(f.shareLedger(), ledger);
        assertEq(vm.parseJsonAddress(vm.readFile(RECORD), ".strategyFactory"), address(f));
        vm.removeFile(RECORD);
    }

    function test_deploy_refusesAnInconsistentRecord() public {
        DeployStrategyFactory script = new DeployStrategyFactory();
        DeployStrategyFactory.Inputs memory i = DeployStrategyFactory.Inputs({
            protocolRoles: address(roles),
            usdc: address(usdc),
            complianceRegistry: address(compliance),
            shareTimeLedger: ledger,
            vaultFactory: address(vaultFactory),
            vault: address(usdc), // not a vault
            poolListing: address(0),
            trancheFactory: address(0)
        });
        vm.expectRevert(DeployStrategyFactory.DeployStrategyFactory__RecordInconsistent.selector);
        script.check(i);
        i.vault = address(vaultA);
        i.usdc = makeAddr("noCode");
        vm.expectRevert(
            abi.encodeWithSelector(DeployStrategyFactory.DeployStrategyFactory__NoCode.selector, "usdc", i.usdc)
        );
        script.check(i);
    }

    function test_deploy_run_onlyOnBaseSepolia() public {
        DeployStrategyFactory script = new DeployStrategyFactory();
        vm.expectRevert(
            abi.encodeWithSelector(DeployStrategyFactory.DeployStrategyFactory__WrongChain.selector, block.chainid)
        );
        script.run();
    }
}

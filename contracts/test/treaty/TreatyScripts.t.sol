// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {DeployTreatyLayer} from "../../script/DeployTreatyLayer.s.sol";
import {StrategyVault} from "../../src/strategy/StrategyVault.sol";
import {ShareTimeLedger} from "../../src/ShareTimeLedger.sol";
import {TreatyBase} from "./TreatyBase.sol";

/// @title TreatyScriptsTest
/// @author Anton Carlo Santoro
/// @notice The script leaves an allocator that knows its desk and a strategy that takes money
///         only on its terms.
contract TreatyScriptsTest is TreatyBase {
    uint256 internal constant PK = 0xA11CE;
    DeployTreatyLayer internal layer;

    function setUp() public override {
        super.setUp();
        layer = new DeployTreatyLayer();
        bytes32 owner = roles.OWNER_ROLE();
        vm.prank(admin);
        roles.grantRole(owner, vm.addr(PK));
    }

    function test_deskThenTerms() public {
        layer.deployDesk(PK, vaultFactory, allocator);
        assertEq(address(allocator.treatyDesk()), address(layer.desk()));
        assertTrue(compliance.approvedVenue(address(layer.desk())));
        assertEq(address(layer.desk().portfolioRegistry()), address(portfolios));

        vm.prank(syndicate);
        StrategyVault s = StrategyVault(factory.createStrategy("Bound", "nbST-B", treasury, _mandate()));
        layer.bindStrategy(PK, s, layer.desk());
        assertEq(address(s.capitalTerms()), address(layer.terms()));
        assertEq(address(s.treatyDesk()), address(layer.desk()));
        assertFalse(ShareTimeLedger(s.shareLedger()).needsSync(address(s), address(layer.terms())));
        _publish(s);
        _invest(layer.terms(), lp1, 1_000e6, 4);
        assertEq(s.maxDeposit(lp1), 0);
    }

    function test_onlyTheOwner_onlyBaseSepolia() public {
        vm.expectRevert(abi.encodeWithSelector(DeployTreatyLayer.DeployTreatyLayer__NotOwner.selector, vm.addr(0xB0B)));
        layer.deployDesk(0xB0B, vaultFactory, allocator);
        vm.chainId(8453);
        vm.expectRevert(abi.encodeWithSelector(DeployTreatyLayer.DeployTreatyLayer__UnexpectedChain.selector, 8453));
        layer.deployDesk(PK, vaultFactory, allocator);
    }
}

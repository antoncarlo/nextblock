// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {DeployPoolListing} from "../../script/DeployPoolListing.s.sol";
import {DeployStrategyFactory} from "../../script/DeployStrategyFactory.s.sol";
import {PoolListing} from "../../src/external/PoolListing.sol";
import {StrategyFactory} from "../../src/strategy/StrategyFactory.sol";
import {StrategyBase} from "../strategy/StrategyVault.t.sol";

/// @title PoolListingScriptTest
/// @author Anton Carlo Santoro
/// @notice The listing is deployed from a record, and the StrategyFactory deployed
///         after it reads the listing instead of the VaultFactory.
contract PoolListingScriptTest is StrategyBase {
    string internal constant RECORD = "deployments/test-pool-listing.json";

    function _write(address usdc_) internal {
        string memory json = string.concat(
            '{"protocolRoles":"',
            vm.toString(address(roles)),
            '","usdc":"',
            vm.toString(usdc_),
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
    }

    function test_deploy_thenStrategiesReadTheListing() public {
        _write(address(usdc));
        PoolListing l = new DeployPoolListing().deployFrom(RECORD, true);
        assertEq(address(l.vaultFactory()), address(vaultFactory));
        assertEq(l.asset(), address(usdc));
        assertEq(l.shareLedger(), ledger);
        assertTrue(l.isVault(address(vaultA)));
        assertEq(vm.parseJsonAddress(vm.readFile(RECORD), ".poolListing"), address(l));

        StrategyFactory f = new DeployStrategyFactory().deployFrom(RECORD, true);
        assertEq(f.vaultFactory(), address(l));
        vm.removeFile(RECORD);
    }

    function test_strategyFactory_refusesAListingOfAnotherFactory() public {
        DeployStrategyFactory script = new DeployStrategyFactory();
        PoolListing other = new PoolListing(address(roles), address(usdc), address(compliance), ledger, address(roles));
        DeployStrategyFactory.Inputs memory i = DeployStrategyFactory.Inputs({
            protocolRoles: address(roles),
            usdc: address(usdc),
            complianceRegistry: address(compliance),
            shareTimeLedger: ledger,
            vaultFactory: address(vaultFactory),
            vault: address(vaultA),
            poolListing: address(other)
        });
        vm.expectRevert(DeployStrategyFactory.DeployStrategyFactory__RecordInconsistent.selector);
        script.check(i);
    }

    function test_run_onlyOnBaseSepolia() public {
        DeployPoolListing script = new DeployPoolListing();
        vm.expectRevert(abi.encodeWithSelector(DeployPoolListing.DeployPoolListing__WrongChain.selector, block.chainid));
        script.run();
    }
}

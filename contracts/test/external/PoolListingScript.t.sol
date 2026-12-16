// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {DeployPoolListing} from "../../script/DeployPoolListing.s.sol";
import {DeployStrategyFactory} from "../../script/DeployStrategyFactory.s.sol";
import {PremiumDistributor} from "../../src/PremiumDistributor.sol";
import {ExternalPoolDeployer} from "../../src/external/ExternalPoolDeployer.sol";
import {PoolListing} from "../../src/external/PoolListing.sol";
import {TrancheFactory} from "../../src/tranche/TrancheFactory.sol";
import {StrategyFactory} from "../../src/strategy/StrategyFactory.sol";
import {StrategyBase} from "../strategy/StrategyVault.t.sol";

/// @title PoolListingScriptTest
/// @author Anton Carlo Santoro
/// @notice The listing is deployed from a record, and the StrategyFactory deployed
///         after it reads the listing instead of the VaultFactory.
contract PoolListingScriptTest is StrategyBase {
    string internal constant RECORD = "deployments/test-pool-listing.json";

    /// @dev Tests run at the same time: each has its own file.
    string internal constant OTHER_RECORD = "deployments/test-pool-listing-2.json";
    PremiumDistributor internal distributor;

    function setUp() public override {
        super.setUp();
        distributor = new PremiumDistributor(address(usdc), address(roles), vaultFactory.portfolioRegistry());
    }

    function _write(string memory record, address usdc_) internal {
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
            '","premiumDistributor":"',
            vm.toString(address(distributor)),
            '"}'
        );
        vm.writeFile(record, json);
    }

    function test_deploy_thenStrategiesReadTheListing() public {
        _write(RECORD, address(usdc));
        (PoolListing l, TrancheFactory t) = new DeployPoolListing().deployFrom(RECORD, true);
        assertEq(address(l.vaultFactory()), address(vaultFactory));
        assertEq(l.asset(), address(usdc));
        assertEq(l.shareLedger(), ledger);
        assertEq(l.premiumDistributor(), address(distributor));
        assertTrue(l.isVault(address(vaultA)));
        assertEq(vm.parseJsonAddress(vm.readFile(RECORD), ".poolListing"), address(l));

        StrategyFactory f = new DeployStrategyFactory().deployFrom(RECORD, true);
        assertEq(f.vaultFactory(), address(t), "the widest list");
        assertEq(address(t.vaultList()), address(l));
        assertTrue(t.isVault(address(vaultA)));
        vm.removeFile(RECORD);
    }

    function test_strategyFactory_refusesAListingOfAnotherFactory() public {
        DeployStrategyFactory script = new DeployStrategyFactory();
        PoolListing other = new PoolListing(
            address(roles),
            address(usdc),
            address(compliance),
            ledger,
            address(roles),
            address(distributor),
            address(new ExternalPoolDeployer())
        );
        DeployStrategyFactory.Inputs memory i = DeployStrategyFactory.Inputs({
            protocolRoles: address(roles),
            usdc: address(usdc),
            complianceRegistry: address(compliance),
            shareTimeLedger: ledger,
            vaultFactory: address(vaultFactory),
            vault: address(vaultA),
            poolListing: address(other),
            trancheFactory: address(0)
        });
        vm.expectRevert(DeployStrategyFactory.DeployStrategyFactory__RecordInconsistent.selector);
        script.check(i);
    }

    function test_strategyFactory_refusesTranchesOfAnotherList() public {
        _write(OTHER_RECORD, address(usdc));
        new DeployPoolListing().deployFrom(OTHER_RECORD, true);
        DeployStrategyFactory script = new DeployStrategyFactory();
        DeployStrategyFactory.Inputs memory i = script.readInputs(OTHER_RECORD);
        script.check(i);
        i.poolListing = address(0);
        vm.expectRevert(DeployStrategyFactory.DeployStrategyFactory__RecordInconsistent.selector);
        script.check(i);
        vm.removeFile(OTHER_RECORD);
    }

    function test_run_onlyOnBaseSepolia() public {
        DeployPoolListing script = new DeployPoolListing();
        vm.expectRevert(abi.encodeWithSelector(DeployPoolListing.DeployPoolListing__WrongChain.selector, block.chainid));
        script.run();
    }
}

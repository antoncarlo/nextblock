// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {DeployStack} from "../script/DeployStack.s.sol";
import {DeployLendingLayer} from "../script/DeployLendingLayer.s.sol";
import {DeployLeverageLayer} from "../script/DeployLeverageLayer.s.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {LendingMarket} from "../src/lending/LendingMarket.sol";

/// @title DeployLeverageLayerTest
/// @author Anton Carlo Santoro
/// @notice The script leaves a generation with its supply vault and Multiply eligible,
///         every vault but the collateral one lending free cash, and the deployer with
///         exactly the roles it had.
contract DeployLeverageLayerTest is Test, ProtocolRoleConstants {
    uint256 internal constant ANVIL_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    DeployStack internal stack;
    DeployLeverageLayer internal layer;
    LendingMarket internal market;
    InsuranceVault internal other;

    function setUp() public {
        stack = new DeployStack();
        stack.runWithConfig(ANVIL_PK, false, address(0));
        address deployer = vm.addr(ANVIL_PK);
        VaultFactory factory = stack.factory();
        address company = makeAddr("co");
        ProtocolRoles roles = stack.protocolRoles();
        vm.prank(deployer);
        roles.grantRole(AUTHORIZED_CEDANT_ROLE, company);
        vm.prank(deployer);
        other = InsuranceVault(factory.createDedicatedVault("Other", "nbOT", "Other", company, 2_000, 0));

        DeployLendingLayer lending = new DeployLendingLayer();
        lending.runWithConfig(
            ANVIL_PK,
            DeployLendingLayer.Generation({
                usdc: address(stack.usdc()),
                navOracle: address(stack.navOracle()),
                protocolRoles: address(stack.protocolRoles()),
                compliance: address(stack.compliance()),
                vault: address(stack.vault())
            }),
            makeAddr("fees"),
            false
        );
        market = LendingMarket(lending.market());
        layer = new DeployLeverageLayer();
    }

    function test_theLayerIsWiredAndTheRolesAreAsBefore() public {
        ProtocolRoles roles = stack.protocolRoles();
        address deployer = vm.addr(ANVIL_PK);
        bool hadKyc = roles.hasRole(KYC_OPERATOR_ROLE, deployer);

        VaultFactory factory = stack.factory();
        address custodian = makeAddr("custodian");
        layer.runWithConfig(ANVIL_PK, market, factory, custodian);

        assertEq(market.bondReserve(), address(layer.reserve()), "the market knows its bond book");
        assertEq(layer.reserve().custodian(), custodian);
        assertEq(address(layer.reserve().pool()), address(layer.supplyVault()), "the vaults count one by one");

        ComplianceRegistry compliance = stack.compliance();
        assertTrue(compliance.canReceive(address(layer.supplyVault())), "the supply vault may lend");
        assertTrue(compliance.canReceive(address(layer.multiply())), "Multiply may hold and borrow");
        assertEq(address(other.idleVenue()), address(layer.supplyVault()), "a vault lends its free cash");
        assertEq(other.idleMaxBps(), 2_500);
        assertEq(address(stack.vault().idleVenue()), address(0), "the collateral vault does not");
        assertEq(roles.hasRole(KYC_OPERATOR_ROLE, deployer), hadKyc, "the KYC role given back");
        assertEq(layer.multiply().targetLtvBps(), 5_000);
    }

    function test_aDeployerWithoutOwnerIsStoppedBeforeAnything() public {
        uint256 pk = 0xA11CE;
        VaultFactory factory = stack.factory();
        vm.expectRevert(abi.encodeWithSelector(DeployLeverageLayer.DeployLeverageLayer__NotOwner.selector, vm.addr(pk)));
        layer.runWithConfig(pk, market, factory, address(0));
    }

    function test_withoutACustodianThereIsNoBondBook() public {
        VaultFactory factory = stack.factory();
        layer.runWithConfig(ANVIL_PK, market, factory, address(0));
        assertEq(market.bondReserve(), address(0));
        assertEq(address(layer.reserve()), address(0));
    }
}

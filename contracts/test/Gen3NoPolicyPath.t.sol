// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {DeployStack} from "../script/DeployStack.s.sol";
import {ClaimReceipt} from "../src/ClaimReceipt.sol";

/// @title Gen3NoPolicyPath
/// @author Anton Carlo Santoro
/// @notice Generation 3 drops the per-policy path of the vault (pre-mainnet review,
///         finding N-11). The vault committed no capital through it: the total it
///         kept never moved. What it did carry was a second way to book premium,
///         outside the distributor's split, and a clock the owner could move.
///         A vault or a factory that still answers any of these calls has grown
///         the path back.
contract Gen3NoPolicyPathTest is Test {
    uint256 constant ANVIL_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    DeployStack internal deploy;

    function setUp() public {
        deploy = new DeployStack();
        deploy.runWithConfig(ANVIL_PK, false, address(0));
    }

    function _answers(address target, bytes memory call) internal view returns (bool ok) {
        (ok,) = target.staticcall(call);
    }

    /// @notice The vault has no policy function, no policy record and no policy clock.
    function test_vaultAnswersNoPolicyCall() public view {
        address vault = address(deploy.vault());

        assertFalse(_answers(vault, abi.encodeWithSignature("addPolicy(uint256,uint256)", 0, 1)), "addPolicy");
        assertFalse(_answers(vault, abi.encodeWithSignature("depositPremium(uint256,uint256)", 0, 1)), "depositPremium");
        assertFalse(_answers(vault, abi.encodeWithSignature("getVaultPolicy(uint256)", 0)), "getVaultPolicy");
        assertFalse(_answers(vault, abi.encodeWithSignature("getPolicyIds()")), "getPolicyIds");
        assertFalse(_answers(vault, abi.encodeWithSignature("policyIds(uint256)", 0)), "policyIds");
        assertFalse(_answers(vault, abi.encodeWithSignature("vaultPolicies(uint256)", 0)), "vaultPolicies");
        assertFalse(_answers(vault, abi.encodeWithSignature("policyAdded(uint256)", 0)), "policyAdded");
        assertFalse(_answers(vault, abi.encodeWithSignature("totalAllocationWeight()")), "totalAllocationWeight");
        assertFalse(_answers(vault, abi.encodeWithSignature("totalDeployedCapital()")), "totalDeployedCapital");
        assertFalse(_answers(vault, abi.encodeWithSignature("MAX_ACTIVE_POLICIES()")), "MAX_ACTIVE_POLICIES");
        assertFalse(_answers(vault, abi.encodeWithSignature("registry()")), "registry");
        assertFalse(_answers(vault, abi.encodeWithSignature("claimReceipt()")), "claimReceipt");
    }

    /// @notice The factory carries neither the policy registry nor the receipt.
    function test_factoryCarriesNeitherRegistryNorReceipt() public view {
        address factory = address(deploy.factory());

        assertFalse(_answers(factory, abi.encodeWithSignature("policyRegistry()")), "policyRegistry");
        assertFalse(_answers(factory, abi.encodeWithSignature("claimReceiptAddr()")), "claimReceiptAddr");
    }

    /// @notice Receipts are minted by the claim manager and by nothing else: not by a
    ///         vault, and no factory may add a minter.
    function test_onlyTheClaimManagerMintsReceipts() public view {
        ClaimReceipt receipts = deploy.claimReceipt();

        assertTrue(receipts.authorizedMinters(address(deploy.claimManager())), "the claim manager mints");
        assertFalse(receipts.authorizedMinters(address(deploy.vault())), "a vault does not");
        assertEq(receipts.registrar(), address(0), "nobody registers minters besides governance");
    }

    /// @notice The summary keeps its ten slots, so a reader written for the vaults
    ///         deployed before still decodes it.
    function test_summaryKeepsItsShape() public view {
        (bool ok, bytes memory ret) = address(deploy.vault()).staticcall(abi.encodeWithSignature("getVaultInfo()"));
        assertTrue(ok);
        // Ten head words, then the name: its length word and at least one word of text.
        assertGe(ret.length, 12 * 32);

        (ok, ret) = address(deploy.vault()).staticcall(abi.encodeWithSignature("getVaultAccounting()"));
        assertTrue(ok);
        assertEq(ret.length, 8 * 32, "eight words, as before");
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {ProtocolRoles} from "../../src/ProtocolRoles.sol";
import {ShareTimeLedger} from "../../src/ShareTimeLedger.sol";
import {ClaimReceipt} from "../../src/ClaimReceipt.sol";
import {AIAssessor} from "../../src/AIAssessor.sol";
import {ClaimManager} from "../../src/ClaimManager.sol";
import {VaultDeployer} from "../../src/VaultDeployer.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";

/// @title RegisteredVaultHelper
/// @author Anton Carlo Santoro
/// @notice Gives a fixture a vault the way the protocol makes one: through a
///         factory, so that the factory's list names it.
/// @dev The premium route sends the providers' share only to a vault the factory
///      created. A fixture that deployed its vault directly would be testing a
///      vault the protocol does not recognise, and could not bind a portfolio to
///      it. Nothing here stands in for a contract: the deployer, the factory and
///      the claim manager are the real ones.
abstract contract RegisteredVaultHelper is Test {
    struct RegisteredVaultParams {
        address usdc;
        address roles;
        address compliance;
        address portfolios;
        /// @dev The claim manager the factory binds into the vault. Zero deploys one.
        address claimManager;
        string name;
        string symbol;
        string vaultName;
        address manager;
        uint256 bufferRatioBps;
        uint256 managementFeeBps;
    }

    /// @notice Deploys a factory over the fixture's own registries and creates a vault through it.
    /// @dev Call while pranking an address that holds OWNER_ROLE and
    ///      UNDERWRITING_CURATOR_ROLE; `manager` must hold the curator role too.
    function _registeredVault(RegisteredVaultParams memory p)
        internal
        returns (VaultFactory factory, InsuranceVault vault)
    {
        ProtocolRoles roles = ProtocolRoles(p.roles);
        address claimManager = p.claimManager;
        if (claimManager == address(0)) {
            claimManager = address(
                new ClaimManager(
                    p.roles, p.portfolios, address(new AIAssessor(p.roles)), address(new ClaimReceipt(p.roles))
                )
            );
        }

        VaultDeployer deployer = new VaultDeployer();
        factory = new VaultFactory(
            p.usdc, p.roles, p.compliance, p.portfolios, address(deployer), claimManager, address(new ShareTimeLedger())
        );
        deployer.bindFactory(address(factory));
        // The factory binds the claim manager into the vault it creates, and may
        // do so only while it holds this role.
        bytes32 factoryRole = roles.VAULT_FACTORY_ROLE();
        roles.grantRole(factoryRole, address(factory));

        vault = InsuranceVault(
            factory.createVault(p.name, p.symbol, p.vaultName, p.manager, p.bufferRatioBps, p.managementFeeBps)
        );
    }
}

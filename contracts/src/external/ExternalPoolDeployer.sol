// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ExternalPoolVault} from "./ExternalPoolVault.sol";

/// @title ExternalPoolDeployer
/// @author Anton Carlo Santoro
/// @notice Holds the creation code of ExternalPoolVault, which does not fit in
///         PoolListing within the size a contract may have (EIP-170).
/// @dev Anyone may call it, and gains nothing: a vault counts only once the
///      PoolListing has created and recorded it.
contract ExternalPoolDeployer {
    /// @notice Create a vault.
    /// @param params Init parameters of the vault
    /// @return vault The vault created
    function deploy(ExternalPoolVault.InitParams calldata params) external returns (address vault) {
        vault = address(new ExternalPoolVault(params));
    }
}

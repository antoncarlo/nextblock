// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {StrategyVault} from "./StrategyVault.sol";

/// @title StrategyDeployer
/// @author Anton Carlo Santoro
/// @custom:security-contact info@nextblock.finance
/// @notice Holds the creation code of StrategyVault, which no longer fits in the
///         StrategyFactory within the size a contract may have (EIP-170), as
///         VaultDeployer does for the InsuranceVault.
/// @dev The StrategyFactory creates it in its own constructor, so the factory is
///      fixed at birth and is the only caller: every strategy still goes through
///      the factory's curator gate and registration. It holds no funds.
contract StrategyDeployer {
    /// @notice The StrategyFactory that created this deployer, its only caller.
    address public immutable factory;

    /// @notice Caller is not the factory.
    error StrategyDeployer__NotFactory(address caller);

    /// @notice The creator, the StrategyFactory, becomes the only caller.
    constructor() {
        factory = msg.sender;
    }

    /// @notice Create a strategy. Only the factory.
    /// @param params Init parameters of the strategy (its factory included)
    /// @return strategy The strategy created
    function deploy(StrategyVault.InitParams calldata params) external returns (address strategy) {
        if (msg.sender != factory) revert StrategyDeployer__NotFactory(msg.sender);
        strategy = address(new StrategyVault(params));
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ICapitalTerms
/// @author Anton Carlo Santoro
/// @custom:security-contact info@nextblock.finance
/// @notice What a strategy calls on the contract that keeps its capital terms.
interface ICapitalTerms {
    /// @notice The strategy put money on, or stays in, the treaty `vault` is raising for.
    ///         Starts the locks that waited for a cover and refuses what they do not cover.
    /// @param vault The treaty vault
    /// @param assets USDC committed, or worth of the shares that stay
    function onCommit(address vault, uint256 assets) external;
}

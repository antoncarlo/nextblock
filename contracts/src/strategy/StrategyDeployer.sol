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
///      The creation code lives in a contract of its own, after one STOP byte so that it
///      can never be called into: the deployer itself stays small however the strategy grows.
contract StrategyDeployer {
    /// @notice The StrategyFactory that created this deployer, its only caller.
    address public immutable factory;
    /// @notice Where the creation code of the strategy is kept.
    address public immutable codeStore;

    /// @notice Caller is not the factory.
    error StrategyDeployer__NotFactory(address caller);
    /// @notice The code store could not be created.
    error StrategyDeployer__CreateFailed();

    /// @notice The creator, the StrategyFactory, becomes the only caller.
    constructor() {
        factory = msg.sender;
        bytes memory code = type(StrategyVault).creationCode;
        // A store bigger than EIP-170 could not be created anyway; this also bounds the cast below.
        if (code.length + 1 > type(uint16).max) revert StrategyDeployer__CreateFailed();
        // Init code of the store: copy what follows these 12 bytes into memory and return it.
        // casting to 'uint16' is safe because the length was bounded just above
        // forge-lint: disable-next-line(unsafe-typecast)
        bytes memory init = abi.encodePacked(hex"61", uint16(code.length + 1), hex"80600c6000396000f3", hex"00", code);
        address store;
        assembly ("memory-safe") {
            store := create(0, add(init, 0x20), mload(init))
        }
        if (store == address(0)) revert StrategyDeployer__CreateFailed();
        codeStore = store;
    }

    /// @notice Create a strategy. Only the factory.
    /// @param params Init parameters of the strategy (its factory included)
    /// @return strategy The strategy created
    function deploy(StrategyVault.InitParams calldata params) external returns (address strategy) {
        if (msg.sender != factory) revert StrategyDeployer__NotFactory(msg.sender);
        address store = codeStore;
        uint256 size = store.code.length - 1;
        bytes memory creation = new bytes(size);
        // The creation code, after the STOP byte.
        assembly ("memory-safe") {
            extcodecopy(store, add(creation, 0x20), 1, size)
        }
        // Concatenation for CREATE, never hashed: no collision to fear.
        // forge-lint: disable-next-line(encode-packed-collision)
        bytes memory initcode = abi.encodePacked(creation, abi.encode(params));
        assembly ("memory-safe") {
            strategy := create(0, add(initcode, 0x20), mload(initcode))
            // The strategy says why it refused its parameters.
            if iszero(strategy) {
                let ptr := mload(0x40)
                returndatacopy(ptr, 0, returndatasize())
                revert(ptr, returndatasize())
            }
        }
    }
}

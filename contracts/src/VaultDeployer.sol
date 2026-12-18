// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {InsuranceVault} from "./InsuranceVault.sol";

/// @title VaultDeployer
/// @author Anton Carlo Santoro
/// @notice Single-purpose deployer that holds the `InsuranceVault` creation
///         code so the `VaultFactory` does not have to embed it.
///
///         WHY THIS EXISTS (EIP-170): a factory that executes
///         `new InsuranceVault(...)` embeds the vault's full creation code in
///         its own runtime bytecode. That pushed `VaultFactory` to 24,972 bytes,
///         above the 24,576-byte EIP-170 limit enforced on Base Sepolia
///         (found by the Phase 12 deployment dry run — local test EVMs do not
///         enforce the limit). Splitting creation into this contract keeps
///         both sides comfortably under the limit and makes the factory size
///         independent of future vault growth.
///
///         SECURITY: bind-once pattern. Only the bound `VaultFactory` can
///         deploy through this contract, so every vault still goes through the
///         factory's curator gating and registration. The deployer holds no
///         funds and has no other authority.
contract VaultDeployer {
    /// @notice Deployer admin allowed to bind the factory exactly once.
    address public immutable admin;

    /// @notice The only address allowed to call deploy() after binding.
    address public factory;

    /// @notice Emitted when the factory is bound (one-time).
    event FactoryBound(address indexed factory);
    /// @notice Emitted when a vault is deployed for the bound factory.
    event VaultDeployed(address indexed vault, address indexed factory);

    /// @notice Zero address/value or otherwise malformed parameters.
    error VaultDeployer__InvalidParams();
    /// @notice The factory binding is one-time.
    error VaultDeployer__AlreadyBound();
    /// @notice Caller is not the binding admin.
    error VaultDeployer__NotAdmin(address caller);
    /// @notice Caller is not the bound factory.
    error VaultDeployer__NotFactory(address caller);

    /// @notice Where the vault's creation code is kept: a contract whose code is the
    ///         creation code after one STOP byte, so it can never be called into.
    address public immutable codeStore;

    /// @notice Creating the vault failed.
    error VaultDeployer__CreateFailed();

    /// @notice Records the deployer as the one-time binding admin and stores the
    ///         vault's creation code in its own contract.
    /// @dev The creation code is in this constructor only, not in the deployer's
    ///      runtime code, so the deployer stays far under EIP-170 however the vault
    ///      grows: the vault's creation code alone must fit the limit.
    constructor() {
        admin = msg.sender;
        bytes memory code = type(InsuranceVault).creationCode;
        // A store bigger than EIP-170 could not be created anyway; this also bounds the cast below.
        if (code.length + 1 > type(uint16).max) revert VaultDeployer__CreateFailed();
        // Init code of the store: copy what follows these 12 bytes (the STOP byte and
        // the vault's creation code) into memory and return it as the store's code.
        // casting to 'uint16' is safe because the length was bounded just above
        // forge-lint: disable-next-line(unsafe-typecast)
        bytes memory init = abi.encodePacked(hex"61", uint16(code.length + 1), hex"80600c6000396000f3", hex"00", code);
        address store;
        assembly ("memory-safe") {
            store := create(0, add(init, 0x20), mload(init))
        }
        if (store == address(0)) revert VaultDeployer__CreateFailed();
        codeStore = store;
    }

    /// @notice Bind the factory. One-shot, admin only.
    function bindFactory(address factory_) external {
        if (msg.sender != admin) revert VaultDeployer__NotAdmin(msg.sender);
        if (factory_ == address(0)) revert VaultDeployer__InvalidParams();
        if (factory != address(0)) revert VaultDeployer__AlreadyBound();
        factory = factory_;
        emit FactoryBound(factory_);
    }

    /// @notice Deploy an InsuranceVault. Only the bound factory: vault creation
    ///         always passes through the factory's curator gate.
    function deploy(InsuranceVault.VaultInitParams memory params) external returns (address vault) {
        if (msg.sender != factory) revert VaultDeployer__NotFactory(msg.sender);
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
            vault := create(0, add(initcode, 0x20), mload(initcode))
        }
        if (vault == address(0)) revert VaultDeployer__CreateFailed();
        emit VaultDeployed(vault, msg.sender);
    }
}

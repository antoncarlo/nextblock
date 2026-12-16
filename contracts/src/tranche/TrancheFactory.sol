// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

import {IVaultList} from "../external/PoolListing.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../ProtocolRoles.sol";
import {TrancheDeployer} from "./TrancheDeployer.sol";
import {TranchePool} from "./TranchePool.sol";

/// @title TrancheFactory
/// @author Anton Carlo Santoro
/// @notice Creates the senior and junior shares of a vault, and answers which
///         vaults the strategies may buy: the protocol's own, those of the listed
///         partner pools, and the classes created here.
/// @dev A pool works once governance has screened it as a holder and bound the
///      redemption queues of its two classes. A class cannot be split again.
contract TrancheFactory is ProtocolRoleConstants {
    /// @notice Central protocol access manager.
    ProtocolRoles public immutable protocolRoles;
    /// @notice Registry screening the holders.
    address public immutable complianceRegistry;
    /// @notice Protocol ShareTimeLedger.
    address public immutable shareLedger;
    /// @notice The vaults that may be split: the PoolListing, which names our own too.
    IVaultList public immutable vaultList;

    /// @notice Creates the pools.
    TrancheDeployer public immutable deployer;

    address[] internal _pools;
    /// @notice Shares of a class created here.
    mapping(address => bool) public isTranche;

    /// @notice A vault was split in two classes.
    event TranchesCreated(
        address indexed pool, address indexed underlying, address senior, address junior, TranchePool.Terms terms
    );

    /// @notice Malformed parameters.
    error TrancheFactory__InvalidParams();
    /// @notice Caller lacks the role.
    error TrancheFactory__Unauthorized(address caller);
    /// @notice The address is not a vault that can be split.
    error TrancheFactory__NotAVault(address vault);

    /// @param protocolRoles_ Central access manager
    /// @param complianceRegistry_ Registry screening the holders
    /// @param shareLedger_ Protocol ShareTimeLedger
    /// @param vaultList_ The vaults that may be split
    /// @param deployer_ Creates the pools
    constructor(
        address protocolRoles_,
        address complianceRegistry_,
        address shareLedger_,
        address vaultList_,
        address deployer_
    ) {
        if (
            protocolRoles_ == address(0) || complianceRegistry_ == address(0) || shareLedger_ == address(0)
                || vaultList_ == address(0) || deployer_ == address(0)
        ) revert TrancheFactory__InvalidParams();
        protocolRoles = ProtocolRoles(protocolRoles_);
        complianceRegistry = complianceRegistry_;
        shareLedger = shareLedger_;
        vaultList = IVaultList(vaultList_);
        deployer = TrancheDeployer(deployer_);
    }

    /// @notice Split a vault. Only OWNER_ROLE.
    /// @param underlying A vault of ours or of a listed pool
    /// @param name Name of the pair: " Senior" and " Junior" are added
    /// @param symbol Symbol of the pair: "-SR" and "-JR" are added
    /// @param terms What is fixed for good
    /// @return pool The pool created
    function createTranches(
        address underlying,
        string calldata name,
        string calldata symbol,
        TranchePool.Terms calldata terms
    ) external returns (TranchePool pool) {
        if (!protocolRoles.hasRole(OWNER_ROLE, msg.sender)) {
            revert TrancheFactory__Unauthorized(msg.sender);
        }
        if (bytes(name).length == 0 || bytes(symbol).length == 0) revert TrancheFactory__InvalidParams();
        if (!vaultList.isVault(underlying)) revert TrancheFactory__NotAVault(underlying);
        pool = deployer.deploy(
            TranchePool.InitParams({
                underlying: IERC4626(underlying),
                protocolRoles: address(protocolRoles),
                registry: complianceRegistry,
                shareLedger: shareLedger,
                seniorName: string.concat(name, " Senior"),
                seniorSymbol: string.concat(symbol, "-SR"),
                juniorName: string.concat(name, " Junior"),
                juniorSymbol: string.concat(symbol, "-JR"),
                terms: terms
            })
        );
        _pools.push(address(pool));
        address senior = address(pool.senior());
        address junior = address(pool.junior());
        isTranche[senior] = true;
        isTranche[junior] = true;
        emit TranchesCreated(address(pool), underlying, senior, junior, terms);
    }

    /// @notice True for every vault a strategy may buy.
    /// @param vault Address asked about
    function isVault(address vault) external view returns (bool) {
        return isTranche[vault] || vaultList.isVault(vault);
    }

    /// @notice The pools created.
    function pools() external view returns (address[] memory) {
        return _pools;
    }
}

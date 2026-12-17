// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ProtocolRoles, ProtocolRoleConstants} from "../ProtocolRoles.sol";
import {StrategyDeployer} from "./StrategyDeployer.sol";
import {StrategyVault} from "./StrategyVault.sol";

/// @title StrategyFactory
/// @author Anton Carlo Santoro
/// @custom:security-contact info@nextblock.finance
/// @notice Creates syndicate strategies (StrategyVault, nbST) and publishes them.
///         A syndicate (UNDERWRITING_CURATOR_ROLE) creates a strategy in Draft with
///         its mandate frozen at creation. Publication opens the funding and is
///         possible only after the strategy's simulation has been attested
///         on-chain by a holder of SIMULATION_ATTESTER_ROLE: the account that
///         delivers the Wavenure simulation. Until that role is granted, no
///         strategy can be published.
/// @dev After creation, and before the strategy can buy nbRV, governance must:
///      whitelist the strategy in the ComplianceRegistry with its KYC expiry
///      (KYC_OPERATOR_ROLE); deploy a RedemptionQueue for it, approve the queue
///      as a venue and bind it with setExitQueue (OWNER_ROLE, through the timelock).
contract StrategyFactory is ProtocolRoleConstants {
    /// @notice Role of the account that attests a strategy's simulation report.
    bytes32 public constant SIMULATION_ATTESTER_ROLE = keccak256("SIMULATION_ATTESTER_ROLE");

    /// @notice Central protocol access manager.
    ProtocolRoles public immutable protocolRoles;
    /// @notice USDC on Base.
    address public immutable asset;
    /// @notice Registry screening every nbST holder.
    address public immutable complianceRegistry;
    /// @notice Protocol ShareTimeLedger.
    address public immutable shareLedger;
    /// @notice VaultFactory whose vaults strategies may hold.
    address public immutable vaultFactory;
    /// @notice Holds the StrategyVault creation code (EIP-170); only this factory calls it.
    StrategyDeployer public immutable deployer;

    /// @notice Every strategy created, in order.
    address[] public strategies;
    /// @notice True for a strategy created here.
    mapping(address => bool) public isStrategy;
    /// @notice Attested simulation report digest per strategy (zero until attested).
    mapping(address => bytes32) public simulationReport;

    /// @notice A strategy was created in Draft.
    event StrategyCreated(
        address indexed strategy,
        address indexed syndicate,
        bytes32 indexed sheetHash,
        string name,
        string symbol,
        StrategyVault.Mandate mandate
    );
    /// @notice A strategy's simulation report was attested.
    event SimulationAttested(address indexed strategy, address indexed attester, bytes32 reportHash);
    /// @notice A strategy was published and its funding opened.
    event StrategyPublished(address indexed strategy, bytes32 reportHash);

    /// @notice Malformed parameters.
    error StrategyFactory__InvalidParams();
    /// @notice Caller lacks the role.
    error StrategyFactory__Unauthorized(address caller, bytes32 role);
    /// @notice Unknown strategy.
    error StrategyFactory__UnknownStrategy(address strategy);
    /// @notice Only the strategy's syndicate may publish it.
    error StrategyFactory__NotSyndicate(address caller);
    /// @notice No attested simulation: the strategy cannot be published.
    error StrategyFactory__SimulationMissing(address strategy);
    /// @notice The strategy is no longer a Draft.
    error StrategyFactory__NotDraft(address strategy);

    modifier onlyRole(bytes32 role) {
        if (!protocolRoles.hasRole(role, msg.sender)) revert StrategyFactory__Unauthorized(msg.sender, role);
        _;
    }

    /// @param protocolRoles_ ProtocolRoles
    /// @param asset_ USDC
    /// @param complianceRegistry_ ComplianceRegistry
    /// @param shareLedger_ ShareTimeLedger
    /// @param vaultFactory_ VaultFactory
    constructor(
        address protocolRoles_,
        address asset_,
        address complianceRegistry_,
        address shareLedger_,
        address vaultFactory_
    ) {
        if (
            protocolRoles_ == address(0) || asset_ == address(0) || complianceRegistry_ == address(0)
                || shareLedger_ == address(0) || vaultFactory_ == address(0)
        ) revert StrategyFactory__InvalidParams();
        protocolRoles = ProtocolRoles(protocolRoles_);
        asset = asset_;
        complianceRegistry = complianceRegistry_;
        shareLedger = shareLedger_;
        vaultFactory = vaultFactory_;
        deployer = new StrategyDeployer();
    }

    /// @notice Create a strategy in Draft. The caller is its syndicate.
    /// @param name nbST token name
    /// @param symbol nbST token symbol
    /// @param feeRecipient Receiver of the fees (must be a screened holder for fees to accrue)
    /// @param mandate The mandate, frozen from now on
    /// @return strategy The new StrategyVault
    function createStrategy(
        string calldata name,
        string calldata symbol,
        address feeRecipient,
        StrategyVault.Mandate calldata mandate
    ) external onlyRole(UNDERWRITING_CURATOR_ROLE) returns (address strategy) {
        if (bytes(name).length == 0 || bytes(symbol).length == 0) revert StrategyFactory__InvalidParams();
        strategy = deployer.deploy(
                StrategyVault.InitParams({
                    asset: IERC20(asset),
                    name: name,
                    symbol: symbol,
                    protocolRoles: address(protocolRoles),
                    registry: complianceRegistry,
                    shareLedger: shareLedger,
                    vaultFactory: vaultFactory,
                    syndicate: msg.sender,
                    feeRecipient: feeRecipient,
                    factory: address(this),
                    mandate: mandate
                })
        );
        strategies.push(strategy);
        isStrategy[strategy] = true;
        emit StrategyCreated(strategy, msg.sender, mandate.sheetHash, name, symbol, mandate);
    }

    /// @notice Attest the simulation report of a Draft strategy. Only SIMULATION_ATTESTER_ROLE.
    ///         A later attestation replaces an earlier one while the strategy is a Draft.
    /// @param strategy A Draft strategy
    /// @param reportHash Digest of the simulation report
    function attestSimulation(address strategy, bytes32 reportHash) external onlyRole(SIMULATION_ATTESTER_ROLE) {
        if (!isStrategy[strategy]) revert StrategyFactory__UnknownStrategy(strategy);
        if (reportHash == bytes32(0)) revert StrategyFactory__InvalidParams();
        if (StrategyVault(strategy).status() != StrategyVault.Status.Draft) revert StrategyFactory__NotDraft(strategy);
        simulationReport[strategy] = reportHash;
        emit SimulationAttested(strategy, msg.sender, reportHash);
    }

    /// @notice Publish a strategy: its funding opens. Only its syndicate, and only
    ///         with an attested simulation.
    /// @param strategy A Draft strategy
    function publish(address strategy) external {
        if (!isStrategy[strategy]) revert StrategyFactory__UnknownStrategy(strategy);
        if (StrategyVault(strategy).syndicate() != msg.sender) revert StrategyFactory__NotSyndicate(msg.sender);
        bytes32 reportHash = simulationReport[strategy];
        if (reportHash == bytes32(0)) revert StrategyFactory__SimulationMissing(strategy);
        emit StrategyPublished(strategy, reportHash);
        StrategyVault(strategy).publish(reportHash);
    }

    /// @notice Every strategy created.
    function getStrategies() external view returns (address[] memory) {
        return strategies;
    }

    /// @notice Number of strategies created.
    function strategyCount() external view returns (uint256) {
        return strategies.length;
    }
}

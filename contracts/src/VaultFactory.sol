// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {InsuranceVault} from "./InsuranceVault.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "./ProtocolRoles.sol";
import {VaultDeployer} from "./VaultDeployer.sol";

/// @title VaultFactory
/// @notice Deploys and tracks InsuranceVault instances.
/// @dev Infrastructure addresses (settlement asset, registries, claim manager) are
///      set once and shared by all vaults created through this factory.
///      Permissioned: only UNDERWRITING_CURATOR_ROLE can create a vault, and the
///      designated vault manager must also hold UNDERWRITING_CURATOR_ROLE.
///      Ownable is retained ONLY for owner() ABI compatibility; no function is
///      gated by onlyOwner.
contract VaultFactory is Ownable, ProtocolRoleConstants {
    // --- Immutables ---
    /// @notice Settlement asset for every vault: USDC.
    address public immutable asset;
    /// @notice ClaimManager bound into every vault at creation, so no vault is
    ///         ever born unable to settle a claim. Governance can rebind a single
    ///         vault afterwards through `InsuranceVault.setClaimManager`.
    address public immutable claimManagerAddr;

    /// @notice Central protocol access manager (on-chain RBAC).
    ProtocolRoles public immutable protocolRoles;

    /// @notice Compliance registry shared by all vaults (nbUSDC gating).
    address public immutable complianceRegistry;

    /// @notice Institutional portfolio registry shared by all vaults.
    address public immutable portfolioRegistry;

    /// @notice External deployer holding the vault creation code (EIP-170:
    ///         keeps this factory's runtime bytecode under the 24,576B limit).
    VaultDeployer public immutable vaultDeployer;

    /// @notice The ledger every vault of this factory reports its share movements
    ///         to, from its first share: a vault cannot be created without one.
    address public immutable shareLedger;

    // --- State ---
    /// @notice All vaults deployed by this factory.
    address[] public deployedVaults;
    /// @notice Factory-deployed vault flag.
    mapping(address => bool) public isVault;
    /// @notice Yearly management fee of a new vault whose creator names none, in bps.
    uint256 public defaultManagementFeeBps;
    /// @notice Performance fee every new vault is created with: share of the gain above the hurdle, in bps.
    uint256 public performanceFeeBps;
    /// @notice Yearly hurdle every new vault is created with, in bps.
    uint256 public hurdleBps;

    /// @dev The vault's own ceilings (InsuranceVault), repeated so the setter refuses what no vault would take.
    uint256 private constant MAX_MANAGEMENT_FEE_BPS = 1_000;
    uint256 private constant MAX_PERFORMANCE_FEE_BPS = 3_000;
    uint256 private constant MAX_HURDLE_BPS = 2_000;

    // --- Events ---
    /// @notice Emitted when a new vault is deployed.
    event VaultCreated(
        address indexed vault,
        string name,
        string symbol,
        string vaultName,
        address indexed vaultManager,
        uint256 bufferRatioBps,
        uint256 managementFeeBps
    );

    /// @notice Emitted, after `VaultCreated`, when the new vault is dedicated to one company.
    event DedicatedVaultCreated(address indexed vault, address indexed cedant);
    /// @notice Emitted when governance sets the fees every new vault is created with.
    event FeeDefaultsSet(uint256 managementFeeBps, uint256 performanceFeeBps, uint256 hurdleBps);

    // --- Errors ---
    /// @notice Zero address/value or otherwise malformed parameters.
    error VaultFactory__InvalidParams();
    /// @notice Caller lacks the required ProtocolRoles role.
    error VaultFactory__UnauthorizedRole(address caller, bytes32 role);
    /// @notice The vault manager must hold the curator role.
    error VaultFactory__ManagerNotCurator(address manager);

    /// @notice A vault is dedicated only to an authorised cedant.
    error VaultFactory__NotACedant(address cedant);
    /// @notice The company a vault is dedicated to may not also be an Underwriting Curator.
    error VaultFactory__CedantIsCurator(address cedant);

    // --- Modifiers ---
    /// @dev Reverts unless msg.sender holds `role` in the central ProtocolRoles manager.
    modifier onlyProtocolRole(bytes32 role) {
        if (!protocolRoles.hasRole(role, msg.sender)) {
            revert VaultFactory__UnauthorizedRole(msg.sender, role);
        }
        _;
    }

    /// @notice Wires the shared dependencies for all future vaults.
    constructor(
        address asset_,
        address protocolRoles_,
        address complianceRegistry_,
        address portfolioRegistry_,
        address vaultDeployer_,
        address claimManager_,
        address shareLedger_
    ) Ownable(msg.sender) {
        if (
            asset_ == address(0) || protocolRoles_ == address(0) || complianceRegistry_ == address(0)
                || portfolioRegistry_ == address(0) || vaultDeployer_ == address(0) || claimManager_ == address(0)
                || shareLedger_ == address(0)
        ) {
            revert VaultFactory__InvalidParams();
        }
        vaultDeployer = VaultDeployer(vaultDeployer_);
        asset = asset_;
        claimManagerAddr = claimManager_;
        shareLedger = shareLedger_;
        protocolRoles = ProtocolRoles(protocolRoles_);
        complianceRegistry = complianceRegistry_;
        portfolioRegistry = portfolioRegistry_;
    }

    /// @notice Create a new InsuranceVault with the specified parameters.
    ///         Permissioned: caller must hold UNDERWRITING_CURATOR_ROLE, and the
    ///         designated vault manager must also hold UNDERWRITING_CURATOR_ROLE.
    ///         msg.sender becomes vault owner.
    /// @param name Share token name (e.g., "NextBlock Balanced Core")
    /// @param symbol Share token symbol (e.g., "nxbBAL")
    /// @param vaultName Display name for the vault
    /// @param vaultManager_ Address of the vault manager (Underwriting Curator)
    /// @param bufferRatioBps_ Buffer ratio in basis points (e.g., 2000 = 20%)
    /// @param managementFeeBps_ Annual management fee in basis points (e.g., 50 = 0.5%)
    /// @return vault The address of the newly deployed vault
    function createVault(
        string memory name,
        string memory symbol,
        string memory vaultName,
        address vaultManager_,
        uint256 bufferRatioBps_,
        uint256 managementFeeBps_
    ) external onlyProtocolRole(UNDERWRITING_CURATOR_ROLE) returns (address vault) {
        if (vaultManager_ == address(0)) revert VaultFactory__InvalidParams();
        if (!protocolRoles.hasRole(UNDERWRITING_CURATOR_ROLE, vaultManager_)) {
            revert VaultFactory__ManagerNotCurator(vaultManager_);
        }
        vault = _create(name, symbol, vaultName, vaultManager_, address(0), bufferRatioBps_, managementFeeBps_);
    }

    /// @notice Create a vault with no syndicate, to be taken into curation later.
    ///         Permissioned: OWNER_ROLE. The protocol provisions the capacity; a
    ///         syndicate is appointed afterwards through
    ///         `InsuranceVault.assignSyndicate`, which is itself owner-gated and
    ///         one-way.
    /// @param name Share token name
    /// @param symbol Share token symbol
    /// @param vaultName Display name for the vault
    /// @param bufferRatioBps_ Buffer ratio in basis points
    /// @param managementFeeBps_ Annual management fee in basis points
    /// @return vault The address of the newly deployed, uncurated vault
    function createUnassignedVault(
        string memory name,
        string memory symbol,
        string memory vaultName,
        uint256 bufferRatioBps_,
        uint256 managementFeeBps_
    ) external onlyProtocolRole(OWNER_ROLE) returns (address vault) {
        vault = _create(name, symbol, vaultName, address(0), address(0), bufferRatioBps_, managementFeeBps_);
    }

    /// @notice Create a vault dedicated to one company: only its portfolios can
    ///         be bound to it, only it pays premium there. Permissioned:
    ///         OWNER_ROLE. The vault is born with no syndicate, like an
    ///         unassigned one, and the dedication can never be changed.
    /// @dev The company must be an authorised cedant and must not be a curator:
    ///      whoever cedes the risk does not approve it. The money in the vault
    ///      stays the providers': approving the company's portfolios and claims
    ///      remains with the curators, the committee and the Sentinel.
    /// @param name Share token name
    /// @param symbol Share token symbol
    /// @param vaultName Display name for the vault
    /// @param cedant The company the vault is dedicated to
    /// @param bufferRatioBps_ Buffer ratio in basis points
    /// @param managementFeeBps_ Annual management fee in basis points
    /// @return vault The address of the newly deployed, dedicated vault
    function createDedicatedVault(
        string memory name,
        string memory symbol,
        string memory vaultName,
        address cedant,
        uint256 bufferRatioBps_,
        uint256 managementFeeBps_
    ) external onlyProtocolRole(OWNER_ROLE) returns (address vault) {
        if (cedant == address(0)) revert VaultFactory__InvalidParams();
        if (!protocolRoles.hasRole(AUTHORIZED_CEDANT_ROLE, cedant)) revert VaultFactory__NotACedant(cedant);
        if (protocolRoles.hasRole(UNDERWRITING_CURATOR_ROLE, cedant)) revert VaultFactory__CedantIsCurator(cedant);
        vault = _create(name, symbol, vaultName, address(0), cedant, bufferRatioBps_, managementFeeBps_);
        emit DedicatedVaultCreated(vault, cedant);
    }

    /// @dev Shared deployment path. The caller validates the manager; everything
    ///      below holds for an assigned and an unassigned vault alike.
    function _create(
        string memory name,
        string memory symbol,
        string memory vaultName,
        address vaultManager_,
        address dedicatedCedant_,
        uint256 bufferRatioBps_,
        uint256 managementFeeBps_
    ) internal returns (address vault) {
        if (bufferRatioBps_ > BASIS_POINTS) revert VaultFactory__InvalidParams();
        if (managementFeeBps_ > BASIS_POINTS) revert VaultFactory__InvalidParams();
        // The protocol's management fee applies when the creator names none.
        if (managementFeeBps_ == 0) managementFeeBps_ = defaultManagementFeeBps;

        address newVault = vaultDeployer.deploy(
            InsuranceVault.VaultInitParams({
                asset: IERC20(asset),
                name: name,
                symbol: symbol,
                vaultName: vaultName,
                owner: msg.sender, // owner of the vault = caller
                vaultManager: vaultManager_,
                dedicatedCedant: dedicatedCedant_,
                shareLedger: shareLedger,
                bufferRatioBps: bufferRatioBps_,
                managementFeeBps: managementFeeBps_,
                performanceFeeBps: performanceFeeBps,
                hurdleBps: hurdleBps,
                protocolRoles: address(protocolRoles),
                complianceRegistry: complianceRegistry,
                portfolioRegistry: portfolioRegistry
            })
        );

        vault = newVault;
        deployedVaults.push(vault);
        isVault[vault] = true;

        // Bind the claim path before the vault can take a single deposit. Without
        // this the vault is born with `claimManager == address(0)`, an
        // `onlyClaimManager` gate that admits nobody, and no view that says so —
        // it accepts LP capital against cover it can never pay. The factory holds
        // VAULT_FACTORY_ROLE, which `setClaimManager` accepts only while the slot
        // is empty, so this can bootstrap but never displace governance's choice.
        InsuranceVault(vault).setClaimManager(claimManagerAddr);

        emit VaultCreated(vault, name, symbol, vaultName, vaultManager_, bufferRatioBps_, managementFeeBps_);
    }

    /// @notice Set the fees of the vaults created from now on. Vaults already created keep
    ///         theirs: a vault's fees are fixed when it is created.
    /// @dev Only OWNER_ROLE. The vault's own ceilings apply when a vault is created; they are
    ///      checked here too, so a value no vault would accept cannot be set.
    /// @param managementFeeBps_ Yearly management fee used when the creator names none, in bps
    /// @param performanceFeeBps_ Share of the gain above the hurdle taken as performance fee, in bps
    /// @param hurdleBps_ Yearly return below which no performance fee is due, in bps
    function setFeeDefaults(uint256 managementFeeBps_, uint256 performanceFeeBps_, uint256 hurdleBps_)
        external
        onlyProtocolRole(OWNER_ROLE)
    {
        if (
            managementFeeBps_ > MAX_MANAGEMENT_FEE_BPS || performanceFeeBps_ > MAX_PERFORMANCE_FEE_BPS
                || hurdleBps_ > MAX_HURDLE_BPS
        ) revert VaultFactory__InvalidParams();
        defaultManagementFeeBps = managementFeeBps_;
        performanceFeeBps = performanceFeeBps_;
        hurdleBps = hurdleBps_;
        emit FeeDefaultsSet(managementFeeBps_, performanceFeeBps_, hurdleBps_);
    }

    /// @notice Get all deployed vault addresses.
    function getVaults() external view returns (address[] memory) {
        return deployedVaults;
    }

    /// @notice Get the number of deployed vaults.
    function getVaultCount() external view returns (uint256) {
        return deployedVaults.length;
    }

    // --- Internal ---
    uint256 private constant BASIS_POINTS = 10_000;
}

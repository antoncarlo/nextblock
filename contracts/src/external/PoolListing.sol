// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

import {IComplianceRegistry} from "../ComplianceRegistry.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../ProtocolRoles.sol";
import {ExternalPoolDeployer} from "./ExternalPoolDeployer.sol";
import {ExternalPoolVault} from "./ExternalPoolVault.sol";

/// @notice The list of vaults the protocol created, as the strategies read it.
interface IVaultList {
    /// @notice True for a vault the factory created.
    function isVault(address vault) external view returns (bool);
}

/// @title PoolListing
/// @author Anton Carlo Santoro
/// @notice Where another reinsurance protocol brings its pool to NextBlock.
///         1. A screened entity proposes its pool, with the digest of its documents.
///         2. An Underwriting Curator records the digest of the assessment.
///         3. Governance lists it with its limits: a vault is created for it.
///         The listing holds no funds and gives the proposer no power over the vault.
/// @dev It answers isVault for the protocol's own vaults and for the listed ones,
///      so a StrategyFactory built on it makes strategies that can buy both. A
///      listed vault stays a vault when it closes: strategies must be able to
///      leave it, and it takes no deposit by itself.
contract PoolListing is ProtocolRoleConstants {
    // --- Types ---

    /// @notice Where a proposal is.
    enum Status {
        None,
        Proposed,
        Assessed,
        Listed,
        Rejected
    }

    /// @notice A pool brought by another protocol.
    struct Listing {
        address pool; // ERC-4626 vault in USDC on this chain
        address proposer; // screened entity that brought it
        Status status;
        uint64 updatedAt;
        address assessor; // curator who signed the assessment
        address vault; // NextBlock vault created for it
        bytes32 documentsHash; // digest of what the proposer sent
        bytes32 assessmentHash; // digest of the curator's assessment
    }

    // --- Immutables ---

    /// @notice Central protocol access manager.
    ProtocolRoles public immutable protocolRoles;
    /// @notice USDC.
    address public immutable asset;
    /// @notice Registry screening proposers and holders.
    IComplianceRegistry public immutable complianceRegistry;
    /// @notice Protocol ShareTimeLedger.
    address public immutable shareLedger;
    /// @notice The factory of the protocol's own vaults.
    IVaultList public immutable vaultFactory;
    /// @notice The PremiumDistributor, whose protocol fee the listed vaults charge too.
    address public immutable premiumDistributor;
    /// @notice Creates the vaults.
    ExternalPoolDeployer public immutable deployer;

    // --- State ---

    Listing[] internal _listings;
    /// @notice Vaults created for listed pools.
    mapping(address => bool) public isExternalVault;
    /// @notice Pools with a proposal open or listed: one at a time.
    mapping(address => bool) public poolInUse;

    // --- Events ---

    /// @notice A screened entity proposed its pool.
    event PoolProposed(uint256 indexed id, address indexed pool, address indexed proposer, bytes32 documentsHash);
    /// @notice A curator signed the assessment of a pool.
    event PoolAssessed(uint256 indexed id, address indexed assessor, bytes32 assessmentHash);
    /// @notice Governance listed a pool and its vault was created.
    event PoolListed(uint256 indexed id, address indexed pool, address indexed vault, ExternalPoolVault.Limits limits);
    /// @notice A proposal was turned down or withdrawn.
    event PoolRejected(uint256 indexed id, address indexed by);

    // --- Errors ---

    /// @notice Malformed parameters.
    error PoolListing__InvalidParams();
    /// @notice Caller lacks the role.
    error PoolListing__Unauthorized(address caller);
    /// @notice The proposal is not where this step needs it.
    error PoolListing__WrongStatus(uint256 id, Status status);
    /// @notice The address is not a pool that can be listed.
    error PoolListing__NotAPool(address pool);
    /// @notice The pool is already proposed or listed.
    error PoolListing__PoolInUse(address pool);
    /// @notice Who proposed a pool cannot assess it.
    error PoolListing__SelfAssessment(address caller);

    // --- Constructor ---

    /// @param protocolRoles_ Central access manager
    /// @param asset_ USDC
    /// @param complianceRegistry_ Registry screening proposers and holders
    /// @param shareLedger_ Protocol ShareTimeLedger
    /// @param vaultFactory_ Factory of the protocol's own vaults
    /// @param premiumDistributor_ Where the protocol fee is set
    /// @param deployer_ Creates the vaults
    constructor(
        address protocolRoles_,
        address asset_,
        address complianceRegistry_,
        address shareLedger_,
        address vaultFactory_,
        address premiumDistributor_,
        address deployer_
    ) {
        if (
            protocolRoles_ == address(0) || asset_ == address(0) || complianceRegistry_ == address(0)
                || shareLedger_ == address(0) || vaultFactory_ == address(0) || premiumDistributor_ == address(0)
                || deployer_ == address(0)
        ) revert PoolListing__InvalidParams();
        protocolRoles = ProtocolRoles(protocolRoles_);
        asset = asset_;
        complianceRegistry = IComplianceRegistry(complianceRegistry_);
        shareLedger = shareLedger_;
        vaultFactory = IVaultList(vaultFactory_);
        premiumDistributor = premiumDistributor_;
        deployer = ExternalPoolDeployer(deployer_);
    }

    // --- The three steps ---

    /// @notice Propose a pool. Any entity that passed the identity check may.
    /// @param pool ERC-4626 vault in USDC on this chain
    /// @param documentsHash Digest of the documents sent to the curators
    /// @return id Identifier of the proposal
    function propose(address pool, bytes32 documentsHash) external returns (uint256 id) {
        complianceRegistry.requireCanReceive(msg.sender);
        if (documentsHash == bytes32(0)) revert PoolListing__InvalidParams();
        // A vault of ours inside a vault of ours would count the same capital twice.
        if (pool.code.length == 0 || isVault(pool)) revert PoolListing__NotAPool(pool);
        if (IERC4626(pool).asset() != asset) revert PoolListing__NotAPool(pool);
        if (poolInUse[pool]) revert PoolListing__PoolInUse(pool);
        poolInUse[pool] = true;
        id = _listings.length;
        _listings.push(
            Listing({
                pool: pool,
                proposer: msg.sender,
                status: Status.Proposed,
                updatedAt: uint64(block.timestamp),
                assessor: address(0),
                vault: address(0),
                documentsHash: documentsHash,
                assessmentHash: bytes32(0)
            })
        );
        emit PoolProposed(id, pool, msg.sender, documentsHash);
    }

    /// @notice Record the assessment of a proposed pool. Only a curator, and not
    ///         the one who proposed it.
    /// @param id Proposal
    /// @param assessmentHash Digest of the assessment
    function assess(uint256 id, bytes32 assessmentHash) external {
        if (!protocolRoles.hasRole(UNDERWRITING_CURATOR_ROLE, msg.sender)) {
            revert PoolListing__Unauthorized(msg.sender);
        }
        if (assessmentHash == bytes32(0)) revert PoolListing__InvalidParams();
        Listing storage l = _at(id, Status.Proposed);
        if (l.proposer == msg.sender) revert PoolListing__SelfAssessment(msg.sender);
        l.status = Status.Assessed;
        l.assessor = msg.sender;
        l.assessmentHash = assessmentHash;
        l.updatedAt = uint64(block.timestamp);
        emit PoolAssessed(id, msg.sender, assessmentHash);
    }

    /// @notice List an assessed pool: creates its vault. Only OWNER_ROLE. The vault
    ///         takes no deposit until governance binds its redemption queue.
    /// @param id Proposal
    /// @param name Name of the vault's shares
    /// @param symbol Symbol of the vault's shares
    /// @param managementFeeBps Yearly management fee, under the ceiling of our own vaults
    /// @param limits What the vault may do with the pool
    /// @return vault The vault created
    function list(
        uint256 id,
        string calldata name,
        string calldata symbol,
        uint256 managementFeeBps,
        ExternalPoolVault.Limits calldata limits
    ) external returns (address vault) {
        if (!protocolRoles.hasRole(OWNER_ROLE, msg.sender)) {
            revert PoolListing__Unauthorized(msg.sender);
        }
        if (bytes(name).length == 0 || bytes(symbol).length == 0) revert PoolListing__InvalidParams();
        Listing storage l = _at(id, Status.Assessed);
        l.status = Status.Listed;
        l.updatedAt = uint64(block.timestamp);
        vault = deployer.deploy(
            ExternalPoolVault.InitParams({
                pool: IERC4626(l.pool),
                name: name,
                symbol: symbol,
                protocolRoles: address(protocolRoles),
                registry: address(complianceRegistry),
                shareLedger: shareLedger,
                premiumDistributor: premiumDistributor,
                managementFeeBps: managementFeeBps,
                limits: limits
            })
        );
        // The pool is asked for its asset twice, at proposal and here.
        if (ExternalPoolVault(vault).asset() != asset) revert PoolListing__NotAPool(l.pool);
        l.vault = vault;
        isExternalVault[vault] = true;
        emit PoolListed(id, l.pool, vault, limits);
    }

    /// @notice Turn a proposal down, or withdraw one's own, before it is listed.
    /// @param id Proposal
    function reject(uint256 id) external {
        if (id >= _listings.length) revert PoolListing__InvalidParams();
        Listing storage l = _listings[id];
        if (
            msg.sender != l.proposer && !protocolRoles.hasRole(UNDERWRITING_CURATOR_ROLE, msg.sender)
                && !protocolRoles.hasRole(OWNER_ROLE, msg.sender)
        ) revert PoolListing__Unauthorized(msg.sender);
        if (l.status != Status.Proposed && l.status != Status.Assessed) revert PoolListing__WrongStatus(id, l.status);
        l.status = Status.Rejected;
        l.updatedAt = uint64(block.timestamp);
        poolInUse[l.pool] = false;
        emit PoolRejected(id, msg.sender);
    }

    // --- Views ---

    /// @notice True for the protocol's own vaults and for those of listed pools.
    /// @param vault Address asked about
    function isVault(address vault) public view returns (bool) {
        return isExternalVault[vault] || vaultFactory.isVault(vault);
    }

    /// @notice A proposal.
    /// @param id Proposal
    function listing(uint256 id) external view returns (Listing memory) {
        if (id >= _listings.length) revert PoolListing__InvalidParams();
        return _listings[id];
    }

    /// @notice Number of proposals ever made.
    function listingCount() external view returns (uint256) {
        return _listings.length;
    }

    // --- Internal ---

    function _at(uint256 id, Status wanted) internal view returns (Listing storage l) {
        if (id >= _listings.length) revert PoolListing__InvalidParams();
        l = _listings[id];
        if (l.status != wanted) revert PoolListing__WrongStatus(id, l.status);
    }
}

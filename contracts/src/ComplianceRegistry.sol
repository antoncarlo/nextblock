// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ProtocolRoles, ProtocolRoleConstants} from "./ProtocolRoles.sol";

/// @title IComplianceRegistry
/// @notice Stable interface consumed by InsuranceVault (Phase 3) for nbUSDC
///         transfer hooks, deposit gating and redemption gating.
interface IComplianceRegistry {
    /// @notice True when `user` may receive restricted shares.
    function canReceive(address user) external view returns (bool);
    /// @notice True when a transfer from `from` to `to` is compliant.
    function canTransfer(address from, address to, uint256 amount) external view returns (bool);
    /// @notice Reverts unless `user` may receive restricted shares.
    function requireCanReceive(address user) external view;
    /// @notice Reverts unless the transfer is compliant.
    function requireCanTransfer(address from, address to, uint256 amount) external view;
    /// @notice True when `user` is block-flagged.
    function isBlocked(address user) external view returns (bool);
    /// @notice Per-investor deposit limit (0 = unlimited).
    function investorLimit(address user) external view returns (uint256);
    /// @notice True when `venue` is an approved custody venue (may hold shares without a whitelist entry).
    function approvedVenue(address venue) external view returns (bool);
    /// @notice True when the Sentinel has paused `vault`: it moves no funds in or out.
    function vaultPaused(address vault) external view returns (bool);
    /// @notice The redemption queue of `vault`, served before any exit that skipped it (zero when none).
    function exitQueue(address vault) external view returns (address);
}

/// @title IExitQueue
/// @notice What the registry asks a redemption queue before binding it to a vault.
interface IExitQueue {
    /// @notice The vault whose redemptions the queue serves.
    function vault() external view returns (address);
}

/// @title ComplianceRegistry
/// @author Anton Carlo Santoro
/// @notice ERC-3643-style mock compliance registry for the NextBlock MVP.
///         Single source of truth for LP/cedant transfer eligibility: whitelist,
///         block flags (sanctions/freeze), jurisdiction codes, KYC expiry and
///         optional per-investor exposure limits. Holds NO funds and contains
///         NO vault business logic.
/// @dev Eligibility rule: an address can receive restricted shares (nbUSDC) only
///      if it is whitelisted, not blocked, and its KYC has not expired.
///      Burns (to == address(0)) are allowed when the sender is not blocked, so
///      compliant redemptions remain possible after a whitelist downgrade.
///      investorLimit is informational here; enforcement happens in the vault
///      (Phase 3 — Vault Hardening).
contract ComplianceRegistry is ProtocolRoleConstants, IComplianceRegistry {
    // --- State ---
    /// @notice Central protocol access manager (on-chain RBAC).
    ProtocolRoles public immutable protocolRoles;

    /// @notice True if the address may hold restricted vault shares.
    mapping(address => bool) public whitelisted;

    /// @notice True if the address is blocked (sanctions, freeze, incident).
    ///         Blocked addresses can neither send nor receive.
    mapping(address => bool) public blocked;

    /// @notice ISO-3166-like numeric jurisdiction code (0 = unset).
    mapping(address => uint16) public jurisdictionCode;

    /// @notice Unix timestamp at which the KYC verification expires.
    mapping(address => uint64) public kycExpiry;

    /// @notice Optional max exposure per institutional LP in USDC (0 = unlimited).
    ///         Enforced by the vault in Phase 3, stored here as compliance datum.
    mapping(address => uint256) private _investorLimit;

    /// @notice True if the address is an approved on-chain venue allowed to custody
    ///         restricted shares (e.g., a permissioned LendingMarket). A contract
    ///         venue has no KYC to expire, so it is exempt from the whitelist/kycExpiry
    ///         checks, but the `blocked` flag still applies (Sentinel can revoke it).
    mapping(address => bool) public approvedVenue;

    /// @notice Vaults the Sentinel has paused. A paused vault takes no deposit,
    ///         lets no capital out, writes no line, takes no premium and
    ///         reserves or pays no claim; what reduces risk stays open.
    mapping(address => bool) public vaultPaused;

    /// @notice The redemption queue of each vault. Liquidity Providers who gave
    ///         notice through it are served before any exit that skipped it: the
    ///         vault keeps for the queue the part of its buffer the queued shares
    ///         are worth.
    mapping(address => address) public exitQueue;

    // --- Events ---
    /// @notice Emitted when a wallet is whitelisted or de-whitelisted.
    event WhitelistUpdated(address indexed user, bool allowed);
    /// @notice Emitted when a wallet block flag changes.
    event BlockedStatusUpdated(address indexed user, bool blocked);
    /// @notice Emitted when a wallet jurisdiction code is set.
    event JurisdictionUpdated(address indexed user, uint16 code);
    /// @notice Emitted when a wallet KYC expiry is set.
    event KycExpiryUpdated(address indexed user, uint64 expiry);
    /// @notice Emitted when a wallet investor limit is set.
    event InvestorLimitUpdated(address indexed user, uint256 limit);
    /// @notice Emitted when a custody venue is approved or revoked.
    event ApprovedVenueUpdated(address indexed venue, bool approved);
    /// @notice Emitted when a vault is paused or unpaused.
    event VaultPausedSet(address indexed vault, address indexed by, bool paused);
    /// @notice Emitted when a vault is bound to its redemption queue, or unbound.
    event ExitQueueSet(address indexed vault, address indexed queue);

    // --- Errors ---
    /// @notice Caller lacks the required ProtocolRoles role.
    error ComplianceRegistry__UnauthorizedRole(address caller, bytes32 role);
    /// @notice Zero address/value or otherwise malformed parameters.
    error ComplianceRegistry__InvalidParams();
    /// @notice Receiver is neither whitelisted nor an approved venue.
    error ComplianceRegistry__ReceiverNotWhitelisted(address user);
    /// @notice Address is block-flagged.
    error ComplianceRegistry__AddressBlocked(address user);
    /// @notice Wallet KYC attestation has expired.
    error ComplianceRegistry__KycExpired(address user, uint64 expiry);

    // --- Modifiers ---
    /// @dev Reverts unless msg.sender holds `role` in the central ProtocolRoles manager.
    modifier onlyProtocolRole(bytes32 role) {
        if (!protocolRoles.hasRole(role, msg.sender)) {
            revert ComplianceRegistry__UnauthorizedRole(msg.sender, role);
        }
        _;
    }

    /// @param protocolRoles_ Address of the deployed ProtocolRoles access manager.
    constructor(address protocolRoles_) {
        if (protocolRoles_ == address(0)) revert ComplianceRegistry__InvalidParams();
        protocolRoles = ProtocolRoles(protocolRoles_);
    }

    // --- KYC Operator Actions ---

    /// @notice Add or remove an address from the whitelist. Only KYC_OPERATOR_ROLE.
    function setWhitelist(address user, bool allowed) external onlyProtocolRole(KYC_OPERATOR_ROLE) {
        if (user == address(0)) revert ComplianceRegistry__InvalidParams();
        whitelisted[user] = allowed;
        emit WhitelistUpdated(user, allowed);
    }

    /// @notice Set the jurisdiction code for an address. Only KYC_OPERATOR_ROLE.
    function setJurisdiction(address user, uint16 code) external onlyProtocolRole(KYC_OPERATOR_ROLE) {
        if (user == address(0)) revert ComplianceRegistry__InvalidParams();
        jurisdictionCode[user] = code;
        emit JurisdictionUpdated(user, code);
    }

    /// @notice Set the KYC expiry timestamp for an address. Only KYC_OPERATOR_ROLE.
    function setKycExpiry(address user, uint64 expiry) external onlyProtocolRole(KYC_OPERATOR_ROLE) {
        if (user == address(0)) revert ComplianceRegistry__InvalidParams();
        kycExpiry[user] = expiry;
        emit KycExpiryUpdated(user, expiry);
    }

    /// @notice Set the optional investor exposure limit (0 = unlimited).
    ///         Only KYC_OPERATOR_ROLE. Enforcement is the vault's duty (Phase 3).
    function setInvestorLimit(address user, uint256 limit) external onlyProtocolRole(KYC_OPERATOR_ROLE) {
        if (user == address(0)) revert ComplianceRegistry__InvalidParams();
        _investorLimit[user] = limit;
        emit InvestorLimitUpdated(user, limit);
    }

    /// @notice Approve or revoke an on-chain venue authorized to custody restricted
    ///         shares (permissioned composability, e.g. a LendingMarket). Only
    ///         KYC_OPERATOR_ROLE. Revocation of risk is also possible via setBlocked.
    function setApprovedVenue(address venue, bool approved) external onlyProtocolRole(KYC_OPERATOR_ROLE) {
        if (venue == address(0)) revert ComplianceRegistry__InvalidParams();
        approvedVenue[venue] = approved;
        emit ApprovedVenueUpdated(venue, approved);
    }

    /// @notice Bind a vault to its redemption queue, or unbind it with the zero
    ///         address. Only OWNER_ROLE.
    /// @dev The queue gave no priority: who skipped it emptied the buffer before
    ///      the epoch settled (review N-04). The queue must already be an approved
    ///      venue and must itself name `vault` as the vault it serves, so the
    ///      binding cannot point at an address that merely holds shares.
    /// @param vault Vault whose exits the queue serves
    /// @param queue Its redemption queue, or the zero address to unbind
    function setExitQueue(address vault, address queue) external onlyProtocolRole(OWNER_ROLE) {
        if (vault == address(0)) revert ComplianceRegistry__InvalidParams();
        if (queue != address(0) && (!approvedVenue[queue] || IExitQueue(queue).vault() != vault)) {
            revert ComplianceRegistry__InvalidParams();
        }
        exitQueue[vault] = queue;
        emit ExitQueueSet(vault, queue);
    }

    // --- Sentinel Actions ---

    /// @notice Block or unblock an address (sanctions/freeze/incident response).
    ///         Only SENTINEL_ROLE. A risk-reduction power: cannot move funds.
    function setBlocked(address user, bool blocked_) external onlyProtocolRole(SENTINEL_ROLE) {
        if (user == address(0)) revert ComplianceRegistry__InvalidParams();
        blocked[user] = blocked_;
        emit BlockedStatusUpdated(user, blocked_);
    }

    /// @notice Pause or unpause a vault (incident response). Only SENTINEL_ROLE.
    ///         A risk-reduction power: it stops funds, it cannot move them.
    /// @dev The Sentinel had no way to stop a vault (review N-06). The switch
    ///      lives here, with the Sentinel's other controls; the vault reads it.
    /// @param vault Vault to pause or unpause
    /// @param paused_ True to pause
    function setVaultPaused(address vault, bool paused_) external onlyProtocolRole(SENTINEL_ROLE) {
        if (vault == address(0)) revert ComplianceRegistry__InvalidParams();
        vaultPaused[vault] = paused_;
        emit VaultPausedSet(vault, msg.sender, paused_);
    }

    // --- Eligibility Views (stable interface for Phase 3 vault) ---

    /// @inheritdoc IComplianceRegistry
    function canReceive(address user) public view returns (bool) {
        if (blocked[user]) return false;
        if (approvedVenue[user]) return true; // approved venue: exempt from whitelist/kycExpiry
        if (!whitelisted[user]) return false;
        if (kycExpiry[user] < uint64(block.timestamp)) return false;
        return true;
    }

    /// @inheritdoc IComplianceRegistry
    /// @dev Burn path (to == address(0)) requires only a non-blocked sender, so a
    ///      de-whitelisted LP can still exit compliantly. Mint path (from ==
    ///      address(0)) requires an eligible receiver. `amount` is reserved for
    ///      future jurisdiction/limit rules and is intentionally unused in MVP.
    function canTransfer(address from, address to, uint256 amount) public view returns (bool) {
        amount; // silence unused warning; reserved for future rules
        if (from != address(0) && blocked[from]) return false;
        if (to == address(0)) return true; // burn/redemption path
        return canReceive(to);
    }

    /// @inheritdoc IComplianceRegistry
    /// @dev Same checks as canReceive but reverts with the specific cause,
    ///      so vault transfer hooks surface actionable compliance errors.
    function requireCanReceive(address user) public view {
        if (blocked[user]) revert ComplianceRegistry__AddressBlocked(user);
        if (approvedVenue[user]) return; // approved venue: exempt from whitelist/kycExpiry
        if (!whitelisted[user]) revert ComplianceRegistry__ReceiverNotWhitelisted(user);
        uint64 expiry = kycExpiry[user];
        if (expiry < uint64(block.timestamp)) revert ComplianceRegistry__KycExpired(user, expiry);
    }

    /// @inheritdoc IComplianceRegistry
    function requireCanTransfer(address from, address to, uint256 amount) external view {
        amount; // reserved for future rules
        if (from != address(0) && blocked[from]) revert ComplianceRegistry__AddressBlocked(from);
        if (to == address(0)) return; // burn/redemption path
        requireCanReceive(to);
    }

    /// @inheritdoc IComplianceRegistry
    function isBlocked(address user) external view returns (bool) {
        return blocked[user];
    }

    /// @inheritdoc IComplianceRegistry
    function investorLimit(address user) external view returns (uint256) {
        return _investorLimit[user];
    }
}

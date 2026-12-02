// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {ProtocolRoles, ProtocolRoleConstants} from "./ProtocolRoles.sol";
import {PortfolioRegistry} from "./PortfolioRegistry.sol";
import {InsuranceVault} from "./InsuranceVault.sol";

/// @notice What the distributor asks of the vault factory: whether an address is
///         one of the vaults it created.
interface IVaultRegistry {
    /// @notice True for a vault this factory deployed.
    /// @param vault The address asked about
    /// @return Whether the factory created it
    function isVault(address vault) external view returns (bool);
}

/// @title PremiumDistributor
/// @author Anton Carlo Santoro
/// @notice Receives ceded premium USDC from authorized cedants and distributes it
///         according to a documented, parametric split:
///           - LP quota        -> forwarded atomically to the portfolio's vault
///                                (enters UPR, earned over the coverage window)
///           - protocol fee    -> sent at once to the protocol treasury
///           - underwriting fee-> sent at once to the Syndicate of the portfolio's
///                                vault; not charged when the vault has none
///         A fee that cannot be sent (no treasury named, or a recipient that
///         cannot receive) is kept here and collected by OWNER_ROLE, so a
///         premium is never refused because of where its fee was going.
///         Single-vault-per-portfolio for MVP; the portfolioVault mapping is the
///         extension point for multi-vault splits (Phase 6 VaultAllocator).
///         A portfolio is bound only to a vault the factory created, and only by
///         the Syndicate of that vault; governance may bind too, and is the only
///         one that may move a binding, while no premium has been paid.
/// @dev Conservation invariant: gross == lpQuota + protocolFee + underwritingFee
///      for every receipt, and address(this) USDC balance always equals
///      accruedProtocolFees + accruedUnderwritingFees: what could not be sent,
///      and nothing else (LP quota never parks here).
///      Fee rounding is UP (protocol liability convention); rounding dust therefore
///      reduces the LP quota, never inflates it. No claim settlement, NAV oracle
///      or AI assessor logic lives here.
contract PremiumDistributor is ProtocolRoleConstants, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // --- Constants (documented split bounds; no magic numbers) ---
    /// @notice Basis-points denominator (100% = 10_000).
    uint256 public constant BASIS_POINTS = 10_000;

    /// @notice Hard cap for the protocol fee: 5%.
    uint256 public constant MAX_PROTOCOL_FEE_BPS = 500;

    /// @notice Hard cap for the underwriting (curator/syndicate) fee: 20%.
    uint256 public constant MAX_UNDERWRITING_FEE_BPS = 2_000;

    /// @notice Default protocol fee: 1.5% (NextBlock brief).
    uint256 public constant DEFAULT_PROTOCOL_FEE_BPS = 150;

    /// @notice Default underwriting fee: 10%.
    uint256 public constant DEFAULT_UNDERWRITING_FEE_BPS = 1_000;

    // --- References ---
    /// @notice Settlement asset.
    IERC20 public immutable usdc;
    /// @notice Central protocol access manager (on-chain RBAC).
    ProtocolRoles public immutable protocolRoles;
    /// @notice Portfolio registry (premiums are per-portfolio).
    PortfolioRegistry public immutable portfolioRegistry;

    // --- Split configuration ---
    /// @notice Protocol fee share of gross premium (bps).
    uint256 public protocolFeeBps;
    /// @notice Underwriting fee share of gross premium (bps).
    uint256 public underwritingFeeBps;

    // --- Routing ---
    /// @notice Vault funded by each portfolio's premiums (single vault per portfolio in MVP).
    mapping(uint256 => address) public portfolioVault;

    /// @notice The factory whose list says which addresses are vaults. Set by
    ///         OWNER_ROLE. Until it is set no address counts as a vault, and no
    ///         portfolio can be bound.
    IVaultRegistry public vaultFactory;

    // --- Accounting ---
    struct PremiumAccounting {
        uint256 gross; // total premium received for the portfolio
        uint256 lpQuota; // forwarded to the vault
        uint256 protocolFees; // accrued protocol fees
        uint256 underwritingFees; // accrued underwriting fees
    }

    /// @notice Per-portfolio premium split accounting.
    mapping(uint256 => PremiumAccounting) public premiumAccounting;

    /// @notice Protocol fees held here because they could not be sent, not yet collected.
    uint256 public accruedProtocolFees;
    /// @notice Underwriting fees held here because they could not be sent, not yet collected.
    uint256 public accruedUnderwritingFees;
    /// @notice Lifetime protocol fees sent to the treasury as premiums arrived.
    uint256 public totalProtocolFeesPaid;
    /// @notice Lifetime underwriting fees sent to Syndicates as premiums arrived.
    uint256 public totalUnderwritingFeesPaid;
    /// @notice Lifetime gross premium received.
    uint256 public totalGrossReceived;

    // --- Events ---
    /// @notice Emitted when gross premium lands for a portfolio.
    event PremiumReceived(uint256 indexed portfolioId, address indexed from, uint256 grossAmount);
    /// @notice Emitted when the LP quota is pushed to the vault (starts UPR).
    event PremiumAllocated(uint256 indexed portfolioId, address indexed vault, uint256 lpQuota);
    /// @notice Emitted when protocol fee accrues on a receipt.
    event ProtocolFeeAccrued(uint256 indexed portfolioId, uint256 amount);
    /// @notice Emitted when underwriting fee accrues on a receipt.
    event UnderwritingFeeAccrued(uint256 indexed portfolioId, uint256 amount);
    /// @notice Emitted when protocol fees are claimed.
    event ProtocolFeesClaimed(address indexed recipient, uint256 amount);
    /// @notice Emitted when underwriting fees are claimed.
    event UnderwritingFeesClaimed(address indexed recipient, uint256 amount);
    /// @notice Emitted when the fee split is reconfigured.
    event PremiumSplitUpdated(uint256 protocolFeeBps, uint256 underwritingFeeBps);
    /// @notice Emitted when a portfolio is bound to its funded vault.
    event PortfolioVaultSet(uint256 indexed portfolioId, address indexed vault);
    /// @notice Emitted when the protocol fee of a premium is sent to the treasury.
    event ProtocolFeePaid(uint256 indexed portfolioId, address indexed treasury, uint256 amount);
    /// @notice Emitted when the underwriting fee of a premium is sent to the vault's Syndicate.
    event UnderwritingFeePaid(uint256 indexed portfolioId, address indexed syndicate, uint256 amount);
    /// @notice Emitted when governance names the factory whose vaults may be bound.
    event VaultFactorySet(address indexed vaultFactory);

    // --- Errors ---
    /// @notice Caller lacks the required ProtocolRoles role.
    error PremiumDistributor__UnauthorizedRole(address caller, bytes32 role);
    /// @notice Caller may not push premiums.
    error PremiumDistributor__UnauthorizedPremiumSource(address caller);
    /// @notice Zero address/value or otherwise malformed parameters.
    error PremiumDistributor__InvalidParams();
    /// @notice Requested fee exceeds the documented maximum.
    error PremiumDistributor__FeeAboveMax(uint256 requestedBps, uint256 maxBps);
    /// @notice Portfolio has no bound vault.
    error PremiumDistributor__VaultNotSet(uint256 portfolioId);
    /// @notice Portfolio is not in a fundable status.
    error PremiumDistributor__PortfolioNotAllocatable(uint256 portfolioId);
    /// @notice The vault binding is immutable once funded.
    error PremiumDistributor__VaultChangeAfterFunding(uint256 portfolioId);
    /// @notice The address is not a vault the factory created.
    error PremiumDistributor__VaultNotRegistered(address vault);
    /// @notice Caller is neither the Syndicate of that vault, holding the curator role, nor governance.
    error PremiumDistributor__NotVaultSyndicate(address caller, address vault);
    /// @notice The portfolio already has a vault; moving it is governance's decision.
    error PremiumDistributor__AlreadyBound(uint256 portfolioId, address vault);
    /// @notice No accrued fees for the caller.
    error PremiumDistributor__NothingToClaim();
    /// @notice The vault is dedicated to one company and this portfolio is another's.
    error PremiumDistributor__NotDedicatedCedant(uint256 portfolioId, address vault, address cedant);
    /// @notice Only the company a vault is dedicated to pays premium into it.
    error PremiumDistributor__NotDedicatedPayer(address caller, address vault);

    // --- Modifiers ---
    /// @dev Reverts unless msg.sender holds `role` in the central ProtocolRoles manager.
    modifier onlyProtocolRole(bytes32 role) {
        if (!protocolRoles.hasRole(role, msg.sender)) {
            revert PremiumDistributor__UnauthorizedRole(msg.sender, role);
        }
        _;
    }

    /// @notice Wires USDC, roles and the portfolio registry.
    constructor(address usdc_, address protocolRoles_, address portfolioRegistry_) {
        if (usdc_ == address(0) || protocolRoles_ == address(0) || portfolioRegistry_ == address(0)) {
            revert PremiumDistributor__InvalidParams();
        }
        usdc = IERC20(usdc_);
        protocolRoles = ProtocolRoles(protocolRoles_);
        portfolioRegistry = PortfolioRegistry(portfolioRegistry_);

        protocolFeeBps = DEFAULT_PROTOCOL_FEE_BPS;
        underwritingFeeBps = DEFAULT_UNDERWRITING_FEE_BPS;
        emit PremiumSplitUpdated(DEFAULT_PROTOCOL_FEE_BPS, DEFAULT_UNDERWRITING_FEE_BPS);
    }

    // --- Configuration ---

    /// @notice Update the premium split. Only OWNER_ROLE, bounded by the documented caps.
    function setPremiumSplit(uint256 protocolFeeBps_, uint256 underwritingFeeBps_)
        external
        onlyProtocolRole(OWNER_ROLE)
    {
        if (protocolFeeBps_ > MAX_PROTOCOL_FEE_BPS) {
            revert PremiumDistributor__FeeAboveMax(protocolFeeBps_, MAX_PROTOCOL_FEE_BPS);
        }
        if (underwritingFeeBps_ > MAX_UNDERWRITING_FEE_BPS) {
            revert PremiumDistributor__FeeAboveMax(underwritingFeeBps_, MAX_UNDERWRITING_FEE_BPS);
        }
        protocolFeeBps = protocolFeeBps_;
        underwritingFeeBps = underwritingFeeBps_;
        emit PremiumSplitUpdated(protocolFeeBps_, underwritingFeeBps_);
    }

    /// @notice Name the factory whose vaults may receive premium. Only OWNER_ROLE.
    /// @dev The binding below sends the providers' share of a premium to the
    ///      address it names, so that address has to be a vault of the protocol
    ///      and not merely a contract that answers like one. The factory's list
    ///      is what tells the two apart.
    /// @param vaultFactory_ The VaultFactory of this deployment
    function setVaultFactory(address vaultFactory_) external onlyProtocolRole(OWNER_ROLE) {
        if (vaultFactory_ == address(0)) revert PremiumDistributor__InvalidParams();
        vaultFactory = IVaultRegistry(vaultFactory_);
        emit VaultFactorySet(vaultFactory_);
    }

    /// @notice Bind a portfolio to the vault that will receive its LP quota.
    ///         The vault must be one the factory created. The caller must be the
    ///         Syndicate of that vault, holding UNDERWRITING_CURATOR_ROLE, or
    ///         OWNER_ROLE. A portfolio that already has a vault is moved by
    ///         OWNER_ROLE only. Immutable once the portfolio has received
    ///         premiums (prevents split-brain accounting).
    /// @dev The role alone used to be enough, for any vault and for any address:
    ///      a curator could bind a portfolio to a vault another Syndicate
    ///      manages, or to a contract that is no vault and keeps what it is sent.
    /// @param portfolioId Portfolio id in the PortfolioRegistry
    /// @param vault The vault that will receive the providers' share
    function setPortfolioVault(uint256 portfolioId, address vault) external {
        if (vault == address(0)) revert PremiumDistributor__InvalidParams();
        // Reverts if the portfolio does not exist.
        address cedant = portfolioRegistry.getPortfolio(portfolioId).cedant;
        if (premiumAccounting[portfolioId].gross != 0) {
            revert PremiumDistributor__VaultChangeAfterFunding(portfolioId);
        }
        if (address(vaultFactory) == address(0) || !vaultFactory.isVault(vault)) {
            revert PremiumDistributor__VaultNotRegistered(vault);
        }
        // A dedicated vault takes the portfolios of its company and no other,
        // whoever asks: governance included.
        address dedicated = InsuranceVault(vault).dedicatedCedant();
        if (dedicated != address(0) && cedant != dedicated) {
            revert PremiumDistributor__NotDedicatedCedant(portfolioId, vault, cedant);
        }

        if (!protocolRoles.hasRole(OWNER_ROLE, msg.sender)) {
            address current = portfolioVault[portfolioId];
            if (current != address(0)) revert PremiumDistributor__AlreadyBound(portfolioId, current);
            if (
                msg.sender != InsuranceVault(vault).vaultManager()
                    || !protocolRoles.hasRole(UNDERWRITING_CURATOR_ROLE, msg.sender)
            ) {
                revert PremiumDistributor__NotVaultSyndicate(msg.sender, vault);
            }
        }

        portfolioVault[portfolioId] = vault;
        emit PortfolioVaultSet(portfolioId, vault);
    }

    // --- Premium Flow ---

    /// @notice Receive a ceded premium and distribute it according to the split.
    ///         Caller must hold AUTHORIZED_CEDANT_ROLE or PREMIUM_DEPOSITOR_ROLE
    ///         and must have approved this contract for `grossAmount` USDC.
    /// @param portfolioId Portfolio the premium belongs to (must be APPROVED/ACTIVE)
    /// @param grossAmount Gross premium in USDC (6 decimals)
    function receivePremium(uint256 portfolioId, uint256 grossAmount) external nonReentrant {
        if (
            !protocolRoles.hasRole(AUTHORIZED_CEDANT_ROLE, msg.sender)
                && !protocolRoles.hasRole(PREMIUM_DEPOSITOR_ROLE, msg.sender)
        ) {
            revert PremiumDistributor__UnauthorizedPremiumSource(msg.sender);
        }
        if (grossAmount == 0) revert PremiumDistributor__InvalidParams();

        address vault = portfolioVault[portfolioId];
        if (vault == address(0)) revert PremiumDistributor__VaultNotSet(portfolioId);
        // Into a dedicated vault only its company pays. A shared vault takes
        // premium from any authorised source, as before.
        address dedicated = InsuranceVault(vault).dedicatedCedant();
        if (dedicated != address(0) && msg.sender != dedicated) {
            revert PremiumDistributor__NotDedicatedPayer(msg.sender, vault);
        }
        if (!portfolioRegistry.isAllocatable(portfolioId)) {
            revert PremiumDistributor__PortfolioNotAllocatable(portfolioId);
        }

        // Pull the gross premium.
        usdc.safeTransferFrom(msg.sender, address(this), grossAmount);
        emit PremiumReceived(portfolioId, msg.sender, grossAmount);

        // Split. Fees round UP (protocol liability convention); dust shrinks the
        // LP quota so the caller can never gain from rounding. For dust-sized
        // premiums the fees are capped sequentially at the remaining gross, so
        // the split can never underflow (fees may consume 100% of a dust premium).
        // The underwriting fee pays whoever underwrites: the Syndicate of the
        // vault. A vault with none has nobody to pay, so none is charged and
        // that part of the premium goes to the providers with the rest.
        address syndicate = _underwriterOf(vault);
        (uint256 lpQuota, uint256 protocolFee, uint256 underwritingFee) = _split(grossAmount, syndicate != address(0));

        // Book per-portfolio accounting.
        PremiumAccounting storage acc = premiumAccounting[portfolioId];
        acc.gross += grossAmount;
        acc.lpQuota += lpQuota;
        acc.protocolFees += protocolFee;
        acc.underwritingFees += underwritingFee;
        totalGrossReceived += grossAmount;

        emit ProtocolFeeAccrued(portfolioId, protocolFee);
        emit UnderwritingFeeAccrued(portfolioId, underwritingFee);

        // Each fee leaves at once for whoever it belongs to. One that cannot be
        // sent is kept here instead: the premium still goes through.
        _payProtocolFee(portfolioId, protocolFee);
        _payUnderwritingFee(portfolioId, syndicate, underwritingFee);

        // Forward the LP quota to the vault (enters UPR there).
        if (lpQuota > 0) {
            usdc.forceApprove(vault, lpQuota);
            InsuranceVault(vault).recordPortfolioPremium(portfolioId, lpQuota);
            emit PremiumAllocated(portfolioId, vault, lpQuota);
        }
    }

    // --- Fees that could not be sent ---

    /// @notice Transfer the protocol fees held here to `recipient`. Only OWNER_ROLE.
    /// @dev Fees are sent to the treasury as premiums arrive. What is held here is
    ///      what could not be: no treasury was named, or it could not receive.
    /// @param recipient The address that receives them
    function claimProtocolFees(address recipient) external onlyProtocolRole(OWNER_ROLE) nonReentrant {
        if (recipient == address(0)) revert PremiumDistributor__InvalidParams();
        uint256 amount = accruedProtocolFees;
        if (amount == 0) revert PremiumDistributor__NothingToClaim();
        accruedProtocolFees = 0;
        usdc.safeTransfer(recipient, amount);
        emit ProtocolFeesClaimed(recipient, amount);
    }

    /// @notice Transfer the underwriting fees held here to `recipient`. Only OWNER_ROLE.
    /// @dev Held here only when the Syndicate they were meant for could not receive them.
    /// @param recipient The address that receives them
    function claimUnderwritingFees(address recipient) external onlyProtocolRole(OWNER_ROLE) nonReentrant {
        if (recipient == address(0)) revert PremiumDistributor__InvalidParams();
        uint256 amount = accruedUnderwritingFees;
        if (amount == 0) revert PremiumDistributor__NothingToClaim();
        accruedUnderwritingFees = 0;
        usdc.safeTransfer(recipient, amount);
        emit UnderwritingFeesClaimed(recipient, amount);
    }

    // --- Views ---

    /// @notice Per-portfolio premium accounting breakdown.
    function getPremiumAccounting(uint256 portfolioId) external view returns (PremiumAccounting memory) {
        return premiumAccounting[portfolioId];
    }

    /// @notice Preview the split for a gross amount under the current configuration,
    ///         for a vault that has a Syndicate.
    /// @param grossAmount Gross premium in USDC (6 decimals)
    /// @return lpQuota What would be forwarded to the vault
    /// @return protocolFee What would go to the protocol treasury
    /// @return underwritingFee What would go to the Syndicate of the vault
    function previewSplit(uint256 grossAmount)
        external
        view
        returns (uint256 lpQuota, uint256 protocolFee, uint256 underwritingFee)
    {
        return _split(grossAmount, true);
    }

    /// @notice Preview the split a premium of this portfolio would have: with no
    ///         underwriting fee when the vault it is bound to has no Syndicate.
    /// @param portfolioId Portfolio id in the PortfolioRegistry
    /// @param grossAmount Gross premium in USDC (6 decimals)
    /// @return lpQuota What would be forwarded to the vault
    /// @return protocolFee What would go to the protocol treasury
    /// @return underwritingFee What would go to the Syndicate of the vault
    /// @return syndicate Who would receive the underwriting fee; zero when none is charged
    function previewPortfolioSplit(uint256 portfolioId, uint256 grossAmount)
        external
        view
        returns (uint256 lpQuota, uint256 protocolFee, uint256 underwritingFee, address syndicate)
    {
        address vault = portfolioVault[portfolioId];
        if (vault == address(0)) revert PremiumDistributor__VaultNotSet(portfolioId);
        syndicate = _underwriterOf(vault);
        (lpQuota, protocolFee, underwritingFee) = _split(grossAmount, syndicate != address(0));
    }

    /// @dev Who underwrites for a vault: the Syndicate it names, while that
    ///      address still holds the curator role. Zero when there is none.
    function _underwriterOf(address vault) internal view returns (address syndicate) {
        syndicate = InsuranceVault(vault).vaultManager();
        if (syndicate != address(0) && !protocolRoles.hasRole(UNDERWRITING_CURATOR_ROLE, syndicate)) {
            syndicate = address(0);
        }
    }

    /// @dev Sends the protocol fee to the treasury, or keeps it here.
    function _payProtocolFee(uint256 portfolioId, uint256 amount) internal {
        if (amount == 0) return;
        address treasury = protocolRoles.treasury();
        if (treasury != address(0) && _trySend(treasury, amount)) {
            totalProtocolFeesPaid += amount;
            emit ProtocolFeePaid(portfolioId, treasury, amount);
        } else {
            accruedProtocolFees += amount;
        }
    }

    /// @dev Sends the underwriting fee to the Syndicate, or keeps it here.
    function _payUnderwritingFee(uint256 portfolioId, address syndicate, uint256 amount) internal {
        if (amount == 0) return;
        if (_trySend(syndicate, amount)) {
            totalUnderwritingFeesPaid += amount;
            emit UnderwritingFeePaid(portfolioId, syndicate, amount);
        } else {
            accruedUnderwritingFees += amount;
        }
    }

    /// @dev A transfer that reports failure instead of reverting. The premium must
    ///      go through whether or not a fee recipient can receive: USDC can refuse
    ///      an address, and a refused fee is no reason to refuse the cedant.
    function _trySend(address to, uint256 amount) internal returns (bool sent) {
        // The call is to the settlement asset, fixed at construction; its outcome is
        // read below and decides where the amount is recorded.
        // slither-disable-next-line low-level-calls
        (bool ok, bytes memory ret) = address(usdc).call(abi.encodeCall(IERC20.transfer, (to, amount)));
        sent = ok && (ret.length == 0 || (ret.length == 32 && abi.decode(ret, (bool))));
    }

    /// @dev Fee-first split with sequential capping: protocol fee first, then
    ///      underwriting fee on the remainder cap, then LP quota. Guarantees
    ///      lpQuota + protocolFee + underwritingFee == grossAmount for any input.
    ///      With no underwriter the underwriting fee is zero and its part stays
    ///      in the LP quota.
    function _split(uint256 grossAmount, bool hasUnderwriter)
        internal
        view
        returns (uint256 lpQuota, uint256 protocolFee, uint256 underwritingFee)
    {
        protocolFee = Math.mulDiv(grossAmount, protocolFeeBps, BASIS_POINTS, Math.Rounding.Ceil);
        if (protocolFee > grossAmount) protocolFee = grossAmount;

        uint256 remaining = grossAmount - protocolFee;
        if (hasUnderwriter) {
            underwritingFee = Math.mulDiv(grossAmount, underwritingFeeBps, BASIS_POINTS, Math.Rounding.Ceil);
            if (underwritingFee > remaining) underwritingFee = remaining;
        }

        lpQuota = remaining - underwritingFee;
    }
}

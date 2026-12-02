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

/// @notice What the distributor asks of the ledger of who held a vault's shares.
interface IHoldingLedger {
    /// @notice Seconds between `from` and `to` during which `vault` had counted shares.
    function liveTimeBetween(address vault, uint256 from, uint256 to) external view returns (uint256);
}

/// @notice Where the distributor sets aside the premium of days already covered.
interface IPastPremiumPool {
    /// @notice The ledger the pool pays by.
    function ledger() external view returns (IHoldingLedger);
    /// @notice Set `amount` aside for who held the shares of `vault` from `from` to `to`.
    function setAside(address vault, uint256 portfolioId, uint256 from, uint256 to, uint256 amount)
        external
        returns (uint256 id);
}

/// @title PremiumDistributor
/// @author Anton Carlo Santoro
/// @notice Receives ceded premium USDC from authorized cedants and distributes it
///         according to a documented, parametric split:
///           - LP quota        -> divided by the days it pays for. The part for
///                                days of cover still to come is forwarded to
///                                the portfolio's vault (enters UPR, earned over
///                                what is left of the cover). The part for days
///                                already covered is set aside in the
///                                PastPremiumPool and paid to who held the
///                                vault's shares on those days. A premium paid
///                                after the cover has ended is all of this kind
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
///      and nothing else (LP quota never parks here: it is in the vault or in
///      the PastPremiumPool before the call returns).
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

    /// @notice Where the premium of days already covered is set aside. Set by
    ///         OWNER_ROLE. Until it is set, the whole LP quota goes to the vault
    ///         and a premium after the end of the cover is refused, as before.
    IPastPremiumPool public pastPremiumPool;

    /// @notice Per portfolio, the part of the LP quota set aside for days already covered.
    mapping(uint256 => uint256) public pastPremium;

    /// @notice The only address that pays premium out of a claim: the ClaimManager.
    ///         Set by OWNER_ROLE. Until it is set no claim is offset.
    address public claimManager;

    /// @notice Per portfolio, the premium that was paid out of its claims.
    mapping(uint256 => uint256) public premiumOffset;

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
    /// @notice Emitted when governance names the pool for the premium of days already covered.
    event PastPremiumPoolSet(address indexed pool);
    /// @notice Emitted when governance names the ClaimManager.
    event ClaimManagerSet(address indexed claimManager);
    /// @notice Emitted when premium still owed is taken out of a claim of the portfolio.
    event PremiumOffsetAgainstClaim(uint256 indexed portfolioId, address indexed vault, uint256 amount);
    /// @notice Emitted when part of a premium is set aside for who held the vault's
    ///         shares from `from` to `to`, under `poolId` in the PastPremiumPool.
    event PastPremiumSetAside(
        uint256 indexed portfolioId,
        address indexed vault,
        uint256 indexed poolId,
        uint256 from,
        uint256 to,
        uint256 amount
    );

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
    /// @notice Only the ClaimManager pays premium out of a claim.
    error PremiumDistributor__NotClaimManager(address caller);
    /// @notice The amount is not here, or is not one `claimOffset` would have answered.
    error PremiumDistributor__OffsetRefused(uint256 portfolioId, uint256 amount);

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

    /// @notice Name the pool where the premium of days already covered is set
    ///         aside. Only OWNER_ROLE.
    /// @param pool The PastPremiumPool of this deployment
    function setPastPremiumPool(address pool) external onlyProtocolRole(OWNER_ROLE) {
        if (pool == address(0)) revert PremiumDistributor__InvalidParams();
        pastPremiumPool = IPastPremiumPool(pool);
        emit PastPremiumPoolSet(pool);
    }

    /// @notice Name the ClaimManager, the only address that pays premium out of
    ///         a claim. Only OWNER_ROLE.
    /// @param claimManager_ The ClaimManager of this deployment
    function setClaimManager(address claimManager_) external onlyProtocolRole(OWNER_ROLE) {
        if (claimManager_ == address(0)) revert PremiumDistributor__InvalidParams();
        claimManager = claimManager_;
        emit ClaimManagerSet(claimManager_);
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
    /// @dev The cover is never closed to its premium: one paid after the end is
    ///      accepted when the vault underwrote the portfolio, and goes whole to
    ///      who held the vault's shares during the cover.
    /// @param portfolioId Portfolio the premium belongs to (APPROVED or ACTIVE, or
    ///        EXPIRED when its vault underwrote it)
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
        PortfolioRegistry.Portfolio memory pf = portfolioRegistry.getPortfolio(portfolioId);
        if (
            pf.status != PortfolioRegistry.PortfolioStatus.APPROVED
                && pf.status != PortfolioRegistry.PortfolioStatus.ACTIVE
        ) {
            // After the end of the cover the premium is still owed, to who
            // carried the risk. Never approved, rejected or paused: refused.
            if (
                pf.status != PortfolioRegistry.PortfolioStatus.EXPIRED || address(pastPremiumPool) == address(0)
                    || !InsuranceVault(vault).underwrites(portfolioId)
            ) {
                revert PremiumDistributor__PortfolioNotAllocatable(portfolioId);
            }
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

        _forwardLpQuota(vault, portfolioId, lpQuota, pf.inceptionTime, pf.expiryTime);
    }

    // --- Premium paid out of a claim ---

    /// @notice Take premium the cedant still owes out of a claim it is being
    ///         paid. Only the ClaimManager, after the vault has sent `amount`
    ///         here out of the reserve of the claim.
    /// @dev The amount is premium like any other: the same fees, the same
    ///      division by days. Nothing is pulled: the money must already be here,
    ///      over and above the fees held (checked once it has been passed on:
    ///      the fees held must still be here), and must be an amount
    ///      `claimOffset` answers now. No role of the cedant is asked for: it is not paying,
    ///      it is being paid less.
    /// @param portfolioId The portfolio of the claim
    /// @param amount USDC the vault sent here (6 decimals)
    function receiveClaimOffset(uint256 portfolioId, uint256 amount) external nonReentrant {
        if (msg.sender != claimManager) revert PremiumDistributor__NotClaimManager(msg.sender);
        address vault = portfolioVault[portfolioId];
        (uint256 past, uint256 from, uint256 to, bool routable) = _offsetRoute(vault, portfolioId, amount);
        if (amount == 0 || !routable || amount > premiumOwed(portfolioId)) {
            revert PremiumDistributor__OffsetRefused(portfolioId, amount);
        }
        emit PremiumReceived(portfolioId, vault, amount);
        emit PremiumOffsetAgainstClaim(portfolioId, vault, amount);

        address syndicate = _underwriterOf(vault);
        (uint256 lpQuota, uint256 protocolFee, uint256 underwritingFee) = _split(amount, syndicate != address(0));
        PremiumAccounting storage acc = premiumAccounting[portfolioId];
        acc.gross += amount;
        acc.lpQuota += lpQuota;
        acc.protocolFees += protocolFee;
        acc.underwritingFees += underwritingFee;
        totalGrossReceived += amount;
        premiumOffset[portfolioId] += amount;
        emit ProtocolFeeAccrued(portfolioId, protocolFee);
        emit UnderwritingFeeAccrued(portfolioId, underwritingFee);
        _payProtocolFee(portfolioId, protocolFee);
        _payUnderwritingFee(portfolioId, syndicate, underwritingFee);

        _send(vault, portfolioId, lpQuota, past, from, to);

        // The amount was here: what is left is the fees held, and nothing was
        // passed on out of them.
        if (usdc.balanceOf(address(this)) < accruedProtocolFees + accruedUnderwritingFees) {
            revert PremiumDistributor__OffsetRefused(portfolioId, amount);
        }
    }

    /// @notice Premium the cedant still owes on a portfolio: what it ceded, less
    ///         what has been received, whoever paid and however.
    /// @param portfolioId Portfolio id in the PortfolioRegistry
    /// @return USDC still owed (6 decimals), never below zero
    function premiumOwed(uint256 portfolioId) public view returns (uint256) {
        uint256 ceded = portfolioRegistry.getPortfolio(portfolioId).cededPremium;
        uint256 received = premiumAccounting[portfolioId].gross;
        return ceded > received ? ceded - received : 0;
    }

    /// @notice True when the cover of a portfolio has ended and premium is still owed.
    /// @param portfolioId Portfolio id in the PortfolioRegistry
    /// @return Whether the portfolio is unsettled
    function isUnsettled(uint256 portfolioId) external view returns (bool) {
        return
            block.timestamp >= portfolioRegistry.getPortfolio(portfolioId).expiryTime && premiumOwed(portfolioId) != 0;
    }

    /// @notice How much of a claim of `claimAmount` on a portfolio is taken as
    ///         premium still owed, were it paid now. Zero when nothing is owed,
    ///         and when the amount could not be passed on to who it belongs to.
    /// @param portfolioId The portfolio of the claim
    /// @param claimAmount The amount of the claim (6 decimals)
    /// @return offset The part of the claim taken as premium
    function claimOffset(uint256 portfolioId, uint256 claimAmount) external view returns (uint256 offset) {
        address vault = portfolioVault[portfolioId];
        if (claimManager == address(0) || vault == address(0)) return 0;
        offset = premiumOwed(portfolioId);
        if (offset > claimAmount) offset = claimAmount;
        if (offset == 0) return 0;
        (,,, bool routable) = _offsetRoute(vault, portfolioId, offset);
        if (!routable) return 0;
    }

    /// @dev Where the LP quota of an amount taken out of a claim goes. As for a
    ///      premium, while the vault can take the days to come. When it cannot
    ///      (the cover has ended, the portfolio is not on risk, or the claims
    ///      have used up the line) there are no days to come to pay for: all of
    ///      it is for the days gone. Not routable when there is nobody to pay.
    function _offsetRoute(address vault, uint256 portfolioId, uint256 amount)
        internal
        view
        returns (uint256 past, uint256 from, uint256 to, bool routable)
    {
        if (vault == address(0)) return (0, 0, 0, false);
        PortfolioRegistry.Portfolio memory pf = portfolioRegistry.getPortfolio(portfolioId);
        (uint256 lpQuota,,) = _split(amount, _underwriterOf(vault) != address(0));
        (past, from, to) = _pastPart(vault, portfolioId, lpQuota, pf.inceptionTime, pf.expiryTime);
        if (
            block.timestamp < pf.expiryTime && portfolioRegistry.isAllocatable(portfolioId)
                && InsuranceVault(vault).portfolioAllocation(portfolioId) != 0
        ) {
            return (past, from, to, true);
        }
        if (to == 0) return (0, 0, 0, lpQuota == 0);
        return (lpQuota, from, to, true);
    }

    /// @dev The LP quota is divided by the days it pays for. Days already
    ///      covered: set aside for who held the shares then. Days to come: to the
    ///      vault, where it is earned over what is left of the cover.
    function _forwardLpQuota(address vault, uint256 portfolioId, uint256 lpQuota, uint256 inception, uint256 expiry)
        internal
    {
        (uint256 past, uint256 from, uint256 to) = _pastPart(vault, portfolioId, lpQuota, inception, expiry);
        _send(vault, portfolioId, lpQuota, past, from, to);
    }

    /// @dev Sends `past` of an LP quota to the pool, for the days `from` to `to`,
    ///      and the rest to the vault.
    function _send(address vault, uint256 portfolioId, uint256 lpQuota, uint256 past, uint256 from, uint256 to)
        internal
    {
        if (past > 0) {
            pastPremium[portfolioId] += past;
            usdc.forceApprove(address(pastPremiumPool), past);
            uint256 poolId = pastPremiumPool.setAside(vault, portfolioId, from, to, past);
            emit PastPremiumSetAside(portfolioId, vault, poolId, from, to, past);
        }
        if (lpQuota > past) {
            usdc.forceApprove(vault, lpQuota - past);
            InsuranceVault(vault).recordPortfolioPremium(portfolioId, lpQuota - past);
            emit PremiumAllocated(portfolioId, vault, lpQuota - past);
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

    /// @notice How a premium of this portfolio paid now would be divided between
    ///         the days already covered and the days to come.
    /// @param portfolioId Portfolio id in the PortfolioRegistry
    /// @param lpQuota The LP quota of the premium, after the fees
    /// @return past The part set aside for who held the vault's shares so far
    /// @return future The part forwarded to the vault
    function previewDays(uint256 portfolioId, uint256 lpQuota) external view returns (uint256 past, uint256 future) {
        address vault = portfolioVault[portfolioId];
        if (vault == address(0)) revert PremiumDistributor__VaultNotSet(portfolioId);
        PortfolioRegistry.Portfolio memory pf = portfolioRegistry.getPortfolio(portfolioId);
        (past,,) = _pastPart(vault, portfolioId, lpQuota, pf.inceptionTime, pf.expiryTime);
        future = lpQuota - past;
    }

    /// @dev The part of an LP quota that pays for days of cover already gone, and
    ///      those days. The cover a vault gives starts at the later of the
    ///      inception and its first line: before that it carried no risk, and
    ///      those days are nobody's among its investors. Days on which no share
    ///      was counted are nobody's either: with none at all, nothing is set aside.
    function _pastPart(address vault, uint256 portfolioId, uint256 lpQuota, uint256 inception, uint256 expiry)
        internal
        view
        returns (uint256 past, uint256 from, uint256 to)
    {
        if (address(pastPremiumPool) == address(0)) return (0, 0, 0);
        from = InsuranceVault(vault).underwrittenSince(portfolioId);
        if (from == 0) return (0, 0, 0);
        if (from < inception) from = inception;
        to = block.timestamp < expiry ? block.timestamp : expiry;
        if (to <= from) return (0, 0, 0);
        if (pastPremiumPool.ledger().liveTimeBetween(vault, from, to) == 0) return (0, 0, 0);
        // Rounded down: the rounding goes to the days to come, while there are any.
        past = to == expiry ? lpQuota : lpQuota * (to - from) / (expiry - from);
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

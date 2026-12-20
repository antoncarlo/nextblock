// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {ProtocolRoles, ProtocolRoleConstants} from "./ProtocolRoles.sol";
import {PortfolioRegistry} from "./PortfolioRegistry.sol";
import {InsuranceVault} from "./InsuranceVault.sol";
import {AIAssessor} from "./AIAssessor.sol";
import {ClaimReceipt} from "./ClaimReceipt.sol";

/// @notice What the ClaimManager asks of the PremiumDistributor when it pays a
///         claim of a cedant that still owes premium.
interface IPremiumOffset {
    /// @notice How much of a claim of `claimAmount` is taken as premium still owed.
    function claimOffset(uint256 portfolioId, uint256 claimAmount) external view returns (uint256);
    /// @notice Take `amount`, already sent by the vault, as premium of the portfolio.
    function receiveClaimOffset(uint256 portfolioId, uint256 amount) external;
}

/// @title ClaimManager
/// @author Anton Carlo Santoro
/// @notice Canonical source of claim state for the NextBlock protocol.
///
///         SECURITY HIERARCHY (institutional separation of powers):
///         1. ClaimManager  — owns the claim lifecycle and audit trail.
///         2. AIAssessor    — ADVISORY mock only: it can signal, score and
///                            classify; it can NEVER approve or trigger payouts.
///         3. Claims Committee (CLAIMS_COMMITTEE_ROLE) — the ONLY authority that
///                            approves or rejects claims. Non-parametric claims
///                            additionally require an AI assessment on file AND
///                            an elapsed dispute window.
///         4. Sentinel      — can dispute and freeze anomalous claims; cannot
///                            approve and cannot move funds.
///         5. InsuranceVault — sole payout executor: reserves and pays under its
///                            own solvency, buffer and UPR accounting.
///
///         This contract holds NO USDC and performs NO direct transfers: every
///         flow of funds goes through the vault's gated claim path.
contract ClaimManager is ProtocolRoleConstants, ReentrancyGuard {
    // --- Constants (documented; no magic numbers) ---
    /// @notice Basis points denominator.
    uint256 public constant BASIS_POINTS = 10_000;
    /// @notice Ceiling of the claims fee: 1% of the cash paid to the cedant.
    uint256 public constant MAX_CLAIMS_FEE_BPS = 100;

    /// @notice Default dispute window for non-parametric claims: 3 days.
    uint64 public constant DEFAULT_DISPUTE_WINDOW = 3 days;

    /// @notice The dispute window can never be configured below 24 hours.
    uint64 public constant DISPUTE_WINDOW_FLOOR = 1 days;

    /// @notice Upper bound for the dispute window configuration.
    uint64 public constant DISPUTE_WINDOW_CEILING = 30 days;

    /// @notice Challenge window of a PARAMETRIC claim: the shortest the protocol
    ///         allows. A parametric claim skips the assessment gate, not the
    ///         time the Sentinel needs to freeze or dispute it (review N-01).
    uint64 public constant PARAMETRIC_CHALLENGE_WINDOW = DISPUTE_WINDOW_FLOOR;

    /// @notice How long an undecided claim holds the exits of the paying vault
    ///         once its challenge window is over. After it the hold ends by
    ///         itself; the claim stays open and only the committee decides it.
    ///         A hold must not last for ever.
    uint64 public constant DECISION_PERIOD = 14 days;

    /// @notice How long after the loss a claim can still be filed once the cover
    ///         has expired. While the cover is in force a claim is always in
    ///         time; after it, only within this period from the date of the loss.
    uint64 public constant FILING_PERIOD = 15 days;

    // --- Enums / Structs ---
    /// @notice PARAMETRIC claims rest on objective triggers and may skip the
    ///         dispute window (still committee-approved; explicitly limited path
    ///         pending the BordereauOracle). NON_PARAMETRIC claims require the
    ///         full AI-gate + dispute-window + committee path.
    enum ClaimType {
        NON_PARAMETRIC, // 0: default institutional path
        PARAMETRIC // 1: objective-trigger path (limited)
    }

    enum ClaimStatus {
        SUBMITTED, // 0
        ASSESSED, // 1: AI advisory assessment attached
        DISPUTED, // 2: sentinel dispute pending committee resolution
        APPROVED, // 3: committee approved; reserve taken in the vault
        PAID, // 4: paid out by the vault
        REJECTED // 5: terminal rejection
    }

    struct Claim {
        uint256 claimId;
        uint256 portfolioId;
        address vault;
        address claimant; // the portfolio's cedant
        uint256 requestedAmount; // USDC 6 decimals
        uint256 approvedAmount; // set by the committee (<= requested)
        ClaimType claimType;
        ClaimStatus status;
        bytes32 evidenceHash; // off-chain evidence bundle anchor
        uint64 submittedAt;
        uint64 challengeDeadline; // submittedAt + disputeWindow
        bool frozen; // sentinel operational freeze / anomaly latch
        uint256 receiptId; // ClaimReceipt minted at approval
    }

    // --- State ---
    /// @notice Central protocol access manager (on-chain RBAC).
    ProtocolRoles public immutable protocolRoles;
    /// @notice Institutional portfolio registry (claims are per-portfolio).
    PortfolioRegistry public immutable portfolioRegistry;
    /// @notice Advisory AI assessment store (structurally unable to approve or pay).
    AIAssessor public immutable aiAssessor;
    /// @notice Soulbound receipt minted at approval, exercised at payout.
    ClaimReceipt public immutable claimReceipt;

    /// @notice Mandatory dispute window (seconds) for non-parametric claims.
    uint64 public disputeWindow;

    /// @notice Where premium a cedant still owes is taken out of its claims. Set
    ///         by OWNER_ROLE. Until it is set a claim is paid whole.
    IPremiumOffset public premiumDistributor;
    /// @notice Fee the protocol takes from the cedant on a claim paid, in bps of the cash paid.
    uint256 public claimsFeeBps;

    /// @notice Monotonic id of the next claim.
    uint256 public nextClaimId;
    mapping(uint256 => Claim) private _claims;

    /// @notice Portfolios on which the cedant may submit PARAMETRIC claims.
    mapping(uint256 => bool) public parametricEligible;

    /// @notice Claims approved on each portfolio, reserved or paid, in USDC. It
    ///         never exceeds the portfolio's cover. A claim rejected after
    ///         approval gives its amount back.
    mapping(uint256 => uint256) public approvedByPortfolio;

    /// @notice Claims awaiting a decision against each vault: submitted, assessed
    ///         or disputed, not yet approved or rejected. While it is not zero,
    ///         and until `holdUntil`, the vault lets no capital out (review N-05).
    mapping(address => uint256) public openClaims;

    /// @notice Latest moment an undecided claim holds the exits of each vault:
    ///         the end of the decision period of the last claim filed against it.
    mapping(address => uint64) public holdUntil;

    /// @notice When the loss of each claim happened, as its cedant stated on
    ///         filing. Within the cover of the portfolio, and what the filing
    ///         deadline was counted from.
    mapping(uint256 => uint64) public lossTimeOf;

    // --- Events ---
    /// @notice Emitted when a cedant submits a claim.
    event ClaimSubmitted(
        uint256 indexed claimId,
        uint256 indexed portfolioId,
        address indexed vault,
        address claimant,
        uint256 requestedAmount,
        ClaimType claimType,
        bytes32 evidenceHash,
        uint64 challengeDeadline
    );
    /// @notice Emitted with every claim: when its loss happened, and the last
    ///         moment it could have been filed.
    event ClaimLossDated(uint256 indexed claimId, uint64 lossTime, uint64 filingDeadline);
    /// @notice Emitted when the advisory AI assessment is recorded on a claim.
    event ClaimAssessed(
        uint256 indexed claimId,
        AIAssessor.Recommendation recommendation,
        uint16 scoreBps,
        uint16 anomalyScoreBps,
        bytes32 sourceHash
    );
    /// @notice Emitted when the AI anomaly score crosses the review threshold.
    event ClaimAnomalyFlagged(uint256 indexed claimId, uint16 anomalyScoreBps);
    /// @notice Emitted when the Sentinel disputes a claim.
    event ClaimDisputed(uint256 indexed claimId, address indexed sentinel, string reason);
    /// @notice Emitted when the Committee resolves a claim dispute.
    event ClaimDisputeResolved(uint256 indexed claimId, address indexed committee, bool upheld);
    /// @notice Emitted when the Sentinel freezes a claim.
    event ClaimFrozen(uint256 indexed claimId, address indexed sentinel);
    /// @notice Emitted when the Sentinel lifts a freeze.
    event ClaimUnfrozen(uint256 indexed claimId, address indexed sentinel);
    /// @notice Emitted on Committee approval (receipt minted for approvedAmount).
    event ClaimApproved(uint256 indexed claimId, address indexed committee, uint256 approvedAmount, uint256 receiptId);
    /// @notice Emitted on Committee rejection.
    event ClaimRejected(uint256 indexed claimId, address indexed committee, string reason);
    /// @notice Emitted when the vault pays an approved claim.
    event ClaimPaid(uint256 indexed claimId, address indexed to, uint256 amount, uint256 receiptId);
    /// @notice Emitted when the dispute window is reconfigured.
    event DisputeWindowUpdated(uint64 window);
    /// @notice Emitted when governance names the PremiumDistributor.
    event PremiumDistributorSet(address indexed premiumDistributor);
    /// @notice Emitted when a claim is paid to a cedant that still owed premium:
    ///         `offset` went to the premium, `paid` to the cedant.
    event ClaimOffsetAgainstPremium(uint256 indexed claimId, uint256 indexed portfolioId, uint256 offset, uint256 paid);
    /// @notice Emitted when governance sets the fee charged to the cedant on a claim paid.
    event ClaimsFeeSet(uint256 claimsFeeBps);
    /// @notice Emitted when the claims fee is taken out of a payment: `fee` went to the
    ///         treasury, the cedant received the rest of what was due to it in cash.
    event ClaimsFeeCharged(uint256 indexed claimId, address indexed treasury, uint256 fee);
    /// @notice Emitted when a portfolio is enabled for, or barred from, parametric claims.
    event ParametricEligibilitySet(uint256 indexed portfolioId, address indexed by, bool eligible);

    // --- Errors ---
    /// @notice Caller lacks the required ProtocolRoles role.
    error ClaimManager__UnauthorizedRole(address caller, bytes32 role);
    /// @notice Zero address/value or otherwise malformed parameters.
    error ClaimManager__InvalidParams();
    /// @notice No claim under this id.
    error ClaimManager__ClaimNotFound(uint256 claimId);
    /// @notice Claim is not in the status required by this transition.
    error ClaimManager__InvalidStatus(uint256 claimId, ClaimStatus status);
    /// @notice Caller is not the cedant of the claimed portfolio.
    error ClaimManager__NotPortfolioCedant(uint256 portfolioId, address caller);
    /// @notice Portfolio is not in a claimable lifecycle status.
    error ClaimManager__PortfolioNotClaimable(uint256 portfolioId);
    /// @notice Requested amount exceeds the portfolio coverage limit.
    error ClaimManager__AmountExceedsCoverage(uint256 requested, uint256 coverageLimit);
    /// @notice Approval requires a stored AI assessment.
    error ClaimManager__AssessmentMissing(uint256 claimId);
    /// @notice Approval attempted before the dispute window elapsed.
    error ClaimManager__DisputeWindowActive(uint256 claimId, uint64 challengeDeadline);
    /// @notice Claim is frozen by the Sentinel.
    error ClaimManager__ClaimFrozenError(uint256 claimId);
    /// @notice Approved amount is zero or exceeds the requested amount.
    error ClaimManager__ApprovedAmountInvalid(uint256 approvedAmount, uint256 requestedAmount);
    /// @notice The named vault never took on this portfolio's risk, so it cannot pay for it.
    error ClaimManager__VaultDoesNotUnderwrite(address vault, uint256 portfolioId);
    /// @notice The loss did not happen while the cover was in force, or is dated in the future.
    error ClaimManager__LossOutsideCover(uint256 portfolioId, uint64 lossTime);
    /// @notice The claim comes after the cover expired and more than the filing period after the loss.
    error ClaimManager__FilingDeadlinePassed(uint256 portfolioId, uint64 filingDeadline);
    /// @notice The Sentinel has blocked the payee: the claim is not paid while the block stands.
    error ClaimManager__PayeeBlocked(address payee);
    /// @notice The portfolio is not enabled for parametric claims.
    error ClaimManager__ParametricNotEnabled(uint256 portfolioId);
    /// @notice Approving this claim would take the portfolio's claims past its cover.
    error ClaimManager__CumulativeExceedsCoverage(uint256 portfolioId, uint256 approvedTotal, uint256 coverageLimit);
    /// @notice The claim is larger than the line the vault holds on the portfolio.
    error ClaimManager__ExceedsVaultLine(address vault, uint256 portfolioId, uint256 approvedAmount, uint256 line);

    // --- Modifiers ---
    modifier onlyProtocolRole(bytes32 role) {
        if (!protocolRoles.hasRole(role, msg.sender)) {
            revert ClaimManager__UnauthorizedRole(msg.sender, role);
        }
        _;
    }

    /// @notice Wires roles, portfolio registry, advisory assessor and the receipt NFT.
    constructor(address protocolRoles_, address portfolioRegistry_, address aiAssessor_, address claimReceipt_) {
        if (
            protocolRoles_ == address(0) || portfolioRegistry_ == address(0) || aiAssessor_ == address(0)
                || claimReceipt_ == address(0)
        ) {
            revert ClaimManager__InvalidParams();
        }
        protocolRoles = ProtocolRoles(protocolRoles_);
        portfolioRegistry = PortfolioRegistry(portfolioRegistry_);
        aiAssessor = AIAssessor(aiAssessor_);
        claimReceipt = ClaimReceipt(claimReceipt_);

        disputeWindow = DEFAULT_DISPUTE_WINDOW;
        emit DisputeWindowUpdated(DEFAULT_DISPUTE_WINDOW);
    }

    // --- Configuration (OWNER_ROLE) ---

    /// @notice Update the dispute window within [24h, 30d]. The floor is a hard
    ///         protocol guarantee: non-parametric claims always remain challengeable.
    function setDisputeWindow(uint64 window) external onlyProtocolRole(OWNER_ROLE) {
        if (window < DISPUTE_WINDOW_FLOOR || window > DISPUTE_WINDOW_CEILING) {
            revert ClaimManager__InvalidParams();
        }
        disputeWindow = window;
        emit DisputeWindowUpdated(window);
    }

    /// @notice Name the PremiumDistributor, which takes premium a cedant still
    ///         owes out of its claims. Only OWNER_ROLE.
    /// @param premiumDistributor_ The PremiumDistributor of this deployment
    function setPremiumDistributor(address premiumDistributor_) external onlyProtocolRole(OWNER_ROLE) {
        if (premiumDistributor_ == address(0)) revert ClaimManager__InvalidParams();
        premiumDistributor = IPremiumOffset(premiumDistributor_);
        emit PremiumDistributorSet(premiumDistributor_);
    }

    /// @notice Set the fee the protocol takes from the cedant on every claim paid: a share
    ///         of what reaches the cedant in cash, sent to the protocol treasury.
    /// @dev Only OWNER_ROLE, at most MAX_CLAIMS_FEE_BPS. It applies to claims executed from
    ///      now on, whenever they were filed.
    /// @param claimsFeeBps_ The fee, in basis points of the cash paid
    function setClaimsFee(uint256 claimsFeeBps_) external onlyProtocolRole(OWNER_ROLE) {
        if (claimsFeeBps_ > MAX_CLAIMS_FEE_BPS) revert ClaimManager__InvalidParams();
        claimsFeeBps = claimsFeeBps_;
        emit ClaimsFeeSet(claimsFeeBps_);
    }

    // --- Owner: which portfolios may claim on an objective trigger ---

    /// @notice Enable a portfolio for PARAMETRIC claims, or withdraw the permission.
    ///         Only OWNER_ROLE (the timelock in production): the parametric path
    ///         skips the assessment gate, so opening it raises risk.
    /// @dev The type of a claim used to be the cedant's own statement, which let
    ///      it choose the path with fewer checks (review N-01). Withdrawing the
    ///      permission stops new parametric claims; one already submitted follows
    ///      its course and can still be frozen, disputed or rejected.
    /// @param portfolioId Portfolio id in the PortfolioRegistry
    /// @param eligible True to allow parametric claims on it
    function setParametricEligible(uint256 portfolioId, bool eligible) external onlyProtocolRole(OWNER_ROLE) {
        parametricEligible[portfolioId] = eligible;
        emit ParametricEligibilitySet(portfolioId, msg.sender, eligible);
    }

    // --- Cedant: Submission ---

    /// @notice Submit a claim against a portfolio. Only the portfolio's cedant
    ///         (holding AUTHORIZED_CEDANT_ROLE). The portfolio must be on risk or
    ///         recently expired (losses occurred during coverage). A PARAMETRIC
    ///         claim is accepted only on a portfolio enabled for it, and waits
    ///         PARAMETRIC_CHALLENGE_WINDOW; any other waits the dispute window.
    ///         The loss must have happened within the cover, and the claim is
    ///         filed while the cover is in force or within FILING_PERIOD from
    ///         the loss (review N-09).
    /// @param vault Vault asked to pay; it must underwrite the portfolio
    /// @param portfolioId Portfolio the loss belongs to
    /// @param amount Amount claimed in USDC (6 decimals), within the cover
    /// @param claimType NON_PARAMETRIC, or PARAMETRIC where the portfolio allows it
    /// @param evidenceHash Hash of the evidence kept off-chain
    /// @param lossTime When the loss happened (unix seconds), within the cover
    /// @return claimId Id of the new claim
    function submitClaim(
        address vault,
        uint256 portfolioId,
        uint256 amount,
        ClaimType claimType,
        bytes32 evidenceHash,
        uint64 lossTime
    ) external onlyProtocolRole(AUTHORIZED_CEDANT_ROLE) returns (uint256 claimId) {
        if (vault == address(0) || amount == 0 || evidenceHash == bytes32(0)) {
            revert ClaimManager__InvalidParams();
        }

        PortfolioRegistry.Portfolio memory pf = portfolioRegistry.getPortfolio(portfolioId);
        if (pf.cedant != msg.sender) revert ClaimManager__NotPortfolioCedant(portfolioId, msg.sender);
        if (
            pf.status != PortfolioRegistry.PortfolioStatus.ACTIVE
                && pf.status != PortfolioRegistry.PortfolioStatus.PAUSED
                && pf.status != PortfolioRegistry.PortfolioStatus.EXPIRED
        ) {
            revert ClaimManager__PortfolioNotClaimable(portfolioId);
        }
        if (amount > pf.coverageLimit) {
            revert ClaimManager__AmountExceedsCoverage(amount, pf.coverageLimit);
        }
        // The path with fewer checks is granted to a portfolio, never claimed.
        if (claimType == ClaimType.PARAMETRIC && !parametricEligible[portfolioId]) {
            revert ClaimManager__ParametricNotEnabled(portfolioId);
        }
        uint64 filingDeadline = _filingDeadline(portfolioId, pf.inceptionTime, pf.expiryTime, lossTime);

        // BINDING: the paying vault must actually have taken on this portfolio's
        // risk. Without it the vault is a free argument from the cedant, and the
        // paying side checks only its own solvency — never the relationship — so
        // a cedant with one legitimate portfolio could name any funded vault and
        // drain LPs who never underwrote that risk. This restores the protocol
        // invariant that each vault backs only its allocated portion.
        //
        // Checked last on purpose: the three checks above validate the CLAIM
        // (right cedant, claimable portfolio, within cover), this one validates
        // the PAYER. Keeping that order means a malformed claim still reports the
        // defect in the claim rather than blaming the vault.
        if (!InsuranceVault(vault).underwrites(portfolioId)) {
            revert ClaimManager__VaultDoesNotUnderwrite(vault, portfolioId);
        }

        claimId = nextClaimId++;
        uint64 nowTs = uint64(block.timestamp);
        uint64 deadline = nowTs + (claimType == ClaimType.PARAMETRIC ? PARAMETRIC_CHALLENGE_WINDOW : disputeWindow);

        _claims[claimId] = Claim({
            claimId: claimId,
            portfolioId: portfolioId,
            vault: vault,
            claimant: msg.sender,
            requestedAmount: amount,
            approvedAmount: 0,
            claimType: claimType,
            status: ClaimStatus.SUBMITTED,
            evidenceHash: evidenceHash,
            submittedAt: nowTs,
            challengeDeadline: deadline,
            frozen: false,
            receiptId: 0
        });

        // An LP must not leave between this claim and its decision, at a price
        // that does not know it yet: the vault lets no capital out meanwhile.
        openClaims[vault] += 1;
        if (deadline + DECISION_PERIOD > holdUntil[vault]) holdUntil[vault] = deadline + DECISION_PERIOD;

        lossTimeOf[claimId] = lossTime;

        emit ClaimSubmitted(claimId, portfolioId, vault, msg.sender, amount, claimType, evidenceHash, deadline);
        emit ClaimLossDated(claimId, lossTime, filingDeadline);
    }

    /// @dev The last moment a claim for a loss at `lossTime` can be filed, after
    ///      checking that the claim is in time. The loss must fall within the
    ///      cover and not in the future. While the cover is in force the claim is
    ///      in time; after it, only within FILING_PERIOD from the loss. Before
    ///      this a claim could be filed at any time after expiry (review N-09).
    function _filingDeadline(uint256 portfolioId, uint64 inceptionTime, uint64 expiryTime, uint64 lossTime)
        internal
        view
        returns (uint64 filingDeadline)
    {
        uint64 nowTs = uint64(block.timestamp);
        if (lossTime < inceptionTime || lossTime > expiryTime || lossTime > nowTs) {
            revert ClaimManager__LossOutsideCover(portfolioId, lossTime);
        }
        filingDeadline = lossTime + FILING_PERIOD;
        if (filingDeadline < expiryTime) filingDeadline = expiryTime;
        if (nowTs > filingDeadline) revert ClaimManager__FilingDeadlinePassed(portfolioId, filingDeadline);
    }

    // --- AI Advisory Attachment (permissionless read of the assessor store) ---

    /// @notice Attach the published AI assessment to a submitted claim.
    ///         Permissionless: it only mirrors AIAssessor data into the lifecycle.
    ///         An anomalous assessment auto-freezes the claim (Sentinel unfreezes
    ///         after review). The assessment NEVER approves or pays anything.
    function attachAssessment(uint256 claimId) external {
        Claim storage c = _getClaim(claimId);
        if (c.status != ClaimStatus.SUBMITTED) revert ClaimManager__InvalidStatus(claimId, c.status);
        if (!aiAssessor.hasAssessment(claimId)) revert ClaimManager__AssessmentMissing(claimId);

        AIAssessor.Assessment memory a = aiAssessor.getAssessment(claimId);
        c.status = ClaimStatus.ASSESSED;

        emit ClaimAssessed(claimId, a.recommendation, a.scoreBps, a.anomalyScoreBps, a.sourceHash);

        if (aiAssessor.isAnomalous(claimId)) {
            c.frozen = true;
            emit ClaimAnomalyFlagged(claimId, a.anomalyScoreBps);
            emit ClaimFrozen(claimId, address(this));
        }
    }

    // --- Sentinel: Dispute & Freeze (risk powers only; no funds) ---

    /// @notice Open a dispute on a pending claim. Only SENTINEL_ROLE.
    function disputeClaim(uint256 claimId, string calldata reason) external onlyProtocolRole(SENTINEL_ROLE) {
        Claim storage c = _getClaim(claimId);
        if (c.status != ClaimStatus.SUBMITTED && c.status != ClaimStatus.ASSESSED) {
            revert ClaimManager__InvalidStatus(claimId, c.status);
        }
        c.status = ClaimStatus.DISPUTED;
        c.frozen = true;
        emit ClaimDisputed(claimId, msg.sender, reason);
    }

    /// @notice Operational freeze without a formal dispute. Only SENTINEL_ROLE.
    function freezeClaim(uint256 claimId) external onlyProtocolRole(SENTINEL_ROLE) {
        Claim storage c = _getClaim(claimId);
        if (c.status == ClaimStatus.PAID || c.status == ClaimStatus.REJECTED) {
            revert ClaimManager__InvalidStatus(claimId, c.status);
        }
        c.frozen = true;
        emit ClaimFrozen(claimId, msg.sender);
    }

    /// @notice Lift a freeze after review. Only SENTINEL_ROLE. Does not resolve
    ///         a formal dispute (that belongs to the committee).
    function unfreezeClaim(uint256 claimId) external onlyProtocolRole(SENTINEL_ROLE) {
        Claim storage c = _getClaim(claimId);
        if (c.status == ClaimStatus.DISPUTED) revert ClaimManager__InvalidStatus(claimId, c.status);
        c.frozen = false;
        emit ClaimUnfrozen(claimId, msg.sender);
    }

    // --- Claims Committee: the ONLY approval authority ---

    /// @notice Resolve a sentinel dispute. Only CLAIMS_COMMITTEE_ROLE.
    /// @param uphold True rejects the claim; false returns it to ASSESSED (unfrozen).
    function resolveDispute(uint256 claimId, bool uphold) external onlyProtocolRole(CLAIMS_COMMITTEE_ROLE) {
        Claim storage c = _getClaim(claimId);
        if (c.status != ClaimStatus.DISPUTED) revert ClaimManager__InvalidStatus(claimId, c.status);

        if (uphold) {
            c.status = ClaimStatus.REJECTED;
            openClaims[c.vault] -= 1;
        } else {
            c.status = ClaimStatus.ASSESSED;
            c.frozen = false;
        }
        emit ClaimDisputeResolved(claimId, msg.sender, uphold);
    }

    /// @notice Approve a claim and reserve funds in the vault.
    ///         NON_PARAMETRIC: requires an AI assessment on file (AI gate) AND an
    ///         elapsed dispute window AND no freeze.
    ///         PARAMETRIC: limited objective-trigger path; no assessment is
    ///         required, but its own challenge window must have elapsed, and
    ///         committee approval and freeze checks still apply.
    ///         The claims approved on a portfolio never add up past its cover,
    ///         and a claim never exceeds the line the paying vault holds on it.
    ///         The vault's reservePortfolioClaim enforces solvency (insolvency guard).
    /// @param claimId Claim to approve
    /// @param approvedAmount Amount approved, at most the amount requested
    function approveClaim(uint256 claimId, uint256 approvedAmount) external onlyProtocolRole(CLAIMS_COMMITTEE_ROLE) {
        Claim storage c = _getClaim(claimId);
        if (c.frozen) revert ClaimManager__ClaimFrozenError(claimId);
        if (approvedAmount == 0 || approvedAmount > c.requestedAmount) {
            revert ClaimManager__ApprovedAmountInvalid(approvedAmount, c.requestedAmount);
        }

        if (c.claimType == ClaimType.NON_PARAMETRIC) {
            // AI gate: advisory assessment must be on file (committee judges it).
            if (c.status != ClaimStatus.ASSESSED) revert ClaimManager__InvalidStatus(claimId, c.status);
        } else {
            // PARAMETRIC: limited path — SUBMITTED or ASSESSED, no assessment required.
            if (c.status != ClaimStatus.SUBMITTED && c.status != ClaimStatus.ASSESSED) {
                revert ClaimManager__InvalidStatus(claimId, c.status);
            }
        }
        // Liveness, for every type: the claim must have remained challengeable
        // for its whole window, so the Sentinel always has time to act.
        if (uint64(block.timestamp) <= c.challengeDeadline) {
            revert ClaimManager__DisputeWindowActive(claimId, c.challengeDeadline);
        }

        // Each claim is within the cover on its own; together they must be too,
        // or a portfolio could be claimed on several times over (review N-02).
        uint256 coverageLimit = portfolioRegistry.getPortfolio(c.portfolioId).coverageLimit;
        uint256 approvedTotal = approvedByPortfolio[c.portfolioId] + approvedAmount;
        if (approvedTotal > coverageLimit) {
            revert ClaimManager__CumulativeExceedsCoverage(c.portfolioId, approvedTotal, coverageLimit);
        }
        // Each vault covers only its share: the line it allocated to the
        // portfolio. The reserve consumes the line, so a later claim finds only
        // what is left of it.
        uint256 line = InsuranceVault(c.vault).portfolioAllocation(c.portfolioId);
        if (approvedAmount > line) {
            revert ClaimManager__ExceedsVaultLine(c.vault, c.portfolioId, approvedAmount, line);
        }

        c.status = ClaimStatus.APPROVED;
        c.approvedAmount = approvedAmount;
        approvedByPortfolio[c.portfolioId] = approvedTotal;
        // Decided: the reserve booked below carries the loss, the exits reopen.
        openClaims[c.vault] -= 1;

        // Vault enforces solvency: reverts if the reserve is not fully backed.
        InsuranceVault(c.vault).reservePortfolioClaim(claimId, c.portfolioId, approvedAmount);

        // Mint the soulbound receipt to the claimant (live until payout).
        // NOTE: the receipt's `vault` field is the ISSUER authorized to mark it
        // exercised (ClaimReceipt semantics); the paying vault is recorded in the
        // Claim struct and in the events.
        uint256 receiptId = claimReceipt.mint(c.claimant, c.portfolioId, approvedAmount, address(this));
        c.receiptId = receiptId;

        emit ClaimApproved(claimId, msg.sender, approvedAmount, receiptId);
    }

    /// @notice Reject a claim. Only CLAIMS_COMMITTEE_ROLE. If the claim had been
    ///         approved, the vault reserve is released back to the buffer.
    function rejectClaim(uint256 claimId, string calldata reason) external onlyProtocolRole(CLAIMS_COMMITTEE_ROLE) {
        Claim storage c = _getClaim(claimId);
        if (c.status == ClaimStatus.PAID || c.status == ClaimStatus.REJECTED) {
            revert ClaimManager__InvalidStatus(claimId, c.status);
        }

        if (c.status == ClaimStatus.APPROVED) {
            InsuranceVault(c.vault).releasePortfolioClaimReserve(claimId, c.portfolioId, c.approvedAmount);
            approvedByPortfolio[c.portfolioId] -= c.approvedAmount;
            c.approvedAmount = 0;
        } else {
            openClaims[c.vault] -= 1;
        }

        c.status = ClaimStatus.REJECTED;
        emit ClaimRejected(claimId, msg.sender, reason);
    }

    /// @notice True while a claim against `vault` awaits a decision and its
    ///         decision period is not over: the vault lets no capital out.
    /// @param vault Vault asked
    /// @return True when the exits of the vault are held
    function exitsHeld(address vault) external view returns (bool) {
        return openClaims[vault] != 0 && uint64(block.timestamp) <= holdUntil[vault];
    }

    // --- Settlement (permissionless once approved; vault executes) ---

    /// @notice Execute an approved claim: the VAULT pays the claimant from the
    ///         standing reserve. Permissionless: all authority checks already
    ///         happened (committee approval); a freeze still blocks execution.
    /// @dev A cedant that still owes premium on the portfolio is paid the claim
    ///      less what it owes. The part kept leaves the vault's reserve all the
    ///      same, as premium: to the PremiumDistributor, which passes it on as it
    ///      would a premium the cedant had paid. The claim is paid in full as far
    ///      as the reserve and the receipt go.
    function executeClaim(uint256 claimId) external nonReentrant {
        Claim storage c = _getClaim(claimId);
        if (c.status != ClaimStatus.APPROVED) revert ClaimManager__InvalidStatus(claimId, c.status);
        if (c.frozen) revert ClaimManager__ClaimFrozenError(claimId);
        // The payee is checked again when it is paid, not only when it filed
        // (review N-09): a blocked address receives no USDC.
        if (InsuranceVault(c.vault).complianceRegistry().isBlocked(c.claimant)) {
            revert ClaimManager__PayeeBlocked(c.claimant);
        }

        // SECURITY: status flips BEFORE the external payout call (CEI),
        // making double payout impossible.
        c.status = ClaimStatus.PAID;

        IPremiumOffset distributor = premiumDistributor;
        uint256 offset =
            address(distributor) == address(0) ? 0 : distributor.claimOffset(c.portfolioId, c.approvedAmount);
        if (offset > c.approvedAmount) offset = c.approvedAmount;
        if (offset < c.approvedAmount) {
            uint256 cash = c.approvedAmount - offset;
            // The claims fee is the cedant's to pay: it comes out of what the cedant would
            // receive, never out of the vault on top. Rounded up, as a fee. A treasury that
            // cannot receive must not stop a claim: the cedant is then paid in full.
            address treasury = protocolRoles.treasury();
            uint256 fee = treasury == address(0) ? 0 : (cash * claimsFeeBps + BASIS_POINTS - 1) / BASIS_POINTS;
            if (fee != 0) {
                try InsuranceVault(c.vault).payPortfolioClaim(claimId, c.portfolioId, treasury, fee) {
                    emit ClaimsFeeCharged(claimId, treasury, fee);
                } catch {
                    fee = 0;
                }
            }
            if (cash != fee) {
                InsuranceVault(c.vault).payPortfolioClaim(claimId, c.portfolioId, c.claimant, cash - fee);
            }
        }
        if (offset != 0) {
            emit ClaimOffsetAgainstPremium(claimId, c.portfolioId, offset, c.approvedAmount - offset);
            InsuranceVault(c.vault).payPortfolioClaim(claimId, c.portfolioId, address(distributor), offset);
            distributor.receiveClaimOffset(c.portfolioId, offset);
        }

        // Burn the receipt (marks it exercised).
        claimReceipt.markExercised(c.receiptId);

        emit ClaimPaid(claimId, c.claimant, c.approvedAmount, c.receiptId);
    }

    // --- Views ---

    /// @notice Full claim record (reverts when unknown).
    function getClaim(uint256 claimId) external view returns (Claim memory) {
        Claim memory c = _claims[claimId];
        if (c.claimant == address(0)) revert ClaimManager__ClaimNotFound(claimId);
        return c;
    }

    /// @notice Number of claims ever submitted.
    function getClaimCount() external view returns (uint256) {
        return nextClaimId;
    }

    // --- Internal ---

    function _getClaim(uint256 claimId) internal view returns (Claim storage c) {
        c = _claims[claimId];
        if (c.claimant == address(0)) revert ClaimManager__ClaimNotFound(claimId);
    }
}

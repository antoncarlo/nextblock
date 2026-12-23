// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {ClaimManager} from "../ClaimManager.sol";
import {InsuranceVault} from "../InsuranceVault.sol";
import {PortfolioRegistry} from "../PortfolioRegistry.sol";
import {ProtocolRoles, ProtocolRoleConstants} from "../ProtocolRoles.sol";
import {VaultFactory} from "../VaultFactory.sol";
import {ITreatyDesk} from "./ITreatyDesk.sol";

/// @title TreatyDesk
/// @author Anton Carlo Santoro
/// @custom:security-contact info@nextblock.finance
/// @notice One treaty, one vault, one amount, one end. The desk collects the capital of a
///         treaty before the cover starts and keeps it there until the treaty is closed.
///
///         RAISE: an Underwriting Curator opens the treaty of a vault dedicated to the
///         company, with the amount to reach and a deadline not later than the start of the
///         cover. Screened investors and strategies commit USDC, held here and nowhere else.
///         When the amount is reached the allocator writes the line: in that transaction
///         the USDC enters the vault and every backer receives its shares. When it is not
///         reached by the deadline, everyone takes back exactly what it put in.
///
///         COVER: the line is written whole or not at all, so the company is never covered
///         by a vault that is not full. Until the treaty is closed (cover over, time to file
///         over, every claim decided and paid) the line cannot be released.
///
///         RENEWAL: the company gives notice before the end; a new treaty is opened on the
///         same vault with a new portfolio, at a new price. Investors who stay say so. The
///         new year starts only on the shares that stay and on new USDC, and only once the
///         old one is closed: capital held for the claims of a year never backs the next,
///         and new money never pays the claims of the old one.
/// @dev The VaultAllocator calls beforeAllocation and beforeDeallocation. The desk is an
///      approved venue of the ComplianceRegistry: it only passes USDC on, and the shares are
///      minted straight to the backers, each screened again at that moment.
///      The vault refuses premium until its line is written, so none is paid for a cover
///      that never starts.
contract TreatyDesk is ITreatyDesk, ProtocolRoleConstants, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // --- Types ---

    /// @notice A treaty and its raise.
    struct Treaty {
        address vault;
        uint64 deadline; // last moment to reach the amount
        bool cancelled;
        uint256 portfolioId;
        uint256 target; // the line the vault writes, USDC
        uint64 inception; // start of the cover
        uint64 expiry; // end of the cover
        uint64 filledAt; // when the line was written; zero before
        uint256 previous; // the treaty it follows in the same vault, or zero
        uint256 committed; // USDC held here for it
    }

    // --- Constants ---

    /// @notice Basis-points denominator.
    uint256 public constant BPS = 10_000;
    /// @notice A commitment is at least one part in this many of the capital needed, so
    ///         that writing the line touches a bounded number of backers.
    uint256 public constant MAX_BACKERS = 32;
    /// @notice The same bound for the investors who stay for another year.
    uint256 public constant MAX_STAYERS = 100;
    /// @notice Longest raise governance may allow.
    uint64 public constant RAISE_CEILING = 180 days;
    /// @notice Longest renewal notice governance may ask for.
    uint64 public constant NOTICE_CEILING = 180 days;

    // --- Immutables ---

    /// @notice Central role manager.
    ProtocolRoles public immutable protocolRoles;
    /// @notice The factory of the vaults that may carry a treaty.
    VaultFactory public immutable vaultFactory;
    /// @notice The registry of the portfolios.
    PortfolioRegistry public immutable portfolioRegistry;
    /// @notice The only contract that writes and releases lines.
    address public immutable vaultAllocator;
    /// @notice USDC.
    IERC20 public immutable asset;

    // --- State ---

    /// @notice Longest raise.
    uint64 public maxRaise = 60 days;
    /// @notice Notice a company gives before the end of the cover to renew.
    uint64 public renewalNotice = 90 days;
    /// @notice Number of treaties opened; ids start from 1.
    uint256 public treatyCount;
    /// @notice True once a treaty has been opened on the vault. Never cleared.
    mapping(address => bool) public isTreatyVault;
    /// @notice The last treaty the vault carries or carried.
    mapping(address => uint256) public currentOf;
    /// @notice The company asked to renew the treaty in time.
    mapping(uint256 => bool) public renewalAsked;
    /// @notice USDC committed per treaty and backer.
    mapping(uint256 => mapping(address => uint256)) public commitmentOf;
    /// @notice Shares a holder keeps in the vault for a treaty.
    mapping(uint256 => mapping(address => uint256)) public stayOf;
    /// @notice USDC of a backer left out of a raise, for it to take back.
    mapping(uint256 => mapping(address => uint256)) public leftOutOf;
    /// @inheritdoc ITreatyDesk
    mapping(address => mapping(address => uint256)) public pendingOf;

    mapping(uint256 => Treaty) private _treaties;
    mapping(address => uint256) private _raising;
    mapping(address => mapping(uint256 => uint256)) private _lineOf;
    mapping(uint256 => address[]) private _backers;
    mapping(uint256 => address[]) private _stayers;
    mapping(uint256 => mapping(address => bool)) private _placed;

    // --- Events ---

    /// @notice A treaty was opened and its raise started.
    event TreatyOpened(
        uint256 indexed id,
        address indexed vault,
        uint256 indexed portfolioId,
        uint256 target,
        uint64 deadline,
        uint64 inception,
        uint64 expiry
    );
    /// @notice USDC committed to a raise.
    event Committed(uint256 indexed id, address indexed backer, uint256 assets, uint256 missing);
    /// @notice An investor stays for the new year with `shares`.
    event StayConfirmed(uint256 indexed id, address indexed holder, uint256 shares);
    /// @notice The vault is full: the line is being written and the backers hold their shares.
    event TreatyFilled(uint256 indexed id, address indexed vault, uint256 assets);
    /// @notice A backer could no longer receive shares: its USDC stays here for it.
    event BackerLeftOut(uint256 indexed id, address indexed backer, uint256 assets);
    /// @notice USDC returned to a backer.
    event Refunded(uint256 indexed id, address indexed backer, uint256 assets);
    /// @notice The raise was cancelled.
    event TreatyCancelled(uint256 indexed id, address indexed by);
    /// @notice The company asked to renew.
    event RenewalRequested(uint256 indexed id, address indexed cedant);
    /// @notice The time limits changed.
    event LimitsSet(uint64 maxRaise, uint64 renewalNotice);

    // --- Errors ---

    /// @notice Zero or malformed parameter.
    error TreatyDesk__InvalidParams();
    /// @notice The caller lacks the role or the position the call needs.
    error TreatyDesk__Unauthorized(address caller);
    /// @notice The vault is not dedicated to the company of the portfolio, or not under this desk's allocator.
    error TreatyDesk__WrongVault(address vault);
    /// @notice The vault already carries lines, or raises for another treaty.
    error TreatyDesk__VaultBusy(address vault);
    /// @notice The company did not ask in time to renew the treaty the vault carries.
    error TreatyDesk__NoRenewalNotice(uint256 id);
    /// @notice The treaty is not in the status the call needs.
    error TreatyDesk__WrongStatus(uint256 id, Status status);
    /// @notice The commitment is outside what the raise can take now.
    error TreatyDesk__CommitmentOutOfRange(uint256 assets, uint256 minimum, uint256 missing);
    /// @notice The amount is not reached: `missing` USDC to go.
    error TreatyDesk__NotFull(uint256 id, uint256 missing);
    /// @notice The line of a treaty is written whole.
    error TreatyDesk__WholeLineOnly(uint256 amount, uint256 target);
    /// @notice The capital still answers for the cover or the claims of this treaty.
    error TreatyDesk__StillOpen(uint256 id);
    /// @notice The backer can still receive its shares.
    error TreatyDesk__BackerEligible(address backer);
    /// @notice Nothing to return.
    error TreatyDesk__NothingToRefund();

    modifier onlyProtocolRole(bytes32 role) {
        if (!protocolRoles.hasRole(role, msg.sender)) revert TreatyDesk__Unauthorized(msg.sender);
        _;
    }

    modifier onlyAllocatorContract() {
        if (msg.sender != vaultAllocator) revert TreatyDesk__Unauthorized(msg.sender);
        _;
    }

    /// @param vaultFactory_ The factory of the vaults
    /// @param portfolioRegistry_ The registry of the portfolios
    /// @param vaultAllocator_ The contract that writes the lines
    constructor(address vaultFactory_, address portfolioRegistry_, address vaultAllocator_) {
        if (vaultFactory_ == address(0) || portfolioRegistry_ == address(0) || vaultAllocator_ == address(0)) {
            revert TreatyDesk__InvalidParams();
        }
        vaultFactory = VaultFactory(vaultFactory_);
        protocolRoles = VaultFactory(vaultFactory_).protocolRoles();
        asset = IERC20(VaultFactory(vaultFactory_).asset());
        portfolioRegistry = PortfolioRegistry(portfolioRegistry_);
        vaultAllocator = vaultAllocator_;
        emit LimitsSet(maxRaise, renewalNotice);
    }

    // --- Governance ---

    /// @notice Set the time limits. Only OWNER_ROLE. Raises already open keep their deadline.
    /// @param maxRaise_ Longest raise
    /// @param renewalNotice_ Notice a company gives to renew
    function setLimits(uint64 maxRaise_, uint64 renewalNotice_) external onlyProtocolRole(OWNER_ROLE) {
        if (maxRaise_ == 0 || maxRaise_ > RAISE_CEILING || renewalNotice_ > NOTICE_CEILING) {
            revert TreatyDesk__InvalidParams();
        }
        maxRaise = maxRaise_;
        renewalNotice = renewalNotice_;
        emit LimitsSet(maxRaise_, renewalNotice_);
    }

    // --- Curator ---

    /// @notice Open the treaty of `vault` on an approved portfolio of its company. Only
    ///         UNDERWRITING_CURATOR_ROLE.
    /// @dev The cover starts after the raise ends, so no loss can come before the capital.
    /// @param vault A vault dedicated to the company of the portfolio
    /// @param portfolioId The portfolio
    /// @param target The line to write, at most the cover of the portfolio
    /// @param deadline Last moment to reach the amount, not after the cover starts
    /// @return id The treaty
    function open(address vault, uint256 portfolioId, uint256 target, uint64 deadline)
        external
        onlyProtocolRole(UNDERWRITING_CURATOR_ROLE)
        returns (uint256 id)
    {
        if (!vaultFactory.isVault(vault)) revert TreatyDesk__WrongVault(vault);
        PortfolioRegistry.Portfolio memory pf = portfolioRegistry.getPortfolio(portfolioId);
        if (
            InsuranceVault(vault).dedicatedCedant() != pf.cedant
                || InsuranceVault(vault).vaultAllocator() != vaultAllocator
        ) {
            revert TreatyDesk__WrongVault(vault);
        }
        if (
            target == 0 || target > pf.coverageLimit || deadline <= block.timestamp
                || deadline > block.timestamp + maxRaise || deadline > pf.inceptionTime
                || !portfolioRegistry.isAllocatable(portfolioId) || _lineOf[vault][portfolioId] != 0
        ) revert TreatyDesk__InvalidParams();
        if (statusOf(_raising[vault]) == Status.Raising) revert TreatyDesk__VaultBusy(vault);

        uint256 previous = currentOf[vault];
        if (previous == 0) {
            if (InsuranceVault(vault).totalPortfolioAllocated() != 0) revert TreatyDesk__VaultBusy(vault);
        } else if (statusOf(previous) != Status.Closed && !renewalAsked[previous]) {
            revert TreatyDesk__NoRenewalNotice(previous);
        }

        id = ++treatyCount;
        _treaties[id] = Treaty({
            vault: vault,
            deadline: deadline,
            cancelled: false,
            portfolioId: portfolioId,
            target: target,
            inception: pf.inceptionTime,
            expiry: pf.expiryTime,
            filledAt: 0,
            previous: previous,
            committed: 0
        });
        _raising[vault] = id;
        isTreatyVault[vault] = true;
        emit TreatyOpened(id, vault, portfolioId, target, deadline, pf.inceptionTime, pf.expiryTime);
    }

    /// @notice Give up a raise: the backers take back their USDC at once. Only UNDERWRITING_CURATOR_ROLE.
    /// @param id The treaty
    function cancel(uint256 id) external onlyProtocolRole(UNDERWRITING_CURATOR_ROLE) {
        _requireStatus(id, Status.Raising);
        _treaties[id].cancelled = true;
        emit TreatyCancelled(id, msg.sender);
    }

    // --- Company ---

    /// @notice Ask to renew the treaty `vault` carries. Only its company, with the notice
    ///         governance asks for.
    /// @param vault The vault
    function requestRenewal(address vault) external {
        uint256 id = currentOf[vault];
        _requireStatus(id, Status.Active);
        if (msg.sender != InsuranceVault(vault).dedicatedCedant()) revert TreatyDesk__Unauthorized(msg.sender);
        if (block.timestamp + renewalNotice > _treaties[id].expiry) revert TreatyDesk__InvalidParams();
        renewalAsked[id] = true;
        emit RenewalRequested(id, msg.sender);
    }

    // --- Investors ---

    /// @inheritdoc ITreatyDesk
    /// @dev Locked until the vault fills or the raise is over.
    function commit(address vault, uint256 assets) external nonReentrant {
        uint256 id = _raising[vault];
        _requireStatus(id, Status.Raising);
        InsuranceVault(vault).complianceRegistry().requireCanReceive(msg.sender);
        uint256 needed = missing(id);
        uint256 minimum = Math.min(_part(id, MAX_BACKERS), needed);
        if (assets == 0 || assets < minimum || assets > needed) {
            revert TreatyDesk__CommitmentOutOfRange(assets, minimum, needed);
        }
        if (commitmentOf[id][msg.sender] == 0) _backers[id].push(msg.sender);
        commitmentOf[id][msg.sender] += assets;
        pendingOf[vault][msg.sender] += assets;
        _treaties[id].committed += assets;
        emit Committed(id, msg.sender, assets, needed - assets);
        asset.safeTransferFrom(msg.sender, address(this), assets);
    }

    /// @inheritdoc ITreatyDesk
    /// @dev A promise, not a lock: what the holder no longer has when the line is written
    ///      does not count. A new call replaces the number of shares.
    function stay(address vault, uint256 shares) external {
        uint256 id = _raising[vault];
        _requireStatus(id, Status.Raising);
        if (
            _treaties[id].previous == 0 || shares == 0 || shares > InsuranceVault(vault).balanceOf(msg.sender)
                || InsuranceVault(vault).convertToAssets(shares) < _part(id, MAX_STAYERS)
        ) revert TreatyDesk__InvalidParams();
        if (stayOf[id][msg.sender] == 0) {
            if (_stayers[id].length == MAX_STAYERS) revert TreatyDesk__InvalidParams();
            _stayers[id].push(msg.sender);
        }
        stayOf[id][msg.sender] = shares;
        emit StayConfirmed(id, msg.sender, shares);
    }

    /// @notice Leave out of a raise a backer that can no longer receive the shares, so that
    ///         one lapsed screening does not stop the others: its place is free again and its
    ///         USDC waits here for it. Anyone may call it, except while the vault is paused:
    ///         then nobody can receive shares, and nobody is left out for it.
    /// @param id The treaty
    /// @param backer The backer
    function leaveOut(uint256 id, address backer) external {
        _requireStatus(id, Status.Raising);
        Treaty storage t = _treaties[id];
        uint256 assets = commitmentOf[id][backer];
        if (
            assets == 0 || InsuranceVault(t.vault).complianceRegistry().vaultPaused(t.vault)
                || InsuranceVault(t.vault).maxDeposit(backer) >= assets
        ) {
            revert TreatyDesk__BackerEligible(backer);
        }
        commitmentOf[id][backer] = 0;
        leftOutOf[id][backer] += assets;
        t.committed -= assets;
        emit BackerLeftOut(id, backer, assets);
    }

    /// @inheritdoc ITreatyDesk
    /// @dev Only the backer itself: a contract that backs a treaty books what comes back.
    function refund(uint256 id) external nonReentrant returns (address vault, uint256 assets) {
        uint256 aside = leftOutOf[id][msg.sender];
        assets = commitmentOf[id][msg.sender];
        if (assets + aside == 0) revert TreatyDesk__NothingToRefund();
        Status status = statusOf(id);
        // What was left out can go at any time; the rest once the raise is over.
        if (status == Status.Raising) {
            if (aside == 0) revert TreatyDesk__WrongStatus(id, status);
            assets = 0;
        }
        vault = _treaties[id].vault;
        if (InsuranceVault(vault).complianceRegistry().isBlocked(msg.sender)) {
            revert TreatyDesk__Unauthorized(msg.sender);
        }
        _release(id, vault, msg.sender, assets);
        leftOutOf[id][msg.sender] = 0;
        pendingOf[vault][msg.sender] -= aside;
        assets += aside;
        emit Refunded(id, msg.sender, assets);
        asset.safeTransfer(msg.sender, assets);
    }

    // --- Allocator ---

    /// @inheritdoc ITreatyDesk
    /// @dev Vaults without a treaty pass through. For the others the raise must be full: the
    ///      USDC enters the vault here, and the allocator writes the line right after.
    function beforeAllocation(address vault, uint256 portfolioId, uint256 amount)
        external
        onlyAllocatorContract
        nonReentrant
    {
        if (!isTreatyVault[vault]) return;
        uint256 id = _raising[vault];
        _requireStatus(id, Status.Raising);
        Treaty storage t = _treaties[id];
        if (t.portfolioId != portfolioId) revert TreatyDesk__InvalidParams();
        if (amount != t.target) revert TreatyDesk__WholeLineOnly(amount, t.target);
        if (t.previous != 0) {
            if (statusOf(t.previous) != Status.Closed) revert TreatyDesk__StillOpen(t.previous);
            // The old line is released first, or it would still be counted on the capital.
            if (InsuranceVault(vault).totalPortfolioAllocated() != 0) revert TreatyDesk__VaultBusy(vault);
        }
        _fill(id, t, vault);
    }

    /// @inheritdoc ITreatyDesk
    function beforeDeallocation(address vault, uint256 portfolioId) external view {
        uint256 id = _lineOf[vault][portfolioId];
        if (id != 0 && statusOf(id) != Status.Closed) revert TreatyDesk__StillOpen(id);
    }

    // --- Views ---

    /// @inheritdoc ITreatyDesk
    function statusOf(uint256 id) public view returns (Status) {
        Treaty storage t = _treaties[id];
        if (t.vault == address(0)) return Status.None;
        if (t.filledAt != 0) return _isClosed(t) ? Status.Closed : Status.Active;
        if (t.cancelled || block.timestamp > t.deadline || !portfolioRegistry.isAllocatable(t.portfolioId)) {
            return Status.Failed;
        }
        return Status.Raising;
    }

    /// @inheritdoc ITreatyDesk
    function raisingOf(address vault) public view returns (uint256) {
        uint256 id = _raising[vault];
        return statusOf(id) == Status.Raising ? id : 0;
    }

    /// @inheritdoc ITreatyDesk
    function datesOf(uint256 id) external view returns (uint64 deadline, uint64 inception, uint64 expiry) {
        Treaty storage t = _treaties[id];
        return (t.deadline, t.inception, t.expiry);
    }

    /// @inheritdoc ITreatyDesk
    function coverEnd(address vault, address holder) external view returns (uint64) {
        uint256 id = raisingOf(vault);
        if (id != 0 && (commitmentOf[id][holder] != 0 || stayOf[id][holder] != 0)) return _treaties[id].expiry;
        id = currentOf[vault];
        return _placed[id][holder] || stayOf[id][holder] != 0 ? _treaties[id].expiry : 0;
    }

    /// @inheritdoc ITreatyDesk
    /// @dev None until the treaty the vault carries is closed; then all of them, less those
    ///      kept for the year being raised.
    function freeShares(address vault, address holder) external view returns (uint256) {
        if (statusOf(currentOf[vault]) != Status.Closed) return 0;
        uint256 held = InsuranceVault(vault).balanceOf(holder);
        uint256 kept = stayOf[raisingOf(vault)][holder];
        return held > kept ? held - kept : 0;
    }

    /// @notice One treaty.
    /// @param id The treaty
    /// @return What was recorded
    function getTreaty(uint256 id) external view returns (Treaty memory) {
        return _treaties[id];
    }

    /// @notice Who committed USDC to a treaty.
    /// @param id The treaty
    /// @return The backers, in order of entry
    function backersOf(uint256 id) external view returns (address[] memory) {
        return _backers[id];
    }

    /// @notice Capital the vault needs to write the line and keep its liquidity buffer.
    /// @param id The treaty
    /// @return USDC (6 decimals), rounded up
    function required(uint256 id) public view returns (uint256) {
        Treaty storage t = _treaties[id];
        if (t.vault == address(0)) return 0;
        uint256 investable = BPS - InsuranceVault(t.vault).bufferRatioBps();
        // A vault that keeps everything liquid can never write a line.
        return investable == 0 ? type(uint256).max : Math.mulDiv(t.target, BPS, investable, Math.Rounding.Ceil);
    }

    /// @notice USDC still to commit before the line can be written.
    /// @param id The treaty
    /// @return USDC (6 decimals)
    function missing(uint256 id) public view returns (uint256) {
        uint256 need = required(id);
        uint256 have = _treaties[id].committed + _stayingAssets(id);
        return need > have ? need - have : 0;
    }

    // --- Internal ---

    /// @dev Places the USDC of the backers. One that can no longer receive shares stops it
    ///      until it is left out.
    function _fill(uint256 id, Treaty storage t, address vault) internal {
        uint256 short = missing(id);
        if (short != 0) revert TreatyDesk__NotFull(id, short);
        address[] memory backers = _backers[id];
        uint256[] memory amounts = new uint256[](backers.length);
        uint256 total = t.committed;

        // Every write before the vault is called.
        t.filledAt = uint64(block.timestamp);
        _raising[vault] = 0;
        currentOf[vault] = id;
        _lineOf[vault][t.portfolioId] = id;
        for (uint256 i = 0; i < backers.length; ++i) {
            amounts[i] = commitmentOf[id][backers[i]];
            if (amounts[i] == 0) continue;
            _placed[id][backers[i]] = true;
            _release(id, vault, backers[i], amounts[i]);
        }
        emit TreatyFilled(id, vault, total);

        asset.forceApprove(vault, total);
        for (uint256 i = 0; i < backers.length; ++i) {
            if (amounts[i] == 0) continue;
            // The shares go to the backer; the vault sets their number.
            // slither-disable-next-line unused-return
            InsuranceVault(vault).deposit(amounts[i], backers[i]);
        }
    }

    /// @dev Worth of the shares that stay, for what their holders still have.
    function _stayingAssets(uint256 id) internal view returns (uint256) {
        address[] storage stayers = _stayers[id];
        uint256 n = stayers.length;
        if (n == 0) return 0;
        InsuranceVault vault = InsuranceVault(_treaties[id].vault);
        uint256 shares = 0;
        for (uint256 i = 0; i < n; ++i) {
            shares += Math.min(stayOf[id][stayers[i]], vault.balanceOf(stayers[i]));
        }
        return vault.convertToAssets(shares);
    }

    /// @dev One part in `parts` of the capital needed, rounded up.
    function _part(uint256 id, uint256 parts) internal view returns (uint256) {
        return Math.ceilDiv(required(id), parts);
    }

    /// @dev Takes a commitment out of the books.
    function _release(uint256 id, address vault, address backer, uint256 assets) internal {
        commitmentOf[id][backer] = 0;
        pendingOf[vault][backer] -= assets;
        _treaties[id].committed -= assets;
    }

    /// @dev Cover over, time to file over, nothing undecided, nothing unpaid.
    function _isClosed(Treaty storage t) internal view returns (bool) {
        InsuranceVault vault = InsuranceVault(t.vault);
        ClaimManager claims = ClaimManager(vault.claimManager());
        return block.timestamp > uint256(t.expiry) + claims.FILING_PERIOD() && claims.openClaims(t.vault) == 0
            && vault.totalPendingClaims() == 0;
    }

    function _requireStatus(uint256 id, Status wanted) internal view {
        Status status = statusOf(id);
        if (status != wanted) revert TreatyDesk__WrongStatus(id, status);
    }
}

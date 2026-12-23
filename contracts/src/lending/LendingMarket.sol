// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {ProtocolRoles, ProtocolRoleConstants} from "../ProtocolRoles.sol";
import {IComplianceRegistry} from "../ComplianceRegistry.sol";
import {NavShareOracle} from "./NavShareOracle.sol";

/// @title IBondReserve
/// @notice What the market asks of the book of its bonds.
interface IBondReserve {
    /// @notice What the open bonds are worth now, income earned so far included.
    /// @return total USDC (6 decimals)
    function value() external view returns (uint256 total);
}

/// @title LendingMarket
/// @author Anton Carlo Santoro
/// @notice Isolated, permissioned lending market in Morpho-Blue grammar: one
///         collateral asset (`nbUSDC` shares of one InsuranceVault) and one loan
///         asset (USDC). Whitelisted institutional lenders supply USDC and earn
///         interest; whitelisted holders post `nbUSDC` collateral and borrow USDC.
///
///         The market must be registered as an `approvedVenue` in the
///         ComplianceRegistry so it can custody restricted shares. It holds NO
///         power over the InsuranceVault: it only custodies shares and reads NAV.
///
///         Lifecycle: lenders supply/withdraw USDC (virtual-share accounting for
///         first-depositor inflation protection, supply cap); borrowers post/
///         withdraw nbUSDC collateral and borrow/repay USDC bounded by `lltvBps`;
///         interest accrues on a utilization-based linear IRM with a protocol fee;
///         unhealthy positions (above `liqLtvBps`) are liquidated at a
///         `liqIncentiveBps` discount, with residual bad debt socialized to
///         suppliers. NAV is read from the guarded NavShareOracle: a stale/paused
///         feed freezes borrowing and collateral withdrawal.
///
///         USDC nobody borrows can be put in government bonds through a BondReserve
///         named by governance. The bonds are part of what the lenders own: their
///         income raises the supply book as it is earned, a loss lowers it. They are
///         not cash: withdrawals and loans are paid from the USDC in the market, and
///         wait for the bonds to be sold when it is not enough.
contract LendingMarket is ProtocolRoleConstants, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // --- Constants ---
    uint256 internal constant MAX_BPS = 10_000;
    /// @dev Virtual shares/assets offset (Morpho-style) to neutralize the
    ///      first-depositor share-inflation attack on the supply book.
    uint256 internal constant VIRTUAL_SHARES = 1e6;
    uint256 internal constant VIRTUAL_ASSETS = 1;
    uint256 internal constant WAD = 1e18;

    // --- Construction params ---
    struct MarketParams {
        address loanToken; // USDC
        address collateralToken; // nbUSDC vault (ERC-4626 share token)
        address oracle; // NavShareOracle
        address protocolRoles; // central RBAC
        address compliance; // ComplianceRegistry
        uint256 lltvBps; // max loan-to-value for borrowing
        uint256 liqLtvBps; // liquidation threshold (>= lltvBps)
        uint256 liqIncentiveBps; // liquidator bonus
        uint256 protocolFeeBps; // fee on accrued interest and on bond income
        uint256 supplyCap; // 0 = unlimited
        uint256 borrowCap; // 0 = unlimited
        address feeRecipient; // protocol fee sink
        uint256 baseRatePerSecondWad; // IRM intercept (per-second, WAD)
        uint256 slopePerSecondWad; // IRM slope vs utilization (per-second, WAD)
    }

    // --- Immutables ---
    /// @notice Loan asset (USDC).
    IERC20 public immutable loanToken;
    /// @notice Collateral asset (restricted nbUSDC vault shares).
    IERC20 public immutable collateralToken;
    /// @notice NAV-per-share attestation source used to value collateral.
    NavShareOracle public immutable oracle;
    /// @notice Central protocol access manager (on-chain RBAC).
    ProtocolRoles public immutable protocolRoles;
    /// @notice Compliance registry gating every participant.
    IComplianceRegistry public immutable compliance;

    // --- Risk parameters ---
    /// @notice Max loan-to-value at borrow time (bps).
    uint256 public lltvBps;
    /// @notice LTV at/above which a position becomes liquidatable (bps).
    uint256 public liqLtvBps;
    /// @notice Liquidator bonus on seized collateral (bps).
    uint256 public liqIncentiveBps;
    /// @notice Share of the interest and of the bond income taken as protocol fee (bps).
    uint256 public protocolFeeBps;
    /// @notice Max total supplied loan assets.
    uint256 public supplyCap;
    /// @notice Max total borrowed assets.
    uint256 public borrowCap;
    /// @notice Recipient of protocol fee shares.
    address public feeRecipient;
    /// @notice Interest model: base rate per second (WAD).
    uint256 public baseRatePerSecondWad;
    /// @notice Interest model: utilization slope per second (WAD).
    uint256 public slopePerSecondWad;

    // --- Supply book ---
    /// @notice Total loan assets supplied (incl. accrued interest).
    uint256 public totalSupplyAssets;
    /// @notice Total supply shares outstanding.
    uint256 public totalSupplyShares;
    /// @notice Supply shares per lender.
    mapping(address => uint256) public supplyShares;

    // --- Collateral book ---
    /// @notice nbUSDC collateral shares posted per borrower.
    mapping(address => uint256) public collateralOf;
    /// @notice Total collateral shares deposited.
    uint256 public totalCollateral;

    // --- Borrow book ---
    /// @notice Total borrowed assets (incl. accrued interest).
    uint256 public totalBorrowAssets;
    /// @notice Total borrow shares outstanding.
    uint256 public totalBorrowShares;
    /// @notice Borrow shares per borrower.
    mapping(address => uint256) public borrowShares;

    // --- Government bonds ---
    /// @notice Book of the bonds bought with the market's free USDC; zero when there is none.
    address public bondReserve;
    /// @notice Value of the bonds at the last accrual, part of `totalSupplyAssets`.
    uint256 public bondAssets;

    // --- Accrual ---
    /// @notice Timestamp of the last interest accrual.
    uint64 public lastAccrued;

    // --- Emergency ---
    /// @notice Sentinel circuit breaker: blocks state-changing entrypoints.
    bool public paused;

    // --- Events ---
    /// @notice Emitted on lender supply.
    event Supply(address indexed lender, uint256 assets, uint256 shares);
    /// @notice Emitted on lender withdrawal.
    event Withdraw(address indexed lender, address indexed to, uint256 assets, uint256 shares);
    /// @notice Emitted when a borrower deposits collateral.
    event CollateralDeposited(address indexed borrower, uint256 shares);
    /// @notice Emitted when a borrower withdraws collateral.
    event CollateralWithdrawn(address indexed borrower, address indexed to, uint256 shares);
    /// @notice Emitted on borrow.
    event Borrow(address indexed borrower, address indexed to, uint256 assets, uint256 shares);
    /// @notice Emitted on repay.
    event Repay(address indexed borrower, uint256 assets, uint256 shares);
    /// @notice Emitted on interest accrual (incl. protocol fee shares).
    event AccrueInterest(uint256 interest, uint256 feeShares);
    /// @notice Emitted on liquidation (debt repaid, collateral seized).
    event Liquidate(address indexed liquidator, address indexed borrower, uint256 repaid, uint256 seized);
    /// @notice Emitted when residual debt is socialized after full seizure.
    event BadDebtRealized(address indexed borrower, uint256 assets);
    /// @notice Emitted when the Sentinel pauses the market.
    event Paused(address indexed by);
    /// @notice Emitted when the Sentinel unpauses the market.
    event Unpaused(address indexed by);
    /// @notice Emitted when risk parameters are updated.
    event RiskParamsUpdated(uint256 lltvBps, uint256 liqLtvBps, uint256 liqIncentiveBps);
    /// @notice Emitted when supply/borrow caps are updated.
    event CapsUpdated(uint256 supplyCap, uint256 borrowCap);
    /// @notice Emitted when the protocol fee is updated.
    event ProtocolFeeUpdated(uint256 protocolFeeBps);
    /// @notice Emitted when governance names the book of the bonds.
    event BondReserveSet(address indexed bondReserve);
    /// @notice Emitted when free USDC goes to the custodian to buy bonds.
    event BondsFunded(address indexed custodian, uint256 assets);
    /// @notice Emitted when the USDC of a bond comes back, against its recorded value
    ///         (incl. protocol fee shares on what exceeds it).
    event BondsReturned(uint256 proceeds, uint256 bookValue, uint256 feeShares);
    /// @notice Emitted when the value of the bonds changes: income earned (incl. protocol
    ///         fee shares) or a write down.
    event BondsRevalued(uint256 oldValue, uint256 newValue, uint256 feeShares);

    // --- Errors ---
    /// @notice Zero address/value or otherwise malformed parameters.
    error LendingMarket__InvalidParams();
    /// @notice Amount must be non-zero.
    error LendingMarket__ZeroAmount();
    /// @notice Account fails the compliance gate.
    error LendingMarket__NotWhitelisted(address account);
    /// @notice Supply would exceed the cap.
    error LendingMarket__SupplyCapExceeded(uint256 cap);
    /// @notice Caller holds fewer shares than requested.
    error LendingMarket__InsufficientShares();
    /// @notice Collateral balance too low for the request.
    error LendingMarket__InsufficientCollateral();
    /// @notice Action would leave the position undercollateralized.
    error LendingMarket__HealthFactorTooLow();
    /// @notice Not enough idle liquidity in the market.
    error LendingMarket__InsufficientLiquidity();
    /// @notice Borrow would exceed the cap.
    error LendingMarket__BorrowCapExceeded(uint256 cap);
    /// @notice Position has no debt.
    error LendingMarket__NoDebt();
    /// @notice Liquidation attempted on a healthy position.
    error LendingMarket__PositionHealthy();
    /// @notice Caller lacks the required ProtocolRoles role.
    error LendingMarket__Unauthorized(address caller, bytes32 role);
    /// @notice Market is paused.
    error LendingMarket__Paused();
    /// @notice The book of the bonds cannot change while it holds some.
    error LendingMarket__BondsOpen(uint256 value);
    /// @notice Only the BondReserve moves the bond money.
    error LendingMarket__NotBondReserve(address caller);

    /// @notice Deploys an isolated market from explicit packed parameters.
    constructor(MarketParams memory p) {
        if (
            p.loanToken == address(0) || p.collateralToken == address(0) || p.oracle == address(0)
                || p.protocolRoles == address(0) || p.compliance == address(0) || p.feeRecipient == address(0)
        ) {
            revert LendingMarket__InvalidParams();
        }
        if (
            p.lltvBps > p.liqLtvBps || p.liqLtvBps >= MAX_BPS || p.protocolFeeBps > MAX_BPS
                || p.liqIncentiveBps > MAX_BPS
        ) {
            revert LendingMarket__InvalidParams();
        }

        loanToken = IERC20(p.loanToken);
        collateralToken = IERC20(p.collateralToken);
        oracle = NavShareOracle(p.oracle);
        protocolRoles = ProtocolRoles(p.protocolRoles);
        compliance = IComplianceRegistry(p.compliance);

        lltvBps = p.lltvBps;
        liqLtvBps = p.liqLtvBps;
        liqIncentiveBps = p.liqIncentiveBps;
        protocolFeeBps = p.protocolFeeBps;
        supplyCap = p.supplyCap;
        borrowCap = p.borrowCap;
        feeRecipient = p.feeRecipient;
        baseRatePerSecondWad = p.baseRatePerSecondWad;
        slopePerSecondWad = p.slopePerSecondWad;

        lastAccrued = uint64(block.timestamp);
    }

    // --- Modifiers ---
    modifier onlyProtocolRole(bytes32 role) {
        if (!protocolRoles.hasRole(role, msg.sender)) revert LendingMarket__Unauthorized(msg.sender, role);
        _;
    }

    modifier onlyBondReserve() {
        if (msg.sender != bondReserve) revert LendingMarket__NotBondReserve(msg.sender);
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert LendingMarket__Paused();
        _;
    }

    // --- Government bonds ---

    /// @notice Names the book of the bonds. Only OWNER_ROLE, and only while the old one
    ///         holds nothing. Zero removes it.
    /// @param newReserve The BondReserve of this market, or zero
    function setBondReserve(address newReserve) external onlyProtocolRole(OWNER_ROLE) {
        _accrue();
        if (bondAssets != 0) revert LendingMarket__BondsOpen(bondAssets);
        bondReserve = newReserve;
        emit BondReserveSet(newReserve);
    }

    /// @notice Sends free USDC out to buy bonds. Only the BondReserve, which checks how
    ///         much must stay. Blocked by the Sentinel's pause.
    /// @param assets USDC to send
    /// @param to The custodian that buys the bonds
    function releaseForBonds(uint256 assets, address to) external onlyBondReserve nonReentrant whenNotPaused {
        if (assets > cash()) revert LendingMarket__InsufficientLiquidity();
        bondAssets += assets;
        emit BondsFunded(to, assets);
        loanToken.safeTransfer(to, assets);
    }

    /// @notice Takes back the USDC of a bond matured or sold. Only the BondReserve, which
    ///         has accrued first. What exceeds the recorded value is income of the
    ///         lenders, what falls short is their loss. Open also while paused.
    /// @dev The money is taken from the caller and from nobody else: whoever governance
    ///      names as reserve, it can never reach the USDC that lenders approved here.
    /// @param proceeds USDC returned, approved to this market by the BondReserve
    /// @param bookValue Recorded value of the bond, now closed
    function settleBonds(uint256 proceeds, uint256 bookValue) external onlyBondReserve nonReentrant {
        bondAssets -= bookValue;
        totalSupplyAssets = totalSupplyAssets + proceeds - bookValue;
        uint256 feeShares = proceeds > bookValue ? _mintFee(proceeds - bookValue) : 0;
        emit BondsReturned(proceeds, bookValue, feeShares);
        if (proceeds != 0) loanToken.safeTransferFrom(msg.sender, address(this), proceeds);
    }

    /// @notice USDC in the market that nobody has borrowed and that is not in bonds: what
    ///         withdrawals and new loans are paid from.
    /// @return USDC (6 decimals)
    function cash() public view returns (uint256) {
        uint256 out = totalBorrowAssets + bondAssets;
        return totalSupplyAssets > out ? totalSupplyAssets - out : 0;
    }

    /// @dev Books the change in value of the bonds since the last accrual.
    function _syncBonds() internal {
        address reserve = bondReserve;
        if (reserve == address(0)) return;
        uint256 old = bondAssets;
        uint256 current = IBondReserve(reserve).value();
        if (current == old) return;
        bondAssets = current;
        totalSupplyAssets = totalSupplyAssets + current - old;
        uint256 feeShares = current > old ? _mintFee(current - old) : 0;
        emit BondsRevalued(old, current, feeShares);
    }

    /// @dev Takes the protocol's share of `income`, already in the supply book, as new
    ///      supply shares of the fee recipient. The same rate on loans and on bonds; a
    ///      loss gives nothing back. Rounded down, in favour of the lenders.
    function _mintFee(uint256 income) internal returns (uint256 feeShares) {
        uint256 feeAssets = Math.mulDiv(income, protocolFeeBps, MAX_BPS);
        if (feeAssets == 0) return 0;
        feeShares = Math.mulDiv(
            feeAssets, totalSupplyShares + VIRTUAL_SHARES, (totalSupplyAssets - feeAssets) + VIRTUAL_ASSETS
        );
        supplyShares[feeRecipient] += feeShares;
        totalSupplyShares += feeShares;
    }

    // --- Emergency (Sentinel) ---

    /// @notice Pause risk-increasing actions (supply, borrow, collateral deposit).
    ///         Exits (withdraw, repay, withdrawCollateral) and liquidation stay open.
    function pause() external onlyProtocolRole(SENTINEL_ROLE) {
        paused = true;
        emit Paused(msg.sender);
    }

    /// @notice Sentinel lifts the circuit breaker set by pause().
    function unpause() external onlyProtocolRole(SENTINEL_ROLE) {
        paused = false;
        emit Unpaused(msg.sender);
    }

    // --- Parameter governance (risk-direction gate) ---

    /// @dev Risk-DECREASING changes are immediate (Underwriting Curator);
    ///      risk-INCREASING changes require OWNER_ROLE (the timelock in production).
    function _authorizeParamChange(bool riskIncreasing) internal view {
        bytes32 role = riskIncreasing ? OWNER_ROLE : UNDERWRITING_CURATOR_ROLE;
        if (!protocolRoles.hasRole(role, msg.sender)) revert LendingMarket__Unauthorized(msg.sender, role);
    }

    /// @dev A cap is "looser" when it permits more (0 = unlimited = loosest).
    function _capLoosened(uint256 newCap, uint256 oldCap) internal pure returns (bool) {
        if (newCap == oldCap) return false;
        if (newCap == 0) return true; // unlimited
        if (oldCap == 0) return false; // was unlimited, now bounded -> tighter
        return newCap > oldCap;
    }

    /// @notice Update collateral-risk parameters. Loosening (higher LLTV / liq LTV /
    ///         incentive) is governance-gated; tightening is curator-immediate.
    function setRiskParams(uint256 newLltvBps, uint256 newLiqLtvBps, uint256 newLiqIncentiveBps) external {
        if (newLltvBps > newLiqLtvBps || newLiqLtvBps >= MAX_BPS || newLiqIncentiveBps > MAX_BPS) {
            revert LendingMarket__InvalidParams();
        }
        bool riskIncreasing = newLltvBps > lltvBps || newLiqLtvBps > liqLtvBps || newLiqIncentiveBps > liqIncentiveBps;
        _authorizeParamChange(riskIncreasing);
        lltvBps = newLltvBps;
        liqLtvBps = newLiqLtvBps;
        liqIncentiveBps = newLiqIncentiveBps;
        emit RiskParamsUpdated(newLltvBps, newLiqLtvBps, newLiqIncentiveBps);
    }

    /// @notice Update supply/borrow caps. Raising a cap (looser) is governance-gated;
    ///         lowering (tighter) is curator-immediate.
    function setCaps(uint256 newSupplyCap, uint256 newBorrowCap) external {
        bool riskIncreasing = _capLoosened(newSupplyCap, supplyCap) || _capLoosened(newBorrowCap, borrowCap);
        _authorizeParamChange(riskIncreasing);
        supplyCap = newSupplyCap;
        borrowCap = newBorrowCap;
        emit CapsUpdated(newSupplyCap, newBorrowCap);
    }

    /// @notice Update the protocol fee on interest. Raising it is governance-gated;
    ///         lowering it is curator-immediate. Pending interest is settled first.
    function setProtocolFee(uint256 newProtocolFeeBps) external {
        if (newProtocolFeeBps > MAX_BPS) revert LendingMarket__InvalidParams();
        _authorizeParamChange(newProtocolFeeBps > protocolFeeBps);
        _accrue();
        protocolFeeBps = newProtocolFeeBps;
        emit ProtocolFeeUpdated(newProtocolFeeBps);
    }

    // --- Interest accrual (utilization-based linear IRM, simple interest per settle) ---
    function _accrue() internal {
        _syncBonds();
        uint256 elapsed = block.timestamp - lastAccrued;
        if (elapsed == 0) return;

        uint256 borrowed = totalBorrowAssets;
        if (borrowed != 0 && totalSupplyAssets != 0) {
            uint256 util = Math.mulDiv(borrowed, WAD, totalSupplyAssets);
            uint256 ratePerSec = baseRatePerSecondWad + Math.mulDiv(slopePerSecondWad, util, WAD);
            uint256 interest = Math.mulDiv(borrowed, ratePerSec * elapsed, WAD);
            if (interest != 0) {
                totalBorrowAssets = borrowed + interest;
                totalSupplyAssets += interest;

                emit AccrueInterest(interest, _mintFee(interest));
            }
        }
        lastAccrued = uint64(block.timestamp);
    }

    // --- Lender side ---

    /// @notice Supply USDC liquidity and receive supply shares. Lender must be a
    ///         compliant (whitelisted, non-blocked, KYC-valid) institutional LP.
    function supply(uint256 assets) external nonReentrant whenNotPaused returns (uint256 shares) {
        if (assets == 0) revert LendingMarket__ZeroAmount();
        if (!compliance.canReceive(msg.sender)) revert LendingMarket__NotWhitelisted(msg.sender);
        _accrue();
        if (supplyCap != 0 && totalSupplyAssets + assets > supplyCap) {
            revert LendingMarket__SupplyCapExceeded(supplyCap);
        }
        shares = Math.mulDiv(assets, totalSupplyShares + VIRTUAL_SHARES, totalSupplyAssets + VIRTUAL_ASSETS);
        totalSupplyAssets += assets;
        totalSupplyShares += shares;
        supplyShares[msg.sender] += shares;

        loanToken.safeTransferFrom(msg.sender, address(this), assets);
        emit Supply(msg.sender, assets, shares);
    }

    /// @notice Withdraw `assets` USDC of supplied liquidity to `to`. Shares burned
    ///         are rounded up (favoring the protocol / remaining lenders).
    /// @dev The proceeds go to the caller or to a screened address, never to one that was
    ///      not screened or that the Sentinel blocked (same rule as the vault exits, N-03).
    ///      A blocked lender can still withdraw to itself.
    function withdraw(uint256 assets, address to) external nonReentrant returns (uint256 shares) {
        if (assets == 0) revert LendingMarket__ZeroAmount();
        if (to == address(0)) revert LendingMarket__InvalidParams();
        if (to != msg.sender) compliance.requireCanReceive(to);
        _accrue();
        shares = Math.mulDiv(
            assets, totalSupplyShares + VIRTUAL_SHARES, totalSupplyAssets + VIRTUAL_ASSETS, Math.Rounding.Ceil
        );
        if (shares > supplyShares[msg.sender]) revert LendingMarket__InsufficientShares();
        if (assets > cash()) revert LendingMarket__InsufficientLiquidity();

        supplyShares[msg.sender] -= shares;
        totalSupplyShares -= shares;
        totalSupplyAssets -= assets;

        loanToken.safeTransfer(to, assets);
        emit Withdraw(msg.sender, to, assets, shares);
    }

    // --- Collateral side ---

    /// @notice Post nbUSDC as collateral. The market must be an `approvedVenue` in
    ///         the ComplianceRegistry, otherwise the vault transfer hook reverts.
    function depositCollateral(uint256 shares) external nonReentrant whenNotPaused {
        if (shares == 0) revert LendingMarket__ZeroAmount();
        if (!compliance.canReceive(msg.sender)) revert LendingMarket__NotWhitelisted(msg.sender);
        collateralOf[msg.sender] += shares;
        totalCollateral += shares;
        collateralToken.safeTransferFrom(msg.sender, address(this), shares);
        emit CollateralDeposited(msg.sender, shares);
    }

    /// @notice Withdraw posted collateral to `to`. The vault transfer hook enforces
    ///         that `to` is a compliant receiver. Borrow-health checks are added in
    ///         the borrow slice (no debt can exist yet).
    function withdrawCollateral(uint256 shares, address to) external nonReentrant {
        if (shares == 0) revert LendingMarket__ZeroAmount();
        if (to == address(0)) revert LendingMarket__InvalidParams();
        if (shares > collateralOf[msg.sender]) revert LendingMarket__InsufficientCollateral();
        _accrue();
        collateralOf[msg.sender] -= shares;
        totalCollateral -= shares;
        // Removing collateral must leave the position within the borrow LTV.
        if (!_isHealthy(msg.sender, lltvBps)) revert LendingMarket__HealthFactorTooLow();
        collateralToken.safeTransfer(to, shares);
        emit CollateralWithdrawn(msg.sender, to, shares);
    }

    // --- Borrow side ---

    /// @notice Borrow USDC against posted nbUSDC collateral. Borrower must be a
    ///         compliant LP; the position must stay within `lltvBps`. Reverts if
    ///         the NAV feed is stale/paused (collateral cannot be valued safely).
    /// @dev The USDC goes to the borrower or to a screened address (N-03).
    function borrow(uint256 assets, address to) external nonReentrant whenNotPaused returns (uint256 shares) {
        if (assets == 0) revert LendingMarket__ZeroAmount();
        if (to == address(0)) revert LendingMarket__InvalidParams();
        if (!compliance.canReceive(msg.sender)) revert LendingMarket__NotWhitelisted(msg.sender);
        if (to != msg.sender) compliance.requireCanReceive(to);
        _accrue();

        shares = Math.mulDiv(
            assets, totalBorrowShares + VIRTUAL_SHARES, totalBorrowAssets + VIRTUAL_ASSETS, Math.Rounding.Ceil
        );
        borrowShares[msg.sender] += shares;
        totalBorrowShares += shares;
        totalBorrowAssets += assets;

        if (borrowCap != 0 && totalBorrowAssets > borrowCap) revert LendingMarket__BorrowCapExceeded(borrowCap);
        if (totalBorrowAssets + bondAssets > totalSupplyAssets) revert LendingMarket__InsufficientLiquidity();
        if (!_isHealthy(msg.sender, lltvBps)) revert LendingMarket__HealthFactorTooLow();

        loanToken.safeTransfer(to, assets);
        emit Borrow(msg.sender, to, assets, shares);
    }

    /// @notice Repay outstanding USDC debt for the caller. Pass `type(uint256).max`
    ///         to repay in full. No compliance gate (exiting debt is always allowed).
    function repay(uint256 assets) external nonReentrant returns (uint256 shares) {
        if (assets == 0) revert LendingMarket__ZeroAmount();
        _accrue();
        uint256 debt = _borrowAssets(msg.sender);
        if (debt == 0) revert LendingMarket__NoDebt();

        uint256 pay;
        if (assets >= debt) {
            shares = borrowShares[msg.sender];
            pay = debt;
        } else {
            shares = Math.mulDiv(assets, totalBorrowShares + VIRTUAL_SHARES, totalBorrowAssets + VIRTUAL_ASSETS);
            pay = assets;
        }
        borrowShares[msg.sender] -= shares;
        totalBorrowShares -= shares;
        totalBorrowAssets -= pay;

        loanToken.safeTransferFrom(msg.sender, address(this), pay);
        emit Repay(msg.sender, pay, shares);
    }

    /// @notice Liquidate an unhealthy position: repay USDC debt and seize nbUSDC
    ///         collateral at a `liqIncentiveBps` discount. The liquidator must be a
    ///         compliant receiver of restricted shares. If collateral is exhausted
    ///         while debt remains, the residual is socialized to suppliers.
    function liquidate(address borrower, uint256 repayAssets)
        external
        nonReentrant
        returns (uint256 repaid, uint256 seized)
    {
        if (repayAssets == 0) revert LendingMarket__ZeroAmount();
        if (!compliance.canReceive(msg.sender)) revert LendingMarket__NotWhitelisted(msg.sender);
        _accrue();
        if (_isHealthy(borrower, liqLtvBps)) revert LendingMarket__PositionHealthy();

        uint256 debt = _borrowAssets(borrower);
        repaid = repayAssets > debt ? debt : repayAssets;

        uint256 collShares = collateralOf[borrower];
        uint256 collValue = oracle.priceCollateralUSDC(collShares);

        uint256 seizeValue = Math.mulDiv(repaid, MAX_BPS + liqIncentiveBps, MAX_BPS);
        if (collValue == 0) {
            // The collateral prices to zero, so there is nothing to buy and no
            // ratio to seize by. Take it all and let the bad-debt branch below
            // write the loss down to suppliers.
            //
            // Without this branch `mulDiv` panics on the zero denominator and the
            // position becomes permanently unliquidatable: the market knows the
            // loan is bad (_isHealthy returns false because maxDebt is zero) but
            // can never act on it, so the defaulted loan keeps counting as a
            // lender asset and whoever withdraws first is paid out of what is
            // left. Reachable at NAV zero, and earlier by rounding whenever
            // collShares * nav < totalSupply.
            seized = collShares;
            repaid = 0;
        } else {
            seized = Math.mulDiv(collShares, seizeValue, collValue);
            if (seized > collShares) {
                // Collateral fully consumed: seize all and recompute the repayable amount.
                seized = collShares;
                uint256 backed = Math.mulDiv(collValue, MAX_BPS, MAX_BPS + liqIncentiveBps);
                repaid = backed > debt ? debt : backed;
            }
        }

        uint256 repaidShares = repaid == debt
            ? borrowShares[borrower]
            : Math.mulDiv(repaid, totalBorrowShares + VIRTUAL_SHARES, totalBorrowAssets + VIRTUAL_ASSETS);

        borrowShares[borrower] -= repaidShares;
        totalBorrowShares -= repaidShares;
        totalBorrowAssets -= repaid;
        collateralOf[borrower] -= seized;
        totalCollateral -= seized;

        // Bad debt: collateral gone but debt remains -> socialize the loss to suppliers.
        uint256 residualShares = borrowShares[borrower];
        if (collateralOf[borrower] == 0 && residualShares != 0) {
            uint256 badDebt = _borrowAssets(borrower);
            borrowShares[borrower] = 0;
            totalBorrowShares -= residualShares;
            totalBorrowAssets -= badDebt;
            totalSupplyAssets = totalSupplyAssets > badDebt ? totalSupplyAssets - badDebt : 0;
            emit BadDebtRealized(borrower, badDebt);
        }

        loanToken.safeTransferFrom(msg.sender, address(this), repaid);
        collateralToken.safeTransfer(msg.sender, seized);
        emit Liquidate(msg.sender, borrower, repaid, seized);
    }

    /// @notice Settle accrued interest. Permissionless (keeper-friendly).
    function accrue() external {
        _accrue();
    }

    // --- Views ---

    /// @notice Current USDC debt of `borrower` (rounded up).
    function borrowAssetsOf(address borrower) external view returns (uint256) {
        return _borrowAssets(borrower);
    }

    /// @notice True if `borrower` is within the borrow LTV (or has no debt).
    function isHealthy(address borrower) external view returns (bool) {
        return _isHealthy(borrower, lltvBps);
    }

    // --- Internal accounting ---

    function _borrowAssets(address borrower) internal view returns (uint256) {
        uint256 s = borrowShares[borrower];
        if (s == 0) return 0;
        return
            Math.mulDiv(s, totalBorrowAssets + VIRTUAL_ASSETS, totalBorrowShares + VIRTUAL_SHARES, Math.Rounding.Ceil);
    }

    /// @dev `ltvBps` is `lltvBps` for borrow/withdraw safety and `liqLtvBps` for
    ///      liquidation eligibility. Reads the guarded NAV oracle (reverts if stale).
    function _isHealthy(address borrower, uint256 ltvBps) internal view returns (bool) {
        uint256 debt = _borrowAssets(borrower);
        if (debt == 0) return true;
        uint256 maxDebt = Math.mulDiv(oracle.priceCollateralUSDC(collateralOf[borrower]), ltvBps, MAX_BPS);
        return debt <= maxDebt;
    }
}

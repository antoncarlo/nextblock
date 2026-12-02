// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice What the pool asks the ledger of who held a vault's shares, and when.
interface IPoolLedger {
    /// @notice The part of `amount` that is `holder`'s when it is divided among who
    ///         held the shares of `vault` between `from` and `to`, by shares and time.
    function shareOf(address vault, address holder, uint256 from, uint256 to, uint256 amount)
        external
        view
        returns (uint256);
}

/// @notice What the pool asks a vault's compliance registry before it pays.
interface IPoolCompliance {
    /// @notice True when the Sentinel has blocked `user`.
    function isBlocked(address user) external view returns (bool);
    /// @notice True when `venue` holds shares for others.
    function approvedVenue(address venue) external view returns (bool);
}

/// @notice What the pool asks a vault.
interface IPoolVault {
    /// @notice The compliance registry the vault is gated by.
    function complianceRegistry() external view returns (IPoolCompliance);
}

/// @title PastPremiumPool
/// @author Anton Carlo Santoro
/// @notice Holds the part of a premium that pays for days of cover already gone,
///         and pays it to who held the vault's shares on those days.
///
///         A premium belongs to whoever carried the risk on the days it pays
///         for. When a cedant pays late, the days already covered were carried
///         by the investors who held shares then, whether or not they still do.
///         That part never enters the vault: it is set aside here, and each of
///         those investors is paid its part in USDC, straight to its address.
///
/// @dev Only the PremiumDistributor sets money aside. Each amount is recorded
///      with the vault, the portfolio and the interval of cover it pays for.
///      What an address is owed is read from the ShareTimeLedger, which answers
///      the same for a past interval whenever it is asked: so a payment can be
///      started at any time, by anyone, and always goes to the address owed.
///
///      - An address is paid once for each amount set aside.
///      - Every part is rounded down: together they never exceed the amount.
///        The rounding left over stays here.
///      - An address the Sentinel has blocked is not paid; its part waits.
///      - A venue (a queue, a lending market) holds shares for others and is
///        never paid.
///      - The contract has no owner, no role and no parameter, and no way to
///        take out what was set aside other than paying who is owed.
contract PastPremiumPool is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // --- Constants ---
    /// @notice The most addresses paid in one call.
    uint256 public constant MAX_BATCH = 100;

    // --- Immutables ---
    /// @notice Settlement asset.
    IERC20 public immutable usdc;
    /// @notice The ledger of who held each vault's shares, and when.
    IPoolLedger public immutable ledger;
    /// @notice The only address that sets money aside: the PremiumDistributor.
    address public immutable distributor;

    // --- Types ---
    /// @dev An amount set aside for who held the shares of `vault` from `from` to `to`.
    struct SetAside {
        address vault;
        uint48 from;
        uint48 to;
        uint256 portfolioId;
        uint256 amount;
        uint256 paid;
    }

    // --- State ---
    SetAside[] private _setAsides;
    /// @notice id => holder => true once that holder has been paid its part.
    mapping(uint256 => mapping(address => bool)) public paidTo;
    /// @notice Everything ever set aside.
    uint256 public totalSetAside;
    /// @notice Everything ever paid out.
    uint256 public totalPaid;

    // --- Events ---
    /// @notice Emitted when part of a premium is set aside for the days `from` to `to`.
    event PremiumSetAside(
        uint256 indexed id, address indexed vault, uint256 indexed portfolioId, uint256 from, uint256 to, uint256 amount
    );
    /// @notice Emitted when a holder is paid its part of an amount set aside.
    event PastPremiumPaid(uint256 indexed id, address indexed holder, uint256 amount);

    // --- Errors ---
    /// @notice Zero address/value or otherwise malformed parameters.
    error PastPremiumPool__InvalidParams();
    /// @notice Only the PremiumDistributor sets money aside.
    error PastPremiumPool__NotDistributor(address caller);
    /// @notice No amount was set aside under this id.
    error PastPremiumPool__UnknownId(uint256 id);
    /// @notice The holder has already been paid its part.
    error PastPremiumPool__AlreadyPaid(uint256 id, address holder);
    /// @notice The Sentinel has blocked this holder: its part waits here.
    error PastPremiumPool__Blocked(address holder);
    /// @notice A venue holds shares for others and is not paid.
    error PastPremiumPool__Venue(address holder);
    /// @notice The holder held no counted share in those days.
    error PastPremiumPool__NothingOwed(uint256 id, address holder);
    /// @notice More addresses than one call pays.
    error PastPremiumPool__BatchTooLong(uint256 length, uint256 max);

    /// @notice Wires the settlement asset, the ledger and the distributor.
    /// @param usdc_ Settlement asset
    /// @param ledger_ The ShareTimeLedger of this deployment
    /// @param distributor_ The PremiumDistributor of this deployment
    constructor(address usdc_, address ledger_, address distributor_) {
        if (usdc_ == address(0) || ledger_ == address(0) || distributor_ == address(0)) {
            revert PastPremiumPool__InvalidParams();
        }
        usdc = IERC20(usdc_);
        ledger = IPoolLedger(ledger_);
        distributor = distributor_;
    }

    // --- Setting aside ---

    /// @notice Set `amount` aside for who held the shares of `vault` from `from` to
    ///         `to`. Only the PremiumDistributor, which must have approved `amount`.
    /// @param vault The vault that carried the risk
    /// @param portfolioId The portfolio the premium was paid for
    /// @param from Start of the days paid for
    /// @param to End of the days paid for, not later than now
    /// @param amount USDC set aside (6 decimals)
    /// @return id The id of the amount set aside
    function setAside(address vault, uint256 portfolioId, uint256 from, uint256 to, uint256 amount)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (msg.sender != distributor) revert PastPremiumPool__NotDistributor(msg.sender);
        if (vault == address(0) || amount == 0 || from >= to || to > block.timestamp) {
            revert PastPremiumPool__InvalidParams();
        }
        id = _setAsides.length;
        _setAsides.push(
            SetAside({
                vault: vault, from: uint48(from), to: uint48(to), portfolioId: portfolioId, amount: amount, paid: 0
            })
        );
        totalSetAside += amount;
        emit PremiumSetAside(id, vault, portfolioId, from, to, amount);
        usdc.safeTransferFrom(msg.sender, address(this), amount);
    }

    // --- Paying ---

    /// @notice Pay `holder` its part of the amount set aside under `id`. Anyone may
    ///         call it; the USDC goes to `holder`, never to the caller.
    /// @param id The id of the amount set aside
    /// @param holder The address to pay
    /// @return amount USDC paid
    function pay(uint256 id, address holder) external nonReentrant returns (uint256 amount) {
        if (id >= _setAsides.length) revert PastPremiumPool__UnknownId(id);
        if (paidTo[id][holder]) revert PastPremiumPool__AlreadyPaid(id, holder);
        IPoolCompliance compliance = IPoolVault(_setAsides[id].vault).complianceRegistry();
        if (compliance.isBlocked(holder)) revert PastPremiumPool__Blocked(holder);
        if (compliance.approvedVenue(holder)) revert PastPremiumPool__Venue(holder);
        amount = _pay(id, holder);
        if (amount == 0) revert PastPremiumPool__NothingOwed(id, holder);
    }

    /// @notice Pay each of `holders` its part of the amount set aside under `id`.
    ///         An address already paid, blocked, a venue, or owed nothing is
    ///         passed over. Anyone may call it.
    /// @param id The id of the amount set aside
    /// @param holders The addresses to pay, at most MAX_BATCH
    /// @return total USDC paid in this call
    function payMany(uint256 id, address[] calldata holders) external nonReentrant returns (uint256 total) {
        if (id >= _setAsides.length) revert PastPremiumPool__UnknownId(id);
        if (holders.length > MAX_BATCH) revert PastPremiumPool__BatchTooLong(holders.length, MAX_BATCH);
        IPoolCompliance compliance = IPoolVault(_setAsides[id].vault).complianceRegistry();
        for (uint256 i = 0; i < holders.length; i++) {
            address holder = holders[i];
            if (paidTo[id][holder] || compliance.isBlocked(holder) || compliance.approvedVenue(holder)) continue;
            total += _pay(id, holder);
        }
    }

    // --- Views ---

    /// @notice How many amounts have been set aside.
    function setAsideCount() external view returns (uint256) {
        return _setAsides.length;
    }

    /// @notice An amount set aside: for which vault, portfolio and days, and how
    ///         much of it has been paid.
    /// @param id The id of the amount set aside
    function getSetAside(uint256 id) external view returns (SetAside memory) {
        if (id >= _setAsides.length) revert PastPremiumPool__UnknownId(id);
        return _setAsides[id];
    }

    /// @notice What `holder` would be paid now of the amount set aside under `id`:
    ///         zero once paid, and for a blocked address or a venue.
    /// @param id The id of the amount set aside
    /// @param holder The address asked about
    function owedTo(uint256 id, address holder) external view returns (uint256) {
        if (id >= _setAsides.length) revert PastPremiumPool__UnknownId(id);
        if (paidTo[id][holder]) return 0;
        SetAside memory s = _setAsides[id];
        IPoolCompliance compliance = IPoolVault(s.vault).complianceRegistry();
        if (compliance.isBlocked(holder) || compliance.approvedVenue(holder)) return 0;
        return ledger.shareOf(s.vault, holder, s.from, s.to, s.amount);
    }

    // --- Internal ---

    /// @dev Pays a holder that has not been paid. Marks it paid only when
    ///      something is owed, so that the mark always means money was sent.
    function _pay(uint256 id, address holder) internal returns (uint256 amount) {
        SetAside storage s = _setAsides[id];
        amount = ledger.shareOf(s.vault, holder, s.from, s.to, s.amount);
        if (amount == 0) return 0;
        // The parts are rounded down and cannot exceed the whole. Were the ledger
        // ever to answer otherwise, the last to ask is paid what is left.
        uint256 left = s.amount - s.paid;
        if (amount > left) amount = left;
        if (amount == 0) return 0;

        paidTo[id][holder] = true;
        s.paid += amount;
        totalPaid += amount;
        emit PastPremiumPaid(id, holder, amount);
        usdc.safeTransfer(holder, amount);
    }
}

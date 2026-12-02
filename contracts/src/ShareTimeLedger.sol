// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

/// @notice What the ledger asks a vault's compliance registry when a holder is synced.
interface ILedgerCompliance {
    /// @notice True when `venue` holds shares for others (a queue, a lending market).
    function approvedVenue(address venue) external view returns (bool);
    /// @notice The redemption queue `vault` serves before any other exit, or zero.
    function exitQueue(address vault) external view returns (address);
}

/// @notice What the ledger asks a vault when a holder is synced.
interface ILedgerVault {
    /// @notice The compliance registry the vault is gated by.
    function complianceRegistry() external view returns (ILedgerCompliance);
}

/// @title ShareTimeLedger
/// @author Anton Carlo Santoro
/// @notice Remembers, for every vault, who held its shares and for how long.
///
///         A premium belongs to whoever carried the risk on the days it pays
///         for, not to whoever happens to hold shares on the day it arrives.
///         To give it to them the protocol has to be able to answer, for any
///         interval in the past: what part of that time was each address's,
///         weighted by the shares it held out of the shares that counted. This
///         contract keeps what is needed to answer that, and nothing else. It
///         holds no funds and decides nothing.
///
/// @dev A vault calls `onShareUpdate` from its `_update` hook on every mint, burn and
///      transfer. The ledger is therefore on the path of every deposit and every
///      exit, and is built so that it cannot stand in their way:
///
///      - the hook makes no external call and reads nothing but its own storage;
///      - records are kept per caller. A contract that is not a vault can write
///        only into its own records, which nobody reads, so the hook needs no
///        list of vaults and has no caller to refuse;
///      - it has no owner, no role and no parameter.
///
///      THE ARITHMETIC. For each vault, `rate` grows by `dt * SCALE / counted` while
///      shares are counted, and `live` grows by `dt` over the same time. A holder's
///      `credit` grows by `shares * (rate now - rate at its last update) / CREDIT_UNIT`.
///      Over any interval, the part of the time that is a holder's is
///      `credit gained / (FRACTION_UNIT * live gained)`. Every division rounds
///      down, so the parts of all holders together never exceed the whole.
///
///      THE HISTORY. Each change appends a point `(time, value)`; two changes in
///      the same second overwrite the last point. Points are only ever added at
///      the end, and a value at a past instant is found by binary search and a
///      straight line from the point before it.
///
///      WHICH SHARES COUNT. Shares held by an approved venue (a redemption queue,
///      a lending market) are held for somebody else and are not counted as the
///      venue's own. The hook does not ask the compliance registry, so a venue is
///      marked here by `syncHolder`, which anyone may call and which only ever
///      copies what the registry says.
///
///      SHARES IN THE REDEMPTION QUEUE. An investor who has given notice still
///      carries the risk until its shares are burned, so they keep counting for
///      it. The queue a vault is bound to tells the ledger three facts, each at a
///      fixed cost: an investor lodged shares in an epoch; the epoch was settled
///      and so many of its shares were burned; an investor claimed. Between the
///      settlement and its claim an investor counts for the part of its shares
///      that was not burned, rounded down. Only the bound queue can lodge; the
///      two later facts are taken from whichever queue lodged, and can only
///      lower what is counted, so a queue that is no longer bound can still let
///      its investors out. An investor has one open position at a time.
///      Shares pledged in a lending market are not counted for anybody.
contract ShareTimeLedger {
    using SafeCast for uint256;

    // --- Constants ---
    /// @notice Scale of the per-share rate. With 10^30 share units counted, one
    ///         second still moves the rate by 10^18: nothing measurable is lost.
    uint256 public constant SCALE = 1e48;
    /// @notice A holder's credit is kept in units of this many rate-units, so a
    ///         point of its history fits one storage slot.
    uint256 public constant CREDIT_UNIT = 1e30;
    /// @notice Credit that amounts to one whole second of a vault's time.
    uint256 public constant FRACTION_UNIT = SCALE / CREDIT_UNIT;

    // --- Types ---
    /// @dev A point of a vault's history. `supply` is what was counted from
    ///      this instant on, which is what the straight line to the next point needs.
    struct VaultPoint {
        uint48 time;
        uint48 live;
        uint128 supply;
        uint256 rate;
    }

    /// @dev A point of a holder's history: one slot. `shares` is what was
    ///      counted for it from this instant on (zero while it is a venue).
    struct HolderPoint {
        uint48 time;
        uint104 shares;
        uint104 credit;
    }

    /// @dev A point of what a holder has in a redemption queue: two slots.
    ///      `units` is what it lodged in `epochId` of `queue`, zero once claimed;
    ///      `credit` is what its queued shares had gathered up to this instant.
    struct QueuedPoint {
        uint48 time;
        uint104 units;
        uint104 credit;
        address queue;
        uint64 epochId;
    }

    /// @dev An epoch of a queue. `settledAt` is zero while it takes requests;
    ///      `rateAtSettle` is the vault's rate at that instant.
    struct QueueEpoch {
        uint48 settledAt;
        uint104 requested;
        uint104 burned;
        uint256 rateAtSettle;
    }

    /// @dev `rateLast` is the vault's rate when the holder was last updated.
    struct HolderState {
        uint248 rateLast;
        bool uncounted;
    }

    // --- State ---
    mapping(address vault => VaultPoint[]) private _vaultPoints;
    mapping(address vault => mapping(address holder => HolderPoint[])) private _holderPoints;
    mapping(address vault => mapping(address holder => HolderState)) private _holders;
    mapping(address vault => mapping(address holder => QueuedPoint[])) private _queuedPoints;
    mapping(address vault => mapping(address holder => uint256)) private _queuedRateLast;
    mapping(address vault => mapping(address queue => mapping(uint256 epochId => QueueEpoch))) private _queueEpochs;
    mapping(address vault => mapping(address queue => uint256)) private _queuedSupply;

    // --- Events ---
    /// @notice Emitted when a holder starts or stops being counted for a vault.
    /// @dev Share movements emit nothing here: the vault's own Transfer event
    ///      already says everything this contract records about them.
    event HolderCountingSet(address indexed vault, address indexed holder, bool counted);

    /// @notice Emitted when the shares an investor has in a queue start, or change, counting for it.
    event QueuedSharesSet(address indexed vault, address indexed holder, uint256 indexed epochId, uint256 units);
    /// @notice Emitted when an epoch of a queue is settled: `burned` of its shares stop counting.
    event QueueEpochSettled(address indexed vault, address indexed queue, uint256 indexed epochId, uint256 burned);

    // --- Errors ---
    /// @notice The zero address holds no shares and cannot be synced.
    error ShareTimeLedger__InvalidHolder();
    /// @notice The instant asked about has not happened yet.
    error ShareTimeLedger__TimeInFuture(uint256 time, uint256 nowTime);
    /// @notice An interval ends before it starts.
    error ShareTimeLedger__InvalidInterval(uint256 from, uint256 to);

    /// @notice Only the queue a vault is bound to can lodge shares for an investor.
    error ShareTimeLedger__NotTheExitQueue(address vault, address caller);
    /// @notice The epoch has been settled and takes no more shares.
    error ShareTimeLedger__EpochSettled(uint256 epochId);
    /// @notice The investor has an open position in another epoch: it claims that one first.
    error ShareTimeLedger__ClaimFirst(address holder, uint256 epochId);

    // --- The hook ---

    /// @notice Record a movement of the caller's shares. The caller is the vault.
    /// @dev No external call, no caller check: the records written are the
    ///      caller's own. `from` is zero on a mint and `to` is zero on a burn.
    /// @param from The address the shares leave, or zero
    /// @param to The address the shares reach, or zero
    /// @param value The number of share units moved
    function onShareUpdate(address from, address to, uint256 value) external {
        (uint256 rate, uint256 live, uint256 supply) = _advance(msg.sender);
        uint256 counted = supply;
        if (from != address(0) && _move(msg.sender, from, rate, value, false)) counted -= value;
        if (to != address(0) && _move(msg.sender, to, rate, value, true)) counted += value;
        // A movement that leaves the counted supply as it was needs no point: the
        // straight line from the last one already passes through this instant.
        if (counted != supply) _writeVaultPoint(msg.sender, rate, live, counted);
    }

    // --- The redemption queue ---

    /// @notice An investor lodged `shares` in `epochId` of the calling queue: they
    ///         keep counting for the investor. The caller is the queue `vault` is bound to.
    /// @dev The transfer to the queue has already taken them out of what is
    ///      counted (the queue is a venue); this puts them back, in the investor's name.
    /// @param vault The vault whose shares were lodged
    /// @param holder The investor
    /// @param epochId The epoch of the queue that took them
    /// @param shares The number of share units lodged
    function onRedemptionRequested(address vault, address holder, uint256 epochId, uint256 shares) external {
        if (ILedgerVault(vault).complianceRegistry().exitQueue(vault) != msg.sender) {
            revert ShareTimeLedger__NotTheExitQueue(vault, msg.sender);
        }
        // The bound queue is a venue by the registry's own rule. If nobody has
        // told the ledger yet, it learns it here: what the queue holds, these
        // shares included, is not its own.
        if (!_holders[vault][msg.sender].uncounted) _setCounting(vault, msg.sender, true);
        QueueEpoch storage epoch = _queueEpochs[vault][msg.sender][epochId];
        if (epoch.settledAt != 0) revert ShareTimeLedger__EpochSettled(epochId);

        (uint256 rate, uint256 live, uint256 supply) = _advance(vault);
        QueuedPoint[] storage points = _queuedPoints[vault][holder];
        uint256 units = 0;
        uint256 credit = 0;
        if (points.length != 0) {
            QueuedPoint memory last = points[points.length - 1];
            credit = last.credit;
            if (last.units != 0) {
                // One open position at a time: the same epoch of the same queue.
                if (last.queue != msg.sender || last.epochId != epochId) {
                    revert ShareTimeLedger__ClaimFirst(holder, last.epochId);
                }
                units = last.units;
                credit += units * (rate - _queuedRateLast[vault][holder]) / CREDIT_UNIT;
            }
        }
        units += shares;

        _queuedRateLast[vault][holder] = rate;
        epoch.requested = (uint256(epoch.requested) + shares).toUint104();
        _queuedSupply[vault][msg.sender] += shares;
        _writeQueuedPoint(vault, holder, units, credit, msg.sender, epochId);
        _writeVaultPoint(vault, rate, live, supply + shares);
        emit QueuedSharesSet(vault, holder, epochId, units);
    }

    /// @notice The calling queue settled `epochId`: `burned` of the shares lodged in it
    ///         were redeemed and stop counting, for everybody in the epoch alike.
    /// @dev Never reverts on a caller that lodged nothing: its records are empty
    ///      and nothing changes. Takes effect once per epoch.
    /// @param vault The vault
    /// @param epochId The epoch settled
    /// @param burned The share units of the epoch that were burned
    function onEpochSettled(address vault, uint256 epochId, uint256 burned) external {
        QueueEpoch storage epoch = _queueEpochs[vault][msg.sender][epochId];
        if (epoch.settledAt != 0) return;
        if (burned > epoch.requested) burned = epoch.requested;

        (uint256 rate, uint256 live, uint256 supply) = _advance(vault);
        epoch.settledAt = uint48(block.timestamp);
        epoch.burned = uint104(burned);
        epoch.rateAtSettle = rate;
        if (burned != 0) {
            _queuedSupply[vault][msg.sender] -= burned;
            _writeVaultPoint(vault, rate, live, supply > burned ? supply - burned : 0);
        }
        emit QueueEpochSettled(vault, msg.sender, epochId, burned);
    }

    /// @notice An investor claimed its settled `epochId` from the calling queue: its
    ///         position there is closed. Shares the queue gives back reach its
    ///         balance through the vault's hook and are counted from there.
    /// @dev Does nothing unless the investor's open position is in that epoch of
    ///      the caller, and the epoch is settled.
    /// @param vault The vault
    /// @param holder The investor
    /// @param epochId The epoch claimed
    function onRedemptionClaimed(address vault, address holder, uint256 epochId) external {
        QueuedPoint[] storage points = _queuedPoints[vault][holder];
        if (points.length == 0) return;
        QueuedPoint memory last = points[points.length - 1];
        if (last.units == 0 || last.queue != msg.sender || last.epochId != epochId) return;
        QueueEpoch memory epoch = _queueEpochs[vault][msg.sender][epochId];
        if (epoch.settledAt == 0) return;

        (uint256 rate, uint256 live, uint256 supply) = _advance(vault);
        uint256 left = _leftAfterSettlement(last.units, epoch);
        // Every unit until the settlement, then only what was left of them.
        uint256 credit = last.credit;
        credit += uint256(last.units) * (epoch.rateAtSettle - _queuedRateLast[vault][holder]) / CREDIT_UNIT;
        credit += left * (rate - epoch.rateAtSettle) / CREDIT_UNIT;

        _queuedRateLast[vault][holder] = rate;
        _writeQueuedPoint(vault, holder, 0, credit, address(0), 0);
        if (left != 0) {
            uint256 queued = _queuedSupply[vault][msg.sender];
            _queuedSupply[vault][msg.sender] = queued > left ? queued - left : 0;
            _writeVaultPoint(vault, rate, live, supply > left ? supply - left : 0);
        }
        emit QueuedSharesSet(vault, holder, epochId, 0);
    }

    // --- Venues ---

    /// @notice Make the ledger agree with the compliance registry of `vault` on
    ///         whether `holder` is a venue. Anyone may call it; it can only copy
    ///         what the registry says. Call it when a venue is approved or revoked.
    /// @dev A venue stops being counted from now on and keeps the credit it had;
    ///      an address that is no longer a venue is counted from now on, for the
    ///      shares the vault says it holds. Does nothing when already in step.
    /// @param vault The vault whose records are brought in step
    /// @param holder The address to check
    /// @return counted Whether the holder's shares are counted after the call
    function syncHolder(address vault, address holder) external returns (bool counted) {
        if (holder == address(0)) revert ShareTimeLedger__InvalidHolder();
        bool uncounted = ILedgerVault(vault).complianceRegistry().approvedVenue(holder);
        if (_holders[vault][holder].uncounted != uncounted) _setCounting(vault, holder, uncounted);
        return !uncounted;
    }

    /// @dev Stops or starts counting what `holder` has in its own balance.
    function _setCounting(address vault, address holder, bool uncounted) internal {
        HolderState storage state = _holders[vault][holder];
        // A queue that stops being a venue is counted for what it holds beyond
        // the shares already counted for the investors who lodged them.
        uint256 held = 0;
        if (!uncounted) {
            held = IERC20(vault).balanceOf(holder);
            uint256 queued = _queuedSupply[vault][holder];
            held = held > queued ? held - queued : 0;
        }

        (uint256 rate, uint256 live, uint256 supply) = _advance(vault);
        (uint256 shares, uint256 credit) = _settled(vault, holder, state, rate);
        // Either the shares it had stop counting, or the shares it holds start to.
        supply = supply - shares + held;

        state.uncounted = uncounted;
        state.rateLast = rate.toUint248();
        _writeHolderPoint(vault, holder, held, credit);
        _writeVaultPoint(vault, rate, live, supply);
        emit HolderCountingSet(vault, holder, !uncounted);
    }

    // --- Views: now ---

    /// @notice The share units of `vault` that are counted now.
    function countedSupply(address vault) external view returns (uint256) {
        VaultPoint[] storage points = _vaultPoints[vault];
        return points.length == 0 ? 0 : points[points.length - 1].supply;
    }

    /// @notice The share units counted now for `holder` in `vault` (zero for a venue).
    function countedSharesOf(address vault, address holder) external view returns (uint256) {
        HolderPoint[] storage points = _holderPoints[vault][holder];
        return points.length == 0 ? 0 : points[points.length - 1].shares;
    }

    /// @notice The share units counted now for `holder` in a redemption queue of
    ///         `vault`: what it lodged, or what is left of it once the epoch is settled.
    function queuedSharesOf(address vault, address holder) external view returns (uint256) {
        QueuedPoint[] storage points = _queuedPoints[vault][holder];
        if (points.length == 0) return 0;
        QueuedPoint memory last = points[points.length - 1];
        if (last.units == 0) return 0;
        QueueEpoch memory epoch = _queueEpochs[vault][last.queue][last.epochId];
        return epoch.settledAt == 0 ? last.units : _leftAfterSettlement(last.units, epoch);
    }

    /// @notice The share units `queue` holds that are counted for the investors who lodged them.
    function queuedSupply(address vault, address queue) external view returns (uint256) {
        return _queuedSupply[vault][queue];
    }

    /// @notice False when `holder` is marked as a venue of `vault` here.
    function isCounted(address vault, address holder) external view returns (bool) {
        return !_holders[vault][holder].uncounted;
    }

    /// @notice True when the ledger and the vault's compliance registry disagree
    ///         on whether `holder` is a venue, and `syncHolder` should be called.
    function needsSync(address vault, address holder) external view returns (bool) {
        return _holders[vault][holder].uncounted != ILedgerVault(vault).complianceRegistry().approvedVenue(holder);
    }

    /// @notice How many points the history of `vault` has.
    function vaultPointCount(address vault) external view returns (uint256) {
        return _vaultPoints[vault].length;
    }

    /// @notice How many points the history of `holder` in `vault` has.
    function holderPointCount(address vault, address holder) external view returns (uint256) {
        return _holderPoints[vault][holder].length;
    }

    // --- Views: the past ---

    /// @notice Seconds, up to `time`, during which `vault` had counted shares.
    /// @param vault The vault
    /// @param time An instant not later than now
    function liveTimeAt(address vault, uint256 time) public view returns (uint256 live) {
        (, live) = _vaultAt(vault, time);
    }

    /// @notice The credit `holder` had gathered in `vault` up to `time`.
    /// @dev `FRACTION_UNIT` of credit is one whole second of the vault's time.
    /// @param vault The vault
    /// @param holder The holder
    /// @param time An instant not later than now
    function creditAt(address vault, address holder, uint256 time) public view returns (uint256) {
        (uint256 rateThen,) = _vaultAt(vault, time);
        return _heldCreditAt(vault, holder, time, rateThen) + _queuedCreditAt(vault, holder, time, rateThen);
    }

    /// @notice Seconds between `from` and `to` during which `vault` had counted shares.
    function liveTimeBetween(address vault, uint256 from, uint256 to) public view returns (uint256) {
        if (from > to) revert ShareTimeLedger__InvalidInterval(from, to);
        return liveTimeAt(vault, to) - liveTimeAt(vault, from);
    }

    /// @notice The credit `holder` gathered in `vault` between `from` and `to`.
    function creditBetween(address vault, address holder, uint256 from, uint256 to) public view returns (uint256) {
        if (from > to) revert ShareTimeLedger__InvalidInterval(from, to);
        return creditAt(vault, holder, to) - creditAt(vault, holder, from);
    }

    /// @notice The part of `amount` that is `holder`'s when `amount` is divided among
    ///         who held the shares of `vault` between `from` and `to`, by shares and time.
    /// @dev Rounds down. The parts of all holders together never exceed `amount`.
    ///      Zero when no share was counted in the interval: it was nobody's.
    function shareOf(address vault, address holder, uint256 from, uint256 to, uint256 amount)
        external
        view
        returns (uint256)
    {
        uint256 live = liveTimeBetween(vault, from, to);
        if (live == 0) return 0;
        return Math.mulDiv(amount, creditBetween(vault, holder, from, to), FRACTION_UNIT * live);
    }

    // --- Internal ---

    /// @dev Credit gathered up to `time` by the shares the holder had in its own balance.
    function _heldCreditAt(address vault, address holder, uint256 time, uint256 rateThen)
        internal
        view
        returns (uint256)
    {
        HolderPoint[] storage points = _holderPoints[vault][holder];
        uint256 index = _lastHolderPointAtOrBefore(points, time);
        if (index == type(uint256).max) return 0;
        HolderPoint memory point = points[index];
        if (point.shares == 0) return point.credit;
        (uint256 rateAtPoint,) = _vaultAt(vault, point.time);
        return point.credit + uint256(point.shares) * (rateThen - rateAtPoint) / CREDIT_UNIT;
    }

    /// @dev Credit gathered up to `time` by the shares the holder had in a queue.
    function _queuedCreditAt(address vault, address holder, uint256 time, uint256 rateThen)
        internal
        view
        returns (uint256)
    {
        QueuedPoint[] storage points = _queuedPoints[vault][holder];
        uint256 low = 0;
        uint256 high = points.length;
        while (low < high) {
            uint256 mid = (low + high) / 2;
            if (points[mid].time <= time) low = mid + 1;
            else high = mid;
        }
        if (low == 0) return 0;
        QueuedPoint memory point = points[low - 1];
        if (point.units == 0) return point.credit;
        (uint256 rateAtPoint,) = _vaultAt(vault, point.time);
        QueueEpoch memory epoch = _queueEpochs[vault][point.queue][point.epochId];
        // Until the epoch is settled every unit lodged is a share; from then on
        // only the part that was not burned.
        if (epoch.settledAt == 0 || time <= epoch.settledAt) {
            return point.credit + uint256(point.units) * (rateThen - rateAtPoint) / CREDIT_UNIT;
        }
        return uint256(point.credit) + uint256(point.units) * (epoch.rateAtSettle - rateAtPoint) / CREDIT_UNIT
            + _leftAfterSettlement(point.units, epoch) * (rateThen - epoch.rateAtSettle) / CREDIT_UNIT;
    }

    /// @dev What is left of `units` lodged in a settled epoch. Rounds down, so that
    ///      the positions of an epoch together never count more than was left in it.
    function _leftAfterSettlement(uint256 units, QueueEpoch memory epoch) internal pure returns (uint256) {
        return units * (uint256(epoch.requested) - epoch.burned) / epoch.requested;
    }

    function _writeQueuedPoint(
        address vault,
        address holder,
        uint256 units,
        uint256 credit,
        address queue,
        uint256 epochId
    ) internal {
        QueuedPoint memory point = QueuedPoint({
            time: uint48(block.timestamp),
            units: units.toUint104(),
            credit: credit.toUint104(),
            queue: queue,
            epochId: epochId.toUint64()
        });
        uint256 length = _queuedPoints[vault][holder].length;
        if (length != 0 && _queuedPoints[vault][holder][length - 1].time == point.time) {
            _queuedPoints[vault][holder][length - 1] = point;
        } else {
            _queuedPoints[vault][holder].push(point);
        }
    }

    /// @dev The vault's rate, live time and counted supply as of now. Writes nothing.
    function _advance(address vault) internal view returns (uint256 rate, uint256 live, uint256 supply) {
        VaultPoint[] storage points = _vaultPoints[vault];
        if (points.length == 0) return (0, 0, 0);
        VaultPoint memory last = points[points.length - 1];
        (rate, live) = _extend(last, block.timestamp);
        supply = last.supply;
    }

    /// @dev The straight line from a point to a later instant.
    function _extend(VaultPoint memory point, uint256 time) internal pure returns (uint256 rate, uint256 live) {
        rate = point.rate;
        live = point.live;
        if (point.supply != 0) {
            uint256 elapsed = time - point.time;
            rate += elapsed * SCALE / point.supply;
            live += elapsed;
        }
    }

    /// @dev Brings a counted holder's credit up to `rate`, moves its shares and
    ///      writes its point. Returns false, having done nothing, for a venue.
    function _move(address vault, address holder, uint256 rate, uint256 value, bool incoming)
        internal
        returns (bool counted)
    {
        HolderState storage state = _holders[vault][holder];
        if (state.uncounted) return false;
        (uint256 shares, uint256 credit) = _settled(vault, holder, state, rate);
        state.rateLast = rate.toUint248();
        _writeHolderPoint(vault, holder, incoming ? shares + value : shares - value, credit);
        return true;
    }

    /// @dev The holder's counted shares, and its credit brought up to `rate`.
    function _settled(address vault, address holder, HolderState storage state, uint256 rate)
        internal
        view
        returns (uint256 shares, uint256 credit)
    {
        HolderPoint[] storage points = _holderPoints[vault][holder];
        if (points.length == 0) return (0, 0);
        HolderPoint memory last = points[points.length - 1];
        shares = last.shares;
        credit = last.credit + shares * (rate - state.rateLast) / CREDIT_UNIT;
    }

    function _writeVaultPoint(address vault, uint256 rate, uint256 live, uint256 supply) internal {
        VaultPoint[] storage points = _vaultPoints[vault];
        VaultPoint memory point =
            VaultPoint({time: uint48(block.timestamp), live: live.toUint48(), supply: supply.toUint128(), rate: rate});
        uint256 length = points.length;
        // Written through the mapping, not through `points`, so that a reader of
        // the storage layout sees where the history is filled.
        if (length != 0 && points[length - 1].time == point.time) _vaultPoints[vault][length - 1] = point;
        else _vaultPoints[vault].push(point);
    }

    function _writeHolderPoint(address vault, address holder, uint256 shares, uint256 credit) internal {
        HolderPoint[] storage points = _holderPoints[vault][holder];
        HolderPoint memory point =
            HolderPoint({time: uint48(block.timestamp), shares: shares.toUint104(), credit: credit.toUint104()});
        uint256 length = points.length;
        if (length != 0 && points[length - 1].time == point.time) _holderPoints[vault][holder][length - 1] = point;
        else _holderPoints[vault][holder].push(point);
    }

    /// @dev The vault's rate and live time at a past instant.
    function _vaultAt(address vault, uint256 time) internal view returns (uint256 rate, uint256 live) {
        if (time > block.timestamp) revert ShareTimeLedger__TimeInFuture(time, block.timestamp);
        VaultPoint[] storage points = _vaultPoints[vault];
        // Binary search for the last point at or before `time`.
        uint256 low = 0;
        uint256 high = points.length;
        while (low < high) {
            uint256 mid = (low + high) / 2;
            if (points[mid].time <= time) low = mid + 1;
            else high = mid;
        }
        if (low == 0) return (0, 0);
        return _extend(points[low - 1], time);
    }

    /// @dev Index of the holder's last point at or before `time`, or the maximum
    ///      value when it has none.
    function _lastHolderPointAtOrBefore(HolderPoint[] storage points, uint256 time) internal view returns (uint256) {
        uint256 low = 0;
        uint256 high = points.length;
        while (low < high) {
            uint256 mid = (low + high) / 2;
            if (points[mid].time <= time) low = mid + 1;
            else high = mid;
        }
        return low == 0 ? type(uint256).max : low - 1;
    }
}

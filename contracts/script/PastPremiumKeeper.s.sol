// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {PastPremiumPool} from "../src/PastPremiumPool.sol";

/// @title PastPremiumKeeper
/// @author Anton Carlo Santoro
/// @notice Starts the payments of the PastPremiumPool, so that who is owed the
///         premium of days already covered receives it without asking.
///
///         For every amount set aside and not yet paid out, it asks the pool
///         what each of the addresses it was given is owed, and pays those owed
///         something, at most `PastPremiumPool.MAX_BATCH` in a transaction.
///         The pool decides who is owed and how much; the keeper only supplies
///         the gas and a list of addresses to ask about. An address missing
///         from the list is not paid by the keeper and loses nothing: its part
///         waits in the pool, and anyone can start its payment.
///
///         Reads PAST_PREMIUM_POOL_ADDRESS and HOLDERS (comma-separated). The
///         keyed caller needs no role: `payMany` is permissionless.
contract PastPremiumKeeper is Script {
    /// @notice Upper bound of broadcasts per run, whatever the backlog.
    uint256 public constant MAX_ACTIONS = 20;

    function run() external {
        address pool = vm.envAddress("PAST_PREMIUM_POOL_ADDRESS");
        address[] memory holders = vm.envAddress("HOLDERS", ",");
        uint256 pk = vm.envUint("PRIVATE_KEY");
        (uint256 batches, uint256 paid) = sweep(pool, holders, pk, MAX_ACTIONS);
        console2.log("PastPremiumKeeper: batches sent:", batches);
        console2.log("PastPremiumKeeper: addresses paid:", paid);
    }

    /// @notice Pay, of every amount set aside, each of `holders` that is owed
    ///         something, in at most `maxActions` transactions.
    /// @dev Parameterized (no env) so that tests drive it. `owedTo` is zero for
    ///      an address already paid, blocked, or a venue, so a sweep sends no
    ///      transaction that pays nobody and none that reverts.
    /// @param poolAddr The PastPremiumPool
    /// @param holders The addresses to ask about
    /// @param pk The key that pays the gas
    /// @param maxActions The most transactions to send
    /// @return batches Transactions sent
    /// @return paid Addresses paid
    function sweep(address poolAddr, address[] memory holders, uint256 pk, uint256 maxActions)
        public
        returns (uint256 batches, uint256 paid)
    {
        PastPremiumPool pool = PastPremiumPool(poolAddr);
        uint256 count = pool.setAsideCount();
        for (uint256 id = 0; id < count; id++) {
            PastPremiumPool.SetAside memory s = pool.getSetAside(id);
            if (s.paid == s.amount) continue;
            uint256 next = 0;
            while (next < holders.length) {
                if (batches >= maxActions) return (batches, paid);
                address[] memory owed;
                (owed, next) = _nextOwed(pool, id, holders, next);
                if (owed.length == 0) break;
                vm.broadcast(pk);
                pool.payMany(id, owed);
                batches++;
                paid += owed.length;
            }
        }
    }

    /// @dev From `next` on, the addresses owed something of amount `id`, up to
    ///      what one transaction pays, and where to resume.
    function _nextOwed(PastPremiumPool pool, uint256 id, address[] memory holders, uint256 next)
        internal
        view
        returns (address[] memory owed, uint256 resumeAt)
    {
        uint256 most = pool.MAX_BATCH();
        owed = new address[](most);
        uint256 n = 0;
        while (next < holders.length && n < most) {
            if (pool.owedTo(id, holders[next]) != 0) owed[n++] = holders[next];
            next++;
        }
        assembly ("memory-safe") {
            mstore(owed, n)
        }
        resumeAt = next;
    }
}

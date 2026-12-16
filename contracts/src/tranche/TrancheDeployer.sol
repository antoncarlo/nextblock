// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TranchePool} from "./TranchePool.sol";

/// @title TrancheDeployer
/// @author Anton Carlo Santoro
/// @notice Holds the creation code of TranchePool, which does not fit in
///         TrancheFactory within the size a contract may have (EIP-170).
/// @dev Anyone may call it, and gains nothing: a class of shares counts only once
///      the TrancheFactory has created and recorded it.
contract TrancheDeployer {
    /// @notice Create a pool with its two classes.
    /// @param params Init parameters of the pool
    /// @return pool The pool created
    function deploy(TranchePool.InitParams calldata params) external returns (TranchePool pool) {
        pool = new TranchePool(params);
    }
}

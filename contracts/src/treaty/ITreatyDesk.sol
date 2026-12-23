// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ITreatyDesk
/// @author Anton Carlo Santoro
/// @custom:security-contact info@nextblock.finance
/// @notice What the allocator, the strategies and the capital terms read from the TreatyDesk.
interface ITreatyDesk {
    /// @notice Where a treaty is in its life.
    enum Status {
        None,
        Raising, // USDC is being collected: no cover yet
        Active, // the vault is full and carries the treaty
        Closed, // cover over, time to file over, every claim closed
        Failed // the amount was not reached in time, or the raise was cancelled
    }

    /// @notice USDC committed by `holder` to raises of `vault` and not yet placed or returned.
    function pendingOf(address vault, address holder) external view returns (uint256);
    /// @notice The treaty `vault` is raising for, or zero.
    function raisingOf(address vault) external view returns (uint256);
    /// @notice Status of a treaty.
    function statusOf(uint256 id) external view returns (Status);
    /// @notice Dates of a treaty: end of the raise, start and end of the cover.
    function datesOf(uint256 id) external view returns (uint64 deadline, uint64 inception, uint64 expiry);
    /// @notice When the cover `holder` backs in `vault` ends; zero when it backs none.
    function coverEnd(address vault, address holder) external view returns (uint64);
    /// @notice Shares of `holder` that a closed treaty of `vault` gives back.
    function freeShares(address vault, address holder) external view returns (uint256);
    /// @notice Commit USDC of the caller to the raise of `vault`.
    function commit(address vault, uint256 assets) external;
    /// @notice Keep `shares` of the caller in `vault` for the year being raised.
    function stay(address vault, uint256 shares) external;
    /// @notice Take back the caller's USDC from a raise that is over.
    function refund(uint256 id) external returns (address vault, uint256 assets);
    /// @notice Called by the VaultAllocator before a line is written.
    function beforeAllocation(address vault, uint256 portfolioId, uint256 amount) external;
    /// @notice Called by the VaultAllocator before a line is released.
    function beforeDeallocation(address vault, uint256 portfolioId) external view;
}

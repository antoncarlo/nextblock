// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

/// @title PartnerPoolHarness
/// @author Anton Carlo Santoro
/// @notice A real ERC-4626 pool that can be made to misbehave: lose money, take a
///         fee on entry, refuse exits, stop answering, or call back during an order.
/// @dev Adversarial harness for tests only. The honest path is tested against a
///      live pool in test/fork/ExternalPoolFork.t.sol.
contract PartnerPoolHarness is ERC4626 {
    bool public silent;
    uint256 public entryFeeBps;
    uint256 public liquidity = type(uint256).max;
    address public callTarget;
    bytes public callData;
    bool public callSucceeded;

    constructor(IERC20 asset_) ERC20("Partner Reinsurance Pool", "PRP") ERC4626(asset_) {}

    function lose(uint256 assets) external {
        require(IERC20(asset()).transfer(address(0xdead), assets));
    }

    function setSilent(bool silent_) external {
        silent = silent_;
    }

    function setEntryFee(uint256 bps) external {
        entryFeeBps = bps;
    }

    function setLiquidity(uint256 shares) external {
        liquidity = shares;
    }

    function callDuringOrders(address target, bytes calldata data) external {
        callTarget = target;
        callData = data;
    }

    function convertToAssets(uint256 shares) public view override returns (uint256) {
        require(!silent, "silent");
        return super.convertToAssets(shares);
    }

    function maxRedeem(address owner) public view override returns (uint256) {
        uint256 balance = balanceOf(owner);
        return balance < liquidity ? balance : liquidity;
    }

    function previewDeposit(uint256 assets) public view override returns (uint256) {
        return super.previewDeposit(assets - assets * entryFeeBps / 10_000);
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        super._deposit(caller, receiver, assets, shares);
        if (callTarget != address(0)) (callSucceeded,) = callTarget.call(callData);
    }

    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares)
        internal
        override
    {
        super._withdraw(caller, receiver, owner, assets, shares);
        if (callTarget != address(0)) (callSucceeded,) = callTarget.call(callData);
    }
}

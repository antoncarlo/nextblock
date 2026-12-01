// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title RefusingTokenHarness
/// @author Anton Carlo Santoro
/// @notice A settlement asset that can refuse an address, as USDC can.
/// @dev Adversarial harness, for tests only. It refuses a recipient either by
///      reverting or, when `silent`, by answering false and moving nothing: the
///      two ways a token says no. It has the six decimals and the open `mint`
///      the fixtures expect of the staging token, and nothing else in common
///      with it.
contract RefusingTokenHarness is ERC20 {
    /// @notice Addresses that cannot receive.
    mapping(address => bool) public refused;
    /// @notice When true, a refusal answers false instead of reverting.
    bool public silent;

    /// @notice The recipient is refused.
    error RefusingTokenHarness__Refused(address who);

    constructor() ERC20("Refusing USD", "rUSD") {}

    /// @notice Six decimals, as USDC.
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Mints to anyone: this is a test token.
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @notice Starts or stops refusing `who` as a recipient.
    function refuse(address who, bool on) external {
        refused[who] = on;
    }

    /// @notice Chooses how a refusal is said: false (`on`) or a revert.
    function setSilent(bool on) external {
        silent = on;
    }

    /// @inheritdoc ERC20
    function transfer(address to, uint256 value) public override returns (bool) {
        if (silent && refused[to]) return false;
        return super.transfer(to, value);
    }

    /// @dev Every movement towards a refused address reverts, mint included.
    function _update(address from, address to, uint256 value) internal override {
        if (refused[to]) revert RefusingTokenHarness__Refused(to);
        super._update(from, to, value);
    }
}

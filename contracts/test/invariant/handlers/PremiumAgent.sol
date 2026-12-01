// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseAgent} from "./BaseAgent.sol";
import {InsuranceVault} from "../../../src/InsuranceVault.sol";
import {MockUSDC} from "../../../src/MockUSDC.sol";

/// @title PremiumAgent — A7
/// @author Anton Carlo Santoro
/// @notice The party that pays premiums in, at irregular intervals and in
///         irregular amounts, the way a real cedant's treasury does.
///
/// @dev This is the agent that makes the vault's numbers move. Premium arrives,
///      is booked as unearned, and is recognised as yield only across the
///      coverage period — so the share price rises gradually rather than
///      jumping on receipt. Without this agent the suite exercises a vault whose
///      assets never change, and every accounting invariant is asserted against
///      a flat line.
///
///      A vault takes premium only for a portfolio it holds a line on, so the
///      agent pays where a line exists when one does. Amounts vary by two orders
///      of magnitude and payments do not follow the allocation, because a
///      treasury that always pays the expected figure on the expected day never
///      tests the arithmetic that handles the one that does not.
contract PremiumAgent is BaseAgent {
    InsuranceVault internal immutable vault;
    MockUSDC internal immutable usdc;

    /// @notice Portfolio ids the vault may hold a line on.
    uint256[] internal fundablePortfolios;

    /// @notice Ghost: total premium this agent has successfully paid in.
    uint256 public ghostPremiumPaid;
    /// @notice True if a premium was taken for a portfolio the vault held no line on.
    bool public paidWithoutALine;
    /// @notice True if the depositor ever moved assets out of the vault.
    bool public depositorWithdrewAssets;

    constructor(InsuranceVault vault_, MockUSDC usdc_, address depositor, uint256[] memory portfolios_) {
        vault = vault_;
        usdc = usdc_;
        actors.push(depositor);
        for (uint256 i; i < portfolios_.length; ++i) {
            fundablePortfolios.push(portfolios_[i]);
        }
        _track(this.payPremium.selector);
        _track(this.payWithoutALine.selector);
        _track(this.attemptWithdrawal.selector);
    }

    /// @notice Pay a premium instalment on a portfolio the vault holds a line on.
    /// @dev Starts from the seeded portfolio and takes the first one with a line.
    ///      With no line anywhere the payment is attempted all the same, and is
    ///      expected to be refused: that refusal is counted, not hidden.
    function payPremium(uint256 portfolioSeed, uint256 amountSeed) external {
        uint256 n = fundablePortfolios.length;
        if (n == 0) return;
        uint256 portfolioId = fundablePortfolios[portfolioSeed % n];
        for (uint256 i; i < n; ++i) {
            uint256 candidate = fundablePortfolios[(portfolioSeed % n + i) % n];
            if (vault.portfolioAllocation(candidate) > 0) {
                portfolioId = candidate;
                break;
            }
        }

        // 1,000 to 100,000 USDC: wide enough that rounding behaves differently
        // at the ends, narrow enough that every payment is plausible.
        uint256 amount = _bounded(amountSeed, 1_000e6, 100_000e6);

        address payer = actors[0];
        usdc.mint(payer, amount);

        vm.startPrank(payer);
        usdc.approve(address(vault), amount);
        try vault.recordPortfolioPremium(portfolioId, amount) {
            ghostPremiumPaid += amount;
            _record(this.payPremium.selector, true);
        } catch {
            _record(this.payPremium.selector, false);
        }
        vm.stopPrank();
    }

    /// @notice Negative perimeter: pay for a portfolio the vault holds no line on.
    /// @dev Premium taken where the vault backs nothing would lift the share
    ///      price for cover the vault is not giving. The agent names a portfolio
    ///      without a line when one exists, and otherwise one that was never
    ///      submitted.
    function payWithoutALine(uint256 idSeed, uint256 amountSeed) external {
        // Far above any id the suite submits: a portfolio that does not exist.
        uint256 portfolioId = _bounded(idSeed, 1_000_000, 2_000_000);
        uint256 n = fundablePortfolios.length;
        for (uint256 i; i < n; ++i) {
            uint256 candidate = fundablePortfolios[(idSeed % n + i) % n];
            if (vault.portfolioAllocation(candidate) == 0) {
                portfolioId = candidate;
                break;
            }
        }
        uint256 amount = _bounded(amountSeed, 1e6, 10_000e6);

        address payer = actors[0];
        usdc.mint(payer, amount);

        vm.startPrank(payer);
        usdc.approve(address(vault), amount);
        try vault.recordPortfolioPremium(portfolioId, amount) {
            paidWithoutALine = true;
            _record(this.payWithoutALine.selector, true);
        } catch {
            _record(this.payWithoutALine.selector, false);
        }
        vm.stopPrank();
    }

    /// @notice Negative perimeter: paying in must not confer the right to take out.
    /// @dev The depositor role touches the vault's balance on every call, which
    ///      is exactly why it is worth asserting that the traffic runs one way.
    function attemptWithdrawal(uint256 amountSeed) external {
        address payer = actors[0];
        uint256 amount = _bounded(amountSeed, 1e6, 50_000e6);
        uint256 before = usdc.balanceOf(payer);

        vm.startPrank(payer);
        try vault.withdraw(amount, payer, payer) {
            if (usdc.balanceOf(payer) > before) depositorWithdrewAssets = true;
            _record(this.attemptWithdrawal.selector, true);
        } catch {
            _record(this.attemptWithdrawal.selector, false);
        }
        vm.stopPrank();
    }

    /// @notice Portfolios this agent can fund, for the orchestrator's assertions.
    function fundable() external view returns (uint256[] memory) {
        return fundablePortfolios;
    }
}

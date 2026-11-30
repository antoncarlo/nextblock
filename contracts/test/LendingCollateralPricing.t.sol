// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NavShareOracle} from "../src/lending/NavShareOracle.sol";
import {LendingMarketTest} from "./LendingMarket.t.sol";

/// @title LendingCollateralPricingTest
/// @author Anton Carlo Santoro
/// @notice Regression tests for finding N-15 of the pre-mainnet review.
///
///         Collateral was priced as `shares * attestedNav / liveSupply`: a total
///         published earlier, divided by a supply that moves with every deposit
///         and redemption in the vault. Another LP redeeming doubled the price of
///         the shares posted as collateral, and the loan taken against them was
///         larger than anything they could return. A deposit did the opposite and
///         exposed healthy borrowers to liquidation.
///
///         Rule under test: the attested NAV is divided by the share supply
///         recorded when it was published, and collateral is never valued above
///         what the vault itself would pay for the shares.
contract LendingCollateralPricingTest is LendingMarketTest {
    address internal otherLp = makeAddr("otherLp");

    uint256 internal constant STAKE = 500_000e6;

    function _borrowerWithCollateral() internal returns (uint256 collShares) {
        _supply(market, lender, 1_000_000e6);
        collShares = _giveCollateral(borrower, STAKE);
        _approveVenue();
        _postCollateral(borrower, collShares);
    }

    // --- the finding ---------------------------------------------------------------

    /// @notice N-15, the scenario of the review: a second LP leaves the vault after
    ///         the NAV was published. The collateral is worth what it was.
    function test_N15_redemptionByAnotherLp_doesNotRaiseTheCollateralValue() public {
        uint256 collShares = _borrowerWithCollateral();
        uint256 otherShares = _giveCollateral(otherLp, STAKE);
        _publishNav(vault.totalAssets());
        uint256 valueBefore = _collateralValue(borrower);

        vm.startPrank(otherLp);
        uint256 redeemable = vault.maxRedeem(otherLp);
        vault.redeem(otherShares < redeemable ? otherShares : redeemable, otherLp, otherLp);
        vm.stopPrank();

        uint256 valueAfter = _collateralValue(borrower);
        assertLe(valueAfter, valueBefore, "a redemption by someone else adds no value");
        assertLe(valueAfter, vault.convertToAssets(collShares), "never above what the vault would pay");

        // The loan the review took, 70% of the doubled price, is refused.
        vm.prank(borrower);
        vm.expectRevert();
        market.borrow(valueBefore * 2 * 7000 / 10_000, borrower);
    }

    /// @notice The opposite move: a deposit by another LP does not make healthy
    ///         collateral look smaller.
    function test_depositByAnotherLp_doesNotLowerTheCollateralValue() public {
        _borrowerWithCollateral();
        _publishNav(vault.totalAssets());
        uint256 valueBefore = _collateralValue(borrower);

        _giveCollateral(otherLp, 2_000_000e6);

        assertApproxEqAbs(_collateralValue(borrower), valueBefore, 1, "same shares, same value");
    }

    /// @notice Deposits and redemptions by other LPs, in any size, leave the value
    ///         of the posted collateral where it was.
    function testFuzz_otherLpsMovingSupply_neverChangeTheCollateralValue(uint256 deposit, uint256 redeemBps) public {
        deposit = bound(deposit, 1e6, 3_000_000e6);
        redeemBps = bound(redeemBps, 0, 10_000);

        _borrowerWithCollateral();
        _publishNav(vault.totalAssets());
        uint256 valueBefore = _collateralValue(borrower);

        uint256 shares = _giveCollateral(otherLp, deposit);
        uint256 toRedeem = shares * redeemBps / 10_000;
        uint256 redeemable = vault.maxRedeem(otherLp);
        if (toRedeem > redeemable) toRedeem = redeemable;
        if (toRedeem > 0) {
            vm.prank(otherLp);
            vault.redeem(toRedeem, otherLp, otherLp);
        }

        assertApproxEqAbs(_collateralValue(borrower), valueBefore, 2, "value follows the shares, not the supply");
    }

    // --- the rule --------------------------------------------------------------------

    /// @notice An attested NAV above the vault's own accounting does not lift the
    ///         collateral above what the vault would pay.
    function test_attestedNavAboveTheVault_isCappedByTheVault() public {
        uint256 collShares = _borrowerWithCollateral();
        _publishNav(vault.totalAssets() * 105 / 100);

        assertEq(_collateralValue(borrower), vault.convertToAssets(collShares));
    }

    /// @notice An attested NAV below the vault's own accounting is the one used:
    ///         the attestation can see losses the chain has not booked yet.
    function test_attestedNavBelowTheVault_isTheOneUsed() public {
        uint256 collShares = _borrowerWithCollateral();
        _publishNav(vault.totalAssets() * 95 / 100);

        uint256 live = vault.convertToAssets(collShares);
        assertApproxEqAbs(_collateralValue(borrower), live * 95 / 100, 2);
        assertLt(_collateralValue(borrower), live);
    }

    /// @notice A loss booked in the vault after the attestation lowers the
    ///         collateral at once, without waiting for the next attestation.
    function test_lossAfterTheAttestation_lowersTheCollateralAtOnce() public {
        uint256 collShares = _borrowerWithCollateral();
        _publishNav(vault.totalAssets());
        uint256 valueBefore = _collateralValue(borrower);

        // The vault's cash falls by a fifth.
        deal(address(usdc), address(vault), usdc.balanceOf(address(vault)) * 80 / 100);

        uint256 valueAfter = _collateralValue(borrower);
        assertEq(valueAfter, vault.convertToAssets(collShares));
        assertLt(valueAfter, valueBefore);
    }

    /// @notice The supply the NAV was computed against is recorded with it.
    function test_publishNav_recordsTheShareSupply() public {
        _borrowerWithCollateral();
        _publishNav(vault.totalAssets());
        uint256 recorded = navOracle.navShareSupply(address(vault));
        assertEq(recorded, vault.totalSupply());

        _giveCollateral(otherLp, STAKE);
        assertEq(navOracle.navShareSupply(address(vault)), recorded, "fixed until the next attestation");
    }

    /// @notice A NAV published for an address that has no shares cannot price
    ///         collateral.
    function test_navForAnAddressWithoutShares_pricesNothing() public {
        address notAVault = makeAddr("notAVault");
        vm.prank(deployer);
        navOracle.publishNav(notAVault, 1_000_000e6, 9000, keccak256("nav"));
        assertEq(navOracle.navShareSupply(notAVault), 0);

        NavShareOracle orphan = new NavShareOracle(address(navOracle), notAVault);
        vm.expectRevert(NavShareOracle.NavShareOracle__NoSupply.selector);
        orphan.priceCollateralUSDC(1e18);
        (bool ok, uint256 value) = orphan.tryPriceCollateralUSDC(1e18);
        assertFalse(ok);
        assertEq(value, 0);
    }

    /// @notice The non-reverting read gives the same value as the reverting one.
    function test_tryPrice_matchesPrice() public {
        uint256 collShares = _borrowerWithCollateral();
        _publishNav(vault.totalAssets());

        (bool ok, uint256 value) = shareOracle.tryPriceCollateralUSDC(collShares);
        assertTrue(ok);
        assertEq(value, shareOracle.priceCollateralUSDC(collShares));
    }
}

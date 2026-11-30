// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {NavOracle} from "../NavOracle.sol";

/// @title NavShareOracle
/// @author Anton Carlo Santoro
/// @notice Pure read adapter that prices restricted `nbUSDC` vault shares in USDC,
///         for permissioned collateral venues (e.g., the LendingMarket).
///
///         The value is the lower of two figures. The first is the guarded
///         NavOracle attestation, divided by the share supply recorded when it
///         was published: `getNav` reverts when the NAV is missing, stale or
///         paused, so a consuming market freezes risk-increasing actions
///         automatically. The second is what the vault itself would pay for the
///         shares now. The attestation can see losses the chain has not booked;
///         the vault sees losses booked after the attestation. Neither figure
///         moves when other holders deposit or redeem (review N-15: with the live
///         supply as divisor, a redemption by another holder raised the price).
///
///         Decimals: `nbUSDC` shares are 18-dec (vault `_decimalsOffset()=12` over
///         6-dec USDC), NAV is 6-dec USDC. The attested value therefore is
///         `shares(1e18) * nav(1e6) / supplyAtPublication(1e18) = USDC(1e6)`.
///         Rounded down (conservative: never over-values collateral).
///
///         A deposit that lands between the moment the NAV is computed and the
///         moment it is published lowers the attested price of a share. NavOracle
///         measures its deviation guard on that price: beyond the limit the NAV is
///         refused and the feed pauses; within it the figure errs on the lender's
///         side until the next publication.
///
///         Holds NO funds and has NO privileged functions.
contract NavShareOracle {
    /// @notice Guarded NAV attestation source (Braino.ai/WAVENURE mock feed).
    NavOracle public immutable navOracle;

    /// @notice The InsuranceVault whose `nbUSDC` shares are priced (the ERC-20 share token).
    address public immutable vault;

    /// @notice One whole share unit (nbUSDC is 18-dec).
    uint256 public constant SHARE_UNIT = 1e18;

    /// @notice Zero address/value or otherwise malformed parameters.
    error NavShareOracle__InvalidParams();
    /// @notice No share supply was recorded with the NAV - NAV per share is undefined.
    error NavShareOracle__NoSupply();

    /// @notice Binds the NAV attestation store and the vault whose shares are priced.
    constructor(address navOracle_, address vault_) {
        if (navOracle_ == address(0) || vault_ == address(0)) revert NavShareOracle__InvalidParams();
        navOracle = NavOracle(navOracle_);
        vault = vault_;
    }

    /// @notice USDC (6-dec) value of `shares` (18-dec nbUSDC).
    /// @dev Reverts `NavShareOracle__NoSupply` if no share supply was recorded
    ///      with the NAV, and propagates NavOracle reverts (missing/stale/paused
    ///      NAV). Rounds down.
    /// @param shares Vault shares to value (18 decimals)
    /// @return USDC value (6 decimals)
    function priceCollateralUSDC(uint256 shares) public view returns (uint256) {
        // The NAV is read first, so a missing, stale or paused feed says so itself.
        // Partial destructuring is deliberate: staleness/confidence are re-checked here.
        // slither-disable-next-line unused-return
        (uint256 nav,,) = navOracle.getNav(vault);
        uint256 supplyAtPublication = navOracle.navShareSupply(vault);
        if (supplyAtPublication == 0) revert NavShareOracle__NoSupply();
        return Math.min(Math.mulDiv(shares, nav, supplyAtPublication), IERC4626(vault).convertToAssets(shares));
    }

    /// @notice Non-reverting variant for frontend/indexer reads.
    /// @param shares Vault shares to value (18 decimals)
    /// @return ok True only if a fresh, live NAV exists with a recorded share supply.
    /// @return value Collateral USDC value when `ok`, else 0.
    function tryPriceCollateralUSDC(uint256 shares) external view returns (bool ok, uint256 value) {
        uint256 supplyAtPublication = navOracle.navShareSupply(vault);
        (bool valid, NavOracle.NavAttestation memory att) = navOracle.tryGetNav(vault);
        if (!valid || supplyAtPublication == 0) return (false, 0);
        return
            (true, Math.min(Math.mulDiv(shares, att.nav, supplyAtPublication), IERC4626(vault).convertToAssets(shares)));
    }

    /// @notice USDC (6-dec) value of one whole nbUSDC share.
    function navPerShare() external view returns (uint256) {
        return priceCollateralUSDC(SHARE_UNIT);
    }
}

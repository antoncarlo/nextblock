# Multiply: a leveraged position on one vault

`contracts/src/leverage/MultiplyVault.sol`

## What it is

An ERC-4626 vault on USDC that holds a leveraged position on one insurance vault, through
that vault's lending market. A deposit buys shares of the insurance vault, posts them in the
market, borrows USDC against them and buys more, up to a target loan-to-value. At a 50%
target the position holds two dollars of the vault for each dollar of the investors (2x).

The investors earn the vault's return on the whole position, less the interest on the loan,
and bear the vault's losses on the whole position too:

| Vault moves | 2x position moves (before interest) |
|---|---|
| +5% | +10% |
| -10% | -20% |
| -20% | -40%, loan-to-value above the maximum, brought back to target |

It is the product OnRe's holders build by hand on Kamino with ONyc, offered as one share. It
closes a loop with the idle-cash lending of the vaults (PR #223): the free cash other vaults
lend in the market is what this vault borrows.

## Rules

- **Who may hold:** only addresses eligible in the ComplianceRegistry. Shares move only to
  eligible holders and never from a blocked one. The vault itself must be eligible, since it
  holds vault shares and borrows in the market.
- **Limits:** the target and maximum loan-to-value are set by OWNER_ROLE (the timelock on a
  governed generation). The maximum must stay below the market's lltv.
- **Bringing it back:** anyone may call `deleverage()` when the loan-to-value is above the
  maximum. Collateral is taken back within what keeps the loan healthy, redeemed, and used to
  repay, until the target is reached. Interest drifts the ratio up between keeper passes; the
  keeper calls it every run.
- **Raising it:** only ALLOCATOR_ROLE calls `relever()`. Nothing is borrowed while nobody
  holds shares.
- **Exits:** an exit unwinds its share of the debt and collateral in steps that keep the loan
  healthy. When the insurance vault cannot pay out now (buffer, claim hold, pause),
  `maxWithdraw`/`maxRedeem` say so and the exit waits. A quote leaves 14 millionths of a
  dollar to those who stay, to cover rounding in the unwind.
- **No price, no move:** while the NAV feed is missing, stale or paused, nothing enters or
  leaves.

## Value

Cash in hand plus the collateral at the market's oracle (the lower of the attested NAV and
the vault's own price) less the debt. Interest is accrued in the market before every entry
and exit.

## Risks

- **Leverage cuts both ways:** at 2x, a 20% loss of the vault is a 40% loss of the position.
- **Liquidation:** above the market's liquidation threshold (80% in the tests) the position
  can be liquidated at a discount. The maximum (60%) leaves room for a vault loss of about 25%
  from the maximum before that, and anyone may bring it back before then.
- **Borrowing cost:** when the market's rate is above the vault's return, leverage lowers the
  result.
- **Exit liquidity:** it is that of the insurance vault, times the leverage.

## Tests

- `test/MultiplyVault.t.sol`: 15 unit and fuzz tests.
- `test/invariant/MultiplyInvariant.t.sol`: the position is never liquidatable; the value
  is cash plus collateral less debt; with no investors there is no debt. Entries, exits, gains,
  losses up to 18%, interest, re-levering.

Every guard was removed in turn, and at least one test failed each time.

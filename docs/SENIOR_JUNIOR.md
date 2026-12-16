# Senior and junior shares

Status on 2026-12-16: contracts written and tested, **not deployed**. No external audit. No screens yet.
The rates below are examples used in the tests, not an offer.

## What it is

One vault, ours or of a partner pool, split in two classes of shares.

- The **junior** takes the first loss, and keeps everything the vault earns beyond the senior's rate.
- The **senior** is owed its capital plus a fixed yearly rate, and loses only once the junior is gone.

Both are restricted vault shares like the others, so a strategy can buy them.

## Example

A pool of 500,000 USDC: 100,000 junior, 400,000 senior at 6% a year. The junior must be at least 20%.

| In the year the vault | Senior | Junior |
|---|---|---|
| earns 50,000 | 424,000 (+6%) | 126,000 (+26%) |
| earns nothing | 424,000 (+6%) | 76,000 (-24%) |
| loses 60,000 | 424,000 (+6%) | 16,000 (-84%) |
| loses 150,000 | 350,000 (-12.5%) | 0 (-100%) |

The second row matters: **the junior pays the senior's rate even when the vault earns nothing.** The senior's
rate is not guaranteed either: when the junior is gone, the senior gets what there is.

## The rules

| Rule | Where in `TranchePool` |
|---|---|
| Senior = the lesser of what it is owed and what there is. Junior = the rest. No memory of past gains, so it does not matter who calls what and when | `split` |
| No senior enters and no junior leaves past the least junior share | `roomFor`, `payableTo` |
| The rate, the least junior share and the cap are fixed at creation. Other terms need another pool | `Terms` |
| After a loss that reaches the senior, neither class takes new money until the senior is whole | `roomFor` |
| A senior that leaves after such a loss gives up its part of what is still owed, and takes nothing from who stays | `onWithdraw` |
| While the vault is paused or a claim awaits a decision, nobody enters or leaves | `exitsHeld` |
| The pool takes no more cash than the vault can put to work | `roomFor` |
| Late premium paid to the pool enters the price over a week | `harvest` |
| NextBlock takes no fee here: it is already taken in the vault below | |

## Leaving

Exits go through two queues, one after the other: the one of the class, then the one of the vault. With epochs
of seven days it can take about two weeks, longer when the vault cannot pay. The senior's queue is paid
first. `invest`, `requestCash`, `claimCash` and `harvest` can be called by anyone; the epochs are settled by
the keeper, as today.

## Not guaranteed

- That the junior finds a way out: it stays in as long as the senior behind it needs it.
- That the least junior share holds over time: the senior's rate and the losses eat into it. Then no senior
  enters and no junior leaves.
- Anything on how investors are classified or what may be told to them: two classes with different risks need
  a legal opinion before a real offer.

## Putting one in service

1. `TrancheFactory.createTranches` (governance), on a vault of ours or of a listed pool.
2. The KYC operator screens the `TranchePool` address: it holds the vault's shares.
3. Governance binds a redemption queue to each class. Until then they take no deposit.

A class cannot be split again. `contracts/test/tranche` holds the rules, the limits, a claim paid by one of our
vaults, strategies and the invariants.

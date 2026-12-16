# Partner pools: how another reinsurance protocol comes to NextBlock

Status on 2026-12-16: contracts written and tested, **not deployed**. No partner has been contacted or has
agreed to anything. No external audit. The screens are not built yet.

## What it is for

A reinsurance protocol that already has a pool can bring it to NextBlock and be bought by screened
investors and by the strategies of our syndicates, next to our own vaults. It keeps running its pool. We
add the screened investors, the limits, the exit queue and the place in a strategy.

## Two ways in

| | Who runs the risk | What we use |
|---|---|---|
| **Pool on our rails** | A protocol or a company without a pool on Base brings its portfolios | A vault of our factory, with our premium and claim contracts. Already live on testnet |
| **Pool of its own** | The partner, in its own contracts on Base | `PoolListing` and `ExternalPoolVault`, described here |

## The path of a pool

1. **Propose.** An entity that passed our identity check calls `propose(pool, documentsHash)`. The
   documents stay off-chain; only their digest is recorded.
2. **Assess.** An Underwriting Curator signs the digest of the assessment. Not the one who proposed it.
3. **List.** Governance lists it with its limits (Safe and timelock, where the role is held by them). A
   vault is created for that one pool.
4. **Bind the exit queue.** Until governance does, the vault takes no deposit.
5. **Use.** Screened investors deposit. Strategies created by a `StrategyFactory` built on the listing can
   buy it like any vault, within their own mandate.

A proposal can be turned down, or withdrawn by who made it, until it is listed.

## What a pool needs

- An **ERC-4626** vault, in **USDC**, on **Base**.
- A price that does not jump: `convertToAssets` must move within the limits agreed.
- If the pool admits only approved holders, it must approve the address of our vault, which is a contract.
- Redemptions that pay in the same transaction up to `maxRedeem`. A pool with its own waiting time needs a
  wrapper that shows only what can be paid at once.

A protocol that does not work this way needs its own wrapper, written with it and reviewed. Checked so far:

| Protocol | What is missing |
|---|---|
| Re (reUSD) | Contracts and a price feed are on Base, but it is not an ERC-4626 vault and holders need its approval. Wrapper and agreement needed |
| OnRe (ONyc) | On Solana and Ethereum, not on Base |
| Ensuro, Nexus Mutual | On Ethereum, not on Base |

## What protects the investors

| Rule | Where |
|---|---|
| Money enters only from screened holders, within a cap and the investor's limit | `maxDeposit` |
| No money in without a way out | `maxDeposit` is zero until the queue is bound |
| The price is booked cash plus booked pool shares at the live rate. Donations move nothing | `totalAssets` |
| A rate that rises or falls more than allowed stops everyone, entries and exits alike, until governance looks | `exitsHeld`, `acceptRate` |
| The allowed range moves once a day at most, so many small steps are caught | `CHECKPOINT_INTERVAL` |
| A pool that stops answering holds its vault and the strategies that own it, and never makes them fail | `_readRate` |
| The Sentinel can cut the pool off (pause) and stop new capital (close). It cannot reopen | `close`, `setVaultPaused` |
| Anyone can bring back from the pool the cash the exit queue needs | `fundQueue` |
| A lost pool is written to zero, which frees the cash left and the strategies | `writeOff` |

**Not guaranteed.** That the partner's own price is true. We limit how fast it may move, not whether it is
right: that is what the assessment and the cap are for. A pool can also refuse to pay; then the queue pays
in part and the shares come back. Until governance decides, a strategy holding a held pool is held whole.

## Limits to agree for each pool

`cap`, `bufferBps` (cash kept), `maxYearlyGrowthBps`, `maxDropBps` (largest fall without a review) and
`toleranceBps` (rounding and costs, at most 2%).

## What NextBlock earns

The same percentages as on a vault of its own, sent to the same treasury by themselves.

| Fee | On our vaults | On a partner pool |
|---|---|---|
| Protocol fee (1.5% today) | On each premium received | On what the pool earns, at the percentage read from the same contract: when governance changes it, it changes for all |
| Management fee (0% on every vault today) | On the assets, set at creation, at most 10% a year | The same |
| Underwriting fee (10% today) | To the curator of the vault; none without a curator | None: the partner underwrites, and is paid inside its own pool |

One difference cannot be removed: we do not see the partner's premiums, only its price. So the protocol fee
is taken on the gain after the partner's own costs and losses, and not on a gain that only recovers a loss.
So for the same business the amount can differ: lower after losses and costs, higher where the partner also
earns on its collateral. The percentage is the same.

## What OnRe does elsewhere, and what it would be here

From OnRe's documentation (docs.onre.finance) and press, read on 2026-12-16. OnRe issues one token, ONyc,
and other protocols build the products on it.

| Product | Where today | How it works | At NextBlock |
|---|---|---|---|
| Senior and junior (srONyc, jrONyc) | Exponent | The junior takes the first loss and is paid a premium by the senior, which rises as junior capital gets scarce | **Built, not deployed**: two classes of shares over one vault, ours or a partner's. Our senior has a fixed rate instead. See [SENIOR_JUNIOR.md](SENIOR_JUNIOR.md) |
| Fixed and variable yield (PT, YT) | Exponent, RateX | The principal is sold at a discount until a date; the yield is sold apart | Not built. Needs a date and a market of buyers |
| Collateral and leverage | Kamino, Loopscale | Borrow dollars against the token, buy more | A lending market for our shares exists in `contracts/src/lending`. Not open to partner pools |
| One token with about 3x leverage (xONyc) | Hylo | The protocol runs the leverage. Its parameters were not published in what we read | Not planned: it multiplies the loss of a claim as well |
| Basket of several risks | None found | | **Our strategies.** Built, and from here they can hold partner pools |

## Deploying it

`script/DeployPoolListing.s.sol` (listing and tranche factory), then `script/DeployStrategyFactory.s.sol`,
which reads them from the record. Strategies already created read the old factory for good and cannot buy partner pools.

## Tests

`test/external` (rules, limits, strategies, invariants) and `test/fork/ExternalPoolFork.t.sol`, which takes
real USDC through a pool running on Base Mainnet, on a fork, and back. That pool is a lending vault: it
proves the path, not a partnership.

# External risk protocols: what they do, and how they can connect

Checked on 2026-12-16 from public source code, official documents, DefiLlama and reads on Base.
Nothing here is integrated. Entering any of these protocols needs a legal entity and their approval.
The contracts that let a partner bring its pool are described in [PARTNER_POOLS.md](../PARTNER_POOLS.md).

## Where they stand

| Protocol | Network | Value locked | Access | Use for us |
|---|---|---|---|---|
| Re (reUSD) | Ethereum mainly; contracts and a daily NAV feed live on Base | about 269m USD, of which 57k on Base | KYC or KYB to mint and redeem; not for U.S. persons | First candidate |
| Nexus Mutual | Ethereum | about 65m USD | Members only | Outside Base |
| OnRe (ONyc) | Solana and Ethereum | about 292m USD | KYC/KYB | Outside Base |
| Ensuro | Ethereum; Polygon is empty | about 2.4m USD | Whitelist per pool | Outside Base |
| Nayms | Ethereum and Base | about 11 USD | By entity | None: no capital, and its site is marked as down |

## How they treat a loss

- **Ensuro** splits each premium into the expected loss and the cost of capital. Losses are paid from the
  first, then by a loan from the pool that later premiums repay. When a policy pays out, all of its
  remaining cost of capital is credited to the pool at once (`PremiumsAccount._unlockScr`).
- **OnRe** reserves the expected loss of each contract out of the premium at the start. A claim within the
  expectation does not move the price; only the excess does.
- **Re** stacks the capital: the reinsurer's own, then reUSDe, then the reserves of Re, then reUSD.
- **Nexus Mutual** keeps rewards apart from the stake: a claim burns the stake, the rewards go on.
- **Nayms** pays premium out as dividends, so whoever buys later has no part in earlier ones.

## What we take from them

1. Premium of the cover a claim used is earned when the claim is paid (as Ensuro). Done in
   `feat/premium-earned-on-claim`, active from the next deployment.
2. Reserve the expected loss out of the premium (as OnRe), so that ordinary claims do not move the price.
   It changes the price of every vault and needs the risk figures of the portfolios. Not started.
3. Junior and senior capital (as Re and Ensuro). Not started.

## Putting an external protocol in our strategies

A strategy buys only vaults created by our factory, with their redemption queue and claim manager. So the
external asset goes inside a vault, and the strategies need no change:

1. A vault in USDC that holds one external asset, with a cap, whitelisted investors, our redemption queue
   and the Sentinel's pause. Built for pools in ERC-4626 form (`ExternalPoolVault`), listed in
   `PoolListing`. `AdapterRegistry` stays empty: nothing calls it. reUSD still needs its wrapper.
2. Its price comes from the protocol's own NAV feed, refused when old or when it jumps. For reUSD on Base
   the feed is `0x5f187d33D67Ad3d3D7b3dC8E1498d8ed144249D5`. It is Re's own figure, not an independent one.
3. Exits follow the limits of the protocol: instant reUSD redemptions are capped each day, then queued.
4. Tests run on a fork of Base mainnet: Re is not on Base Sepolia.

Open before any code: whether Re accepts a contract as a verified holder, and which entity signs.

## Putting our shares elsewhere

nbST and vault shares move only between verified wallets, so a venue must be approved one by one
(`ComplianceRegistry.setApprovedVenue`). The nearest use is as collateral in a lending market with
verified lenders. It needs a price feed others can read, an external audit and a legal opinion first.

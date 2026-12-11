# Investor path on real vaults: design

Date: 2026-12-10. Status: proposed, waiting for the owner's approval.
Source: the owner's Figma set "A · Investitore" (screens I-1, I-4, I-5, I-6, I-7) and their Note panels. The Figma file is not reachable from this account, so the PNG export is the reference.

## Intent

The site must become the investor journey the owner designed: Market → vault → Portfolio → redemptions. It runs on the real vaults of generation 3, deployed on Base Sepolia on 2026-12-10. Today someone who deposits sees almost nothing of their position, and the redemption queue exists in the contracts but no screen explains it (I-6 and I-7 notes). Strategies (nbST) are NextBlock's differentiator and come next, as a separate project. They need new contracts.

## Decisions taken by the owner (2026-12-10)

- Approach: rework the pages that already exist. No parallel pages; no component library built first.
- Order: I-6 and I-7 (Portfolio and redemptions), then I-4 and I-5 (vault Performance and Allocation tabs), then I-1 (Market).
- The vault share is called **nbRV** in the interface, "for now". The gen3 vault's on-chain symbol stays `nbUSDC-BAL` (it cannot change).
- The style is the site's glass style, not the navy and cream of the Figma mockups. The site keeps Playfair Display for titles and Inter for text.
- Figures that only the model can produce (Wavenure) are not invented. They appear when the model is connected.

## Goals

1. **I-6 Portfolio, tab Positions:** the investor sees what they hold, what it is worth, what it has gained, how much is waiting in the redemption queue, what past premium they are owed, and how much they could borrow.
2. **I-7 Portfolio, tab Redemptions:** every request with its state; for the selected request, the vault's buffer and the queue's epoch; a request form that says what will happen before the signature; the queue rules written the way our contract actually works.
3. **Portfolio, tab Activity:** deposits, withdrawals, requests and claims of the wallet, from the subgraph.
4. **I-4 Vault, tab Performance:** share-price history, returns by period, and metrics in three groups. On-chain metrics are filled; modelled metrics wait for the model.
5. **I-5 Vault, tab Allocation:** where the capital is (lines against free capital and the buffer floor), breakdown by line of business, jurisdiction, cedant and portfolio, usage of the allocation limits, and the book of portfolios with an "expiring" flag.
6. **I-1 Market:** vault table with the columns the chain can fill, the three "how to read this market" cards, and a Strategies section with an honest empty state until the first strategy exists.
7. The nbRV label everywhere the interface shows the share.

## Non-goals

- Strategies (nbST), the syndicate screens S-1…S-6, and the strategy side of I-1, I-6 and I-7. Separate project.
- I-3 (marked "do not develop" in Figma).
- Modelled figures (EL, PML, VaR and TVaR, 1–5 ratings, accumulation graph, AI scores, settlement-time forecasts) and the ILS benchmark. They need Wavenure, or a data licence. See `WAVENURE-integrazione-2026-12-10.md` (outside the repo).
- The Statements tab (an export for accounting). Later.
- Mainnet. The "Base · Chain 8453" badge of the mockup becomes the chain the app really uses.

## Anti-goals (a failure even if it works)

- Any number on screen that is not read from the chain or the subgraph, or computed from them, or that does not say which of these it is.
- Explaining the queue as first-come-first-served with "position #4". Ours is a periodic window settled pro-rata (see Constraints).
- Breaking deposit, instant withdrawal, the queue request and claim, or the past-premium claim, which work today.
- Showing premium still owed by a cedant to an investor (owner's rule of 3 December).

## Constraints

- **Reality gate.** Every value carries one of four origin chips:
  - **ON-CHAIN**: read from a contract.
  - **INDEXED**: from the subgraph.
  - **COMPUTED**: derived by us from the first two, with the formula written in a tooltip or a note.
  - **MODELLED**: from the model; until it arrives, a panel says "Arrives with the risk model" and shows no number.
- **How the queue really works** (`RedemptionQueue`):
  - Requests go into the current epoch.
  - An epoch matures after `epochDuration` (7 days by default).
  - At settlement the free buffer is shared pro-rata across all requests of the epoch.
  - The unpaid part returns as shares and keeps earning.
  - One open request per LP (`RQ__ClaimFirst`).
  - The queue is served before others take from the buffer.
  - Exits are held while a claim against the vault awaits a decision, and stopped while the vault is paused.

  The Figma columns "Queue #" and "Payable now" become "Epoch" with its maturity, and "Estimated fill". The estimated fill is computed as the free buffer above the floor divided by the shares requested in the epoch valued at the current price, capped at 100% and labelled as an estimate.
- **Data available today:**
  - Chain reads already used by the app: `useLpPositions`, `useRedemptionQueue`, `useVaultLines`, `useVaultInfoSafe`, `useCommittedCapital`, `PastPremiumPool` reads, the lending market reads.
  - Lens hooks exist but are unused.
  - Subgraph v4 entities: `VaultDeposit`, `VaultWithdrawal`, `Epoch`, `RedemptionRequest`, `RedemptionClaim`, `LpPosition`, `NavPoint`, `Portfolio`, `Claim`, `Vault` totals.
  - `PortfolioRegistry` stores line of business, jurisdiction, structure type, coverage limit, ceded premium, expected loss (bps, set at approval), inception and expiry.
- **Missing data:**
  - A subgraph query of a wallet's own flows (`where: {owner}`) has to be added. Its entities already exist.
  - Share price history: NAV attestations (`NavPoint`) exist only once the NAV keeper runs. Until then the series is computed from deposit and withdrawal events (assets/shares at each event) and labelled COMPUTED.
  - Peril and geography as separate fields do not exist. The breakdown uses line of business and jurisdiction.
- **Style:** the glass classes of `globals.css` (`.glass`, `.glass-panel`, `.glass-tile`, `.glass-chip`, `.glass-btn*`, `.glass-note*`). There is no shared Tab, Table or Card component today; they are created in this project and reused by the next screens. Charts stay hand-drawn SVG like `VaultNavHistory` and `AllocationPie`. Recharts is installed but unused, and is not introduced.
- No emoji as icons; icons from the site's Icons8 set.
- Base Sepolia only (`chains.ts`).
- Every pull request passes the existing CI: lint, typecheck, smokes, build and e2e.

## Approaches considered

1. **Rework the existing pages (chosen).** Each screen goes online when ready; modelled figures fill in later without new pages.
2. Parallel new pages, then a switch. Safer while working, but two versions to keep aligned for weeks.
3. Component library first, then pages. Tidier, but nothing visible for a long time.

## The design, screen by screen

### Shared pieces (built with I-6, reused afterwards)
- `PageTabs`: the second-level tab bar under the hero; the selected tab lives in the URL (`?tab=`).
- `HeroStats`: the band of key figures under the title, each with its origin chip.
- `DataTable`: header, grouped rows, selected row, empty state, loading skeleton.
- `OriginChip`: ON-CHAIN, INDEXED, COMPUTED, ESTIMATE or MODELLED.
- `ModelPending`: the panel that replaces a modelled figure until the model is connected.
- SVG `LineChart` and `Donut` with legend, extracted from `VaultNavHistory` and `AllocationPie`.

### I-6 Portfolio, tab Positions (`/app/portfolio?tab=positions`)
- **Hero:**
  - total position value;
  - gain since first deposit (current value + withdrawn − deposited, from the wallet's indexed flows);
  - annualised return, only after 30 days of history and labelled COMPUTED (Modified Dietz);
  - number of vaults held;
  - value waiting in the redemption queue;
  - chips "Whitelisted" (ComplianceRegistry.canReceive) and the chain.
- **Table "Vaults held directly — nbRV shares":**
  - columns: vault (and cedant), shares, value per share (`convertToAssets` of one share), value, gain, and a Manage link to the vault page;
  - the strategies group does not appear until strategies exist;
  - the note under the table says where each column comes from.
- **Chart:** the share price of the held vaults over time, as described in Constraints, with 1M, 6M, 1Y and Max. No benchmark line: a small note says it arrives with the data licence.
- **Breakdown:** a donut by line of business, jurisdiction, cedant or vault, looking through each vault's portfolio lines and weighted by the investor's share of each vault.
- **Right rail:**
  - *Past premium owed to you*: PastPremiumPool, with its existing claim button.
  - *Redemption queue*: the open request, its state, and "View requests", which goes to the Redemptions tab.
  - *Borrow capacity*: collateral, LTV, liquidation LTV and health factor from the lending market, plus "Open Borrow". If the market has no NAV yet, it says borrowing opens once the price is published.

### Portfolio, tab Activity (`?tab=activity`)
- One list, newest first: deposits, withdrawals, queue requests, queue claims and past-premium payments of the wallet. Each row shows the date, vault, amount, shares and a link to the transaction on the explorer.

### I-7 Portfolio, tab Redemptions (`?tab=redemptions`)
- **Hero:**
  - total value;
  - pending, meaning requested and not yet paid;
  - claimable now;
  - open requests;
  - when the current epoch matures.
- **Table of requests:** request, vault, shares, estimated value, paid, epoch, estimated fill, status. Status is one of Queued, Settled – claim, Partial (part paid, the rest returned as shares) or Claimed. Selecting a row drives the two cards below.
- **Card "Vault buffer and epoch":**
  - buffer against its floor, shown as a bar of lines, free buffer and the queue's requests;
  - epoch maturity;
  - fill rate of the last settled epochs (from `Epoch`);
  - exits held or paused, with the reason, through the existing `ExitHoldNotice`.
- **Right rail, "Request redemption":**
  - vault, shares with MAX, estimated value, instant part, queued part, estimated fill at the next settlement, and the signature;
  - it reuses the logic of `RedemptionFlow` (allowance, instant redeem, request, claim), restyled.
  - **"How the queue works"**: the rules of our contract in six lines (Constraints), replacing the Figma rules.

### I-4 Vault, tab Performance (`/app/vault/[address]?tab=performance`)
- **Tabs:** Overview | Performance | Allocation | Risk | Your position.
  - Overview and Risk keep today's content.
  - "Your position" moves the position block out of Overview.
- **Chart:** share price (NAV attestations when they exist, otherwise COMPUTED from events), with the attestation points marked.
- **Returns by quarter,** computed from the series. Fees are already inside the share price.
- **Metrics in three groups:**
  - *Performance*, on-chain or computed: TVL, share price, return since inception, buffer ratio.
  - *Underwriting*, on-chain or indexed: premiums recorded, claims reserved and paid, realised loss ratio (claims paid / premiums recorded), capacity used.
  - *Risk*: `ModelPending` for EL, PML 1/250, VaR/TVaR and the 1–5 ratings. The expected loss set at approval in PortfolioRegistry can be shown, labelled "set at approval".
- **Rail:** the existing deposit and withdraw panel.

### I-5 Vault, tab Allocation (`?tab=allocation`)
- **Capital bar:** committed to lines against free capital, with the buffer floor marker.
- **Donut** with toggles line of business, jurisdiction, cedant and portfolio, with absolute values.
- **Limit usage:**
  - the largest portfolio against the per-portfolio cap, and the largest cedant against the per-cedant cap (VaultAllocator, read from the contract);
  - status Within limit, Near limit (≥ 80%) or Breach.
  - The dedicated-vault case skips the percentage caps, as the contract does.
- **Portfolio book:** name, cedant, line, jurisdiction, structure type, line amount, premium, cover dates, and an EXPIRING flag within 30 days of expiry.
- **Rail:**
  - concentration index (HHI of the lines), COMPUTED, with the formula;
  - the largest single exposures;
  - `ModelPending` for the accumulation graph.

### I-1 Market (`/app`, investor view)
- **Hero:** total TVL, number of vaults, total capacity, and the number of whitelisted LPs if it can be read cheaply; otherwise omitted.
- **Three explainer cards:** what a vault is, what a strategy is, who pays a redemption (adapted from the Figma text).
- **Segmented control** All | Vaults | Strategies, and filters (line of business, jurisdiction, status).
- **Vault table:**
  - columns: vault and cedant, line chips, portfolios, illustrative APY from the offering terms (labelled "illustrative, set by the issuer"), TVL against capacity, buffer, status (Live, or Open for curation for vaults without a syndicate);
  - grouped by status.
- **Strategies section:** an honest empty state, "The first strategies are being prepared", with one line on what they will be.

### nbRV label
- `lib/disclosure.ts` `SHARE_SYMBOL` becomes `nbRV`, and the hard-coded "nbUSDC" in the interface texts become nbRV. The recon lists the files: apply, borrow, start, faq, LpEligibilityControls, WaitlistSection and topics.
- The `/terms` page and `docs/legal` are legal texts. They are changed too, for consistency, and the commit says so, because the legal drafts already wait for counsel.

## Delivery

Three pull requests, in the agreed order. Each goes online when merged.
1. **Portfolio:** I-6, Activity, I-7, shared pieces, nbRV label, the subgraph query by owner.
2. **Vault:** I-4 and I-5.
3. **Market:** I-1.

Each is checked in a browser against the live gen3 vault, with one deposit and one queue request from a test LP wallet once the owner has done the borrow setup (deposit and whitelisting). Until then, empty states are checked.

## Corrections after the builder check (calls made by me, to be checked by the owner)

- **Subgraph extended and redeployed in PR 1.**
  - `Portfolio` gains `lineOfBusiness`, `jurisdiction`, `structureType`, `inceptionTime`, `expiryTime`, `expectedLossBps` and `cedant`.
  - `PastPremiumPool` is indexed: set-asides and payments, so past-premium payments appear in Activity.
  - Until the new version is live the app reads the same fields per portfolio from the chain.
  - The redeploy is mine (Goldsky CLI, as for v4); the owner only changes `NEXT_PUBLIC_PROTOCOL_SUBGRAPH_URL`.
- **One vault, one queue for now.** The subgraph's queue entities carry no vault, and the app knows one queue and one lending market, both from environment variables, because gen3 has one vault. Redemptions and the lending rail are built for that case, with the vault taken from `queue.vault()`, so adding queues later means mapping vault to queue, not redesigning.
- **Estimated fill.** `maxWithdraw(queue)` divided by the value of the shares requested in the current epoch, capped at 100%, labelled ESTIMATE. The vault does not expose its free buffer directly.
- **Health factor** is COMPUTED: (collateral value × liquidation LTV) / borrowed. The inputs are `collateralOf` and `borrowAssetsOf`, the collateral price from `oracle.tryPriceCollateralUSDC`, and `liqLtvBps`. `isHealthy` is shown as ON-CHAIN beside it. Without a price, the rail says borrowing opens once the price is published.
- **Past premium owed** is the sum of `owedTo(id, holder)` over `setAsideCount()` (ON-CHAIN). It falls back to the subgraph when the count grows large.
- **Limit status** is measured against the stricter of the percentage caps (`maxPortfolioConcentrationBps`, `maxCedantConcentrationBps` against `investableBase`) and the absolute caps (`maxPortfolioExposure`, `maxCedantExposure`, when set). Breach comes from `isInPassiveBreach`; Near limit means ≥ 80%.
- **A "Partial" request** counts once. The returned shares are in the wallet balance and are not added again in the hero.
- **The COMPUTED price series** has flat stretches between events: it says so. Its last point is today's `convertToAssets`.
- **Gain since first deposit** counts queue payments as withdrawn and shares escrowed in the queue as current value.
- **Whitelisted LPs** in the Market hero come from `ComplianceAccount` (`whitelisted: true`).
- **Illustrative APY** comes from `target_apy_min_bps`/`target_apy_max_bps` of the offering terms; a vault without terms shows a dash.

## Checks against the Base documentation (base-docs MCP) and the skills-nextblock rules

**Base documentation (docs.base.org):**
- **Batched calls (EIP-5792).** With a batch-capable wallet (Base Account, Coinbase Smart Wallet), approve plus action can go out as one wallet request; otherwise the calls are sent one after the other, in order (page sdks/base-earn/execute-calls). Applied to the redemption request (`approve` of the queue, then `requestRedemption`) and to deposit (`approve`, then `deposit`). The app checks what the wallet can do (`useCapabilities`) and falls back to two signatures. `baseAccount` is already in `wagmi.ts`.
- **Denim (200 ms blocks, live on Sepolia since 2026-10-21).** The app uses neither Flashblocks nor the `pending` block tag, so nothing needs migrating (upgrades/denim/migrate-from-flashblocks). Timestamps stay in seconds.
- **Public endpoints are rate-limited** (get-started/connect-to-base). The new screens read many values per vault and per portfolio, so they must batch reads (`useReadContracts`, multicall) and must not poll more than every 30 s. The server already uses a dedicated RPC with a public fallback.
- **Explorer:** links to transactions in Activity go to sepolia.basescan.org, which is the explorer for Base Sepolia.
- **Test USDC** comes from the Circle faucet (get-started/get-funds), which the deposit panel already links to.
- **Builder Code (ERC-8021): not in this project.** NextBlock has no Builder Code, and the skill forbids creating one without the owner's confirmation. When one exists, the suffix goes on every write, because wagmi does not apply it from `createConfig` (specifications/builder-codes/for-app-developers).

**skills-nextblock rules:**
- **Asynchronous states.** A transaction receipt does not mean the operation is done. After a request, the screen shows the state read back from the chain or the subgraph: Queued, Partial, Claimable, Settled, Claimed. A reverted transaction is shown as refused (`useTxOutcome`).
- **Compliance in view.**
  - The Portfolio hero shows whether the wallet is whitelisted and when its KYC expires (`kycExpiry`), with a warning within 30 days of expiry.
  - A wallet that is not eligible gets a clear state with the path to Apply and verification, not empty tables.
  - A transfer or redemption the registry would refuse is explained before the signature.
- **Institutional figures.** The Performance tab adds unearned premium (UPR) and claim reserves, read from `getVaultAccounting`. The Allocation tab shows cover dates (maturity), capacity, and the liquidity buffer against its floor.
- **Wording.** Plain institutional language, no retail or gamified tone. The terms are those of the protocol: Institutional LP, Cedant, Underwriting Curator.
- **Rule of 3 December.** Premium still owed and offsets on claims never appear on investor screens.

## Left to the builder

Exact spacing and responsive behaviour within the glass style; tooltip wording; skeleton shapes; the Modified Dietz implementation details; the order of columns on narrow screens (horizontal scroll with a fade, as the mobile fixes of December already do).

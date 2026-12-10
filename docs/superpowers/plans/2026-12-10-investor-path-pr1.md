# Investor path, PR 1 (Portfolio, Activity, Redemptions) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild `/app/portfolio` into the owner's I-6 and I-7 screens with an Activity tab, on the real gen3 vault, in the site's glass style. Every figure carries its origin.

**Architecture:**
- **Pure figure logic** lives in `app/src/lib/portfolio/`. It is tested by node smoke scripts, the existing CI pattern.
- **Hooks** combine chain reads (wagmi `useReadContracts`, batched) with the subgraph (`queryProtocolSubgraph`).
- **Shared presentation pieces** live in `app/src/components/ui/`, for reuse by PR 2 and PR 3.
- **The subgraph** gains portfolio descriptors and the PastPremiumPool, and is redeployed as v5.

**Tech Stack:** Next.js 16 (app router, client components), wagmi 2 and viem 2, The Graph (AssemblyScript) on Goldsky, Tailwind 4 plus the glass classes of `app/src/app/globals.css`, node `--experimental-strip-types` smokes.

**Spec:** `docs/superpowers/specs/2026-12-10-investor-path-design.md`

## Global Constraints

- **Origins.** Every displayed figure has an origin: ON-CHAIN, INDEXED, COMPUTED, ESTIMATE or MODELLED. MODELLED shows no number until the model is connected.
- **Share name.** The share is labelled `nbRV` in the interface (`SHARE_SYMBOL`). The on-chain symbol is read as it is.
- **No invented data.** No hard-coded or demo numbers, and no `setTimeout` fake states (skills-nextblock reality gate).
- **Copy.** English, institutional tone, protocol terms (Institutional LP, Cedant, Underwriting Curator). No emoji as icons.
- **Network.** Base Sepolia only. Explorer links go to `https://sepolia.basescan.org/tx/<hash>`.
- **Reads.** Chain reads are batched in `useReadContracts`, and nothing refetches more often than every 30 s.
- **Async results.** A transaction result is judged by `useTxOutcome`. After a write, the screen shows the state read back.
- **Investor screens** never show premium owed by a cedant or claim offsets.
- **Commits** carry no AI attribution and no Co-Authored-By trailer (owner's rule). The author is the owner's git identity.
- **CI** must stay green: lint, typecheck, smokes, build and e2e.

## Review Focus

- A wallet with no position and no history must show clear empty states (no NaN, no "$0.00 gain"). Pinned by a smoke in Task 1 and a check in Task 7.
- A wallet that is not whitelisted must see the Apply path, not a broken table (Task 6, Task 7).
- The subgraph being stale or down must show "Indexer unavailable" on Activity and on the gain figure, while chain-read figures still render (Task 3, Task 8).
- The lending market having no NAV price (`tryPriceCollateralUSDC` fails) must show "Borrowing opens once the price is published", never a health factor of 0 or Infinity (Task 1 smoke).
- A partial queue settlement must count returned shares only once, in the wallet balance, and paid assets as withdrawn (Task 1 smoke).

---

### Task 1: Figure logic (pure) and its smoke

**Files:**
- Create: `app/src/lib/portfolio/figures.ts`
- Create: `app/scripts/portfolio-figures-smoke.ts`
- Modify: `.github/workflows/ci.yml` (add the smoke after `linked-wallet-smoke.ts`)

**Interfaces:**
- Produces:
  - `type Flow = { kind: 'deposit'|'withdraw'|'queuePaid'|'pastPremium'; assets: bigint; timestamp: number }`
  - `gainSinceFirstDeposit(flows: Flow[], currentValue: bigint): { gain: bigint; deposited: bigint; returned: bigint } | null`: null when there are no deposits; `returned` = withdraw + queuePaid + pastPremium.
  - `annualisedReturn(flows: Flow[], currentValue: bigint, now: number): number | null`: Modified Dietz, annualised; null when there is less than 30 days since the first deposit or no deposits.
  - `healthFactor(collateralValueUsdc: bigint | null, borrowed: bigint, liqLtvBps: bigint): { kind: 'noPrice' } | { kind: 'noDebt' } | { kind: 'value'; hf: number }`
  - `estimatedFill(freeAssets: bigint, requestedShares: bigint, assetsPerShare: bigint, shareUnit: bigint): number | null`: the fraction 0..1, capped at 1; null when nothing is requested.
  - `requestStatus(r: { settled: boolean; claimed: boolean; sharesRequested: bigint; sharesReturned: bigint }): 'Queued' | 'Claimable' | 'Partial' | 'Claimed'`. Partial means claimed with sharesReturned > 0.
  - `kycNotice(expiry: number, now: number): 'expired' | 'soon' | 'ok' | 'none'`: none when expiry = 0; soon within 30 days.
  - `sharePriceSeries(events: { timestamp: number; assets: bigint; shares: bigint }[], now: number, currentPrice: bigint, shareUnit: bigint): { t: number; price: number }[]`: one point per event (assets/shares), plus a final point at `now` with `currentPrice`; sorted by time.

- [ ] **Step 1: Write the failing smoke.** Use `node:assert/strict`, with USDC helper `U(n)=BigInt(n)*1_000_000n`. The assertions:
  - no flows: `gainSinceFirstDeposit([], 0n) === null`, `annualisedReturn([],0n,now) === null`;
  - deposit 100, queuePaid 40, value 70: gain = 10, deposited 100, returned 40;
  - deposit 100 at day 0, value 110 at day 20: annualisedReturn null (< 30 days);
  - deposit 100 at day 0, value 110 at day 365: annualisedReturn ≈ 0.10 (abs diff < 0.001);
  - healthFactor(null, U(10), 8000n) gives kind noPrice; healthFactor(U(100), 0n, 8000n) gives noDebt; healthFactor(U(100), U(40), 8000n) gives hf 2.0;
  - estimatedFill(U(50), 100n*10n**6n, 1_000_000n, 10n**6n) = 0.5; with free U(500), 1; with requested 0n, null;
  - requestStatus: settled false gives Queued; settled true and not claimed gives Claimable; claimed with sharesReturned 5n gives Partial; claimed with 0n gives Claimed;
  - kycNotice(0, now) gives none; now+10 days gives soon; now−1 gives expired; now+60 days gives ok;
  - sharePriceSeries with two events and the final point: length 3, last price = currentPrice/shareUnit, ascending t.
- [ ] **Step 2:** Run `node --experimental-strip-types app/scripts/portfolio-figures-smoke.ts`. Expected: fails (module not found).
- [ ] **Step 3: Implement `figures.ts`.** Relative imports only. Modified Dietz: R = (V_end − Σ inflows + Σ outflows) / (Σ inflows weighted by time remaining / total period); annualise as (1+R)^(365d/period) − 1.
- [ ] **Step 4:** Run the smoke. Expected: `portfolio-figures smoke: all checks passed`.
- [ ] **Step 5:** Commit `feat(portfolio): figure logic for positions, queue and borrow capacity`.

### Task 2: Subgraph v5 (portfolio descriptors and the PastPremiumPool)

**Files:**
- Modify: `indexer/schema.graphql`:
  - `Portfolio` gains `lineOfBusiness: String`, `jurisdiction: String` and `name: String`;
  - new entities `PastPremiumSetAside` (id, portfolioId, vault, amount, timestamp, txHash) and `PastPremiumPayment` (id txHash-logIndex, setAsideId, holder, amount, timestamp, txHash).
- Modify: `indexer/src/portfolio-registry.ts`: in `handlePortfolioSubmitted`, read `getPortfolio(id)` with a `try_` call and store name, lineOfBusiness and jurisdiction.
- Create: `indexer/src/past-premium-pool.ts`, with handlers for `PremiumSetAside` and `PastPremiumPaid` (exact event signature from `contracts/src/PastPremiumPool.sol:94-98`).
- Modify: `indexer/subgraph.yaml`: a PastPremiumPool source at `0xea9C9a68234A78D1B141e07ced1147116AB2A2D7`, startBlock 69977444, ABI from `contracts/out`.
- Modify: `indexer/scripts/extract-abis.mjs`: add PastPremiumPool to the ABI list.
- Modify: `indexer/package.json`: deploy target `nextblock-protocol/v5`.

- [ ] **Step 1:** `node indexer/scripts/extract-abis.mjs`, then `--check`. Expected: `ok -- 17 ABIs`.
- [ ] **Step 2:** `cd indexer && npx graph codegen && npx graph build`. Expected: `Build completed`.
- [ ] **Step 3:** `goldsky subgraph deploy nextblock-protocol/v5 --path .`, then wait for sync. The query `{_meta{block{number} hasIndexingErrors} portfolios{id lineOfBusiness}}` must return `hasIndexingErrors:false`.
- [ ] **Step 4:** Commit `feat(indexer): portfolio descriptors and past premium pool (v5)`. The owner switches `NEXT_PUBLIC_PROTOCOL_SUBGRAPH_URL` and the GitHub variable `PROTOCOL_SUBGRAPH_URL` to v5 before the PR is merged.

### Task 3: Wallet activity query and parser

**Files:**
- Modify: `app/src/lib/protocol-subgraph/queries.ts`: add `WALLET_ACTIVITY_QUERY` with variable `$owner: Bytes!`, `$lp: String!` (lowercase address). It selects:
  - `vaultDeposits(where:{owner:$owner})` and `vaultWithdrawals(where:{owner:$owner})`: vault id, assets, shares, timestamp, txHash;
  - `redemptionRequests(where:{lp:$lp})`: epoch {epochId settled ratioBps}, shares, timestamp, txHash;
  - `redemptionClaims(where:{lp:$lp})`: epoch {epochId}, assetsPaid, sharesReturned, timestamp, txHash;
  - `pastPremiumPayments(where:{holder:$owner})`.

  Each list is `first: 1000, orderBy: timestamp, orderDirection: desc`.
- Modify: `app/src/lib/protocol-subgraph/entities.ts`: `parseWalletActivity(raw: unknown): WalletActivity`, where `WalletActivity = { items: ActivityItem[]; flows: Flow[] }` and `ActivityItem = { kind: 'deposit'|'withdraw'|'request'|'claim'|'pastPremium'; vault?: string; assets?: bigint; shares?: bigint; epochId?: bigint; timestamp: number; txHash: string }`, sorted by timestamp descending. Flows follow Task 1's `Flow` (claims become queuePaid). Malformed rows are dropped, never zeroed.
- Create: `app/scripts/wallet-activity-smoke.ts` (added to CI), with a fixture JSON inline.
  - Assert: ordering; that a claim of assetsPaid 40 becomes a flow `queuePaid` 40; that a row with a non-numeric `assets` is dropped; that an empty response gives empty lists.

- [ ] Step 1: write the smoke. Step 2: it fails. Step 3: implement. Step 4: it passes. Step 5: commit `feat(portfolio): wallet activity from the subgraph`.

### Task 4: Shared presentation pieces

**Files (create):** `app/src/components/ui/` with:
- `OriginChip.tsx`: `({ origin: 'ON-CHAIN'|'INDEXED'|'COMPUTED'|'ESTIMATE'|'MODELLED', title?: string })`; a glass chip with `title` as the tooltip.
- `PageTabs.tsx`: `({ tabs: {id:string; label:string}[]; param?: string })`. It reads and writes `?tab=` with `useSearchParams` and `router.replace`. The default is the first tab.
- `HeroStats.tsx`: `({ items: { label:string; value:ReactNode; origin:Origin; note?:string }[] })`.
- `DataTable.tsx`: `<T>({ columns: {key:string; header:string; align?:'left'|'right'; render:(row:T)=>ReactNode}[]; groups: {title?:string; rows:T[]}[]; rowKey:(row:T)=>string; selectedKey?:string; onSelect?:(row:T)=>void; empty:ReactNode; loading?:boolean })`. Narrow screens scroll horizontally with an edge fade, as the existing table pattern under `.app-backdrop` does.
- `ModelPending.tsx`: `({ what: string })`, which reads "Arrives with the risk model" and shows no number.
- `LineChart.tsx`: `({ series: {label:string; points:{t:number; v:number}[]; dashed?:boolean}[]; ranges?: ('1M'|'6M'|'1Y'|'Max')[] })`. SVG, extracted from `components/transparency/VaultNavHistory.tsx`, which then uses it.
- `Donut.tsx`: `({ slices: {label:string; value:bigint}[]; format:(v:bigint)=>string })`. Extracted from `components/transparency/AllocationPie.tsx`, which then uses it.

- [ ] Implement. Check with `npm run ci:frontend:typecheck` and the lint on these files, and confirm the Transparency page still renders through `npm run build`. Commit `feat(ui): shared tabs, tables, origin chips and charts`.

### Task 5: nbRV label

**Files:**
- `app/src/lib/disclosure.ts:11`: `SHARE_SYMBOL = 'nbRV'`. Update `SHARE_NAME` to "NextBlock Reinsurance Vault share".
- Hard-coded interface text: `app/src/app/app/apply/page.tsx`, `app/src/app/app/borrow/page.tsx`, `app/src/app/app/start/page.tsx`, `app/src/app/faq/page.tsx`, `app/src/app/terms/page.tsx`, `app/src/components/admin/LpEligibilityControls.tsx`, `app/src/components/landing/WaitlistSection.tsx`, `app/src/lib/site/topics.ts`.
- Legal drafts: `docs/legal/*.md`.
- Smokes asserting "nbUSDC" (`grep -rn nbUSDC app/scripts`).

- [ ] Replace. Then `grep -rn "nbUSDC" app/src docs/legal --include=*.ts --include=*.tsx --include=*.md` may only match code comments and the on-chain symbol note. Run all smokes. Commit `chore(copy): the vault share is called nbRV`. The message states that the legal drafts changed too and await counsel.

### Task 6: Portfolio data hooks

**Files (create)** in `app/src/hooks/`:
- `useWalletActivity.ts`: `() => { state: 'loading'|'ready'|'unavailable'; activity: WalletActivity; stale: boolean }`. Uses `queryProtocolSubgraph(WALLET_ACTIVITY_QUERY)` through react-query, with `staleTime` 30 s.
- `useComplianceStatus.ts`: `() => { canReceive: boolean|null; kycExpiry: number; notice: ReturnType<typeof kycNotice> }`. Reads `ComplianceRegistry.canReceive` and `kycExpiry` from the address book.
- `useBorrowCapacity.ts`: `() => { available: boolean; collateralShares: bigint; borrowed: bigint; liqLtvBps: bigint; lltvBps: bigint; collateralValue: bigint|null; isHealthy: boolean|null; hf: ReturnType<typeof healthFactor> }`. Reads the market (`getLendingMarketAddress`), `oracle()` and `NavShareOracle.tryPriceCollateralUSDC(collateral)`. Add the two views to `LENDING_MARKET_ABI` and a minimal `NAV_SHARE_ORACLE_ABI` in `config/lending.ts`.
- `usePortfolioSummary.ts`: combines `useLpPositions`, `useRedemptionQueue`, `useWalletActivity` and the vault's `convertToAssets(shareUnit)`. It returns `{ totalValue, escrowedValue, gain, annualised, vaultsHeld, pendingRequest }` using Task 1's functions. The gain is null while the activity is not ready.

- [ ] Implement. Typecheck. Commit `feat(portfolio): hooks for summary, activity, compliance and borrow capacity`.

### Task 7: Positions tab (I-6)

**Files:**
- Modify: `app/src/app/app/portfolio/page.tsx`. The hero (title "Your positions", HeroStats, compliance chips) and `PageTabs` (Positions, Activity, Redemptions) wrap the three tab components.
- Create: `app/src/components/portfolio/PositionsTab.tsx`:
  - the table "Vaults held directly — nbRV shares", with columns Vault, Shares, Value per share, Value, Gain and Manage (link `/app/vault/[address]`);
  - the chart (`sharePriceSeries` from the vault's deposits and withdrawals, plus the current price) with a note on the missing benchmark;
  - the Donut look-through by line of business, jurisdiction, cedant or vault, weighted by the wallet's share of each vault's lines (`useVaultLines` plus subgraph portfolio descriptors);
  - the rail: `PastPremiumPanel` (restyled), a queue card (from `usePortfolioSummary.pendingRequest`, with a link `?tab=redemptions`) and a borrow card (from `useBorrowCapacity`, with a link `/app/borrow`).
- Remove: `PositionRow.tsx` once nothing imports it.
- Not connected: the existing connect prompt. Not eligible (`canReceive === false`): a glass note with links to `/app/apply` and verification. KYC expiring: a warning note with the date.

- [ ] Build. Check in the browser on `npm run dev`, with an empty wallet and with the address that holds shares after the owner's seed (or a read-only address that holds shares). Commit `feat(portfolio): positions tab (I-6)`.

### Task 8: Activity tab

**Files:** create `app/src/components/portfolio/ActivityTab.tsx`. It shows a `DataTable` of `activity.items` with columns Date, Type, Vault, Amount, Shares and Transaction (a basescan link). The empty state reads "No activity yet". When `state === 'unavailable'` it shows a glass-note-warn "The indexer is not answering; chain figures above are still current".

- [ ] Build and check in the browser. Commit `feat(portfolio): activity tab`.

### Task 9: Redemptions tab (I-7) and batched request

**Files:**
- Create: `app/src/components/portfolio/RedemptionsTab.tsx`:
  - hero figures inside the tab (pending, claimable now, open requests, current epoch matures at);
  - a requests table built from `activity.items` (requests joined to claims by epochId) plus `useRedemptionQueue` for the open epoch, with status from `requestStatus` and the selected row driving the card;
  - the "Vault buffer and epoch" card: a bar of lines, free (`maxWithdraw(queue)`) and requested; maturity; fill of the last five settled epochs (subgraph `Epoch.ratioBps`); `ExitHoldNotice`;
  - the rail: the `RedemptionFlow` logic restyled, showing estimated value, the instant part, the queued part and the estimated fill (ESTIMATE);
  - "How the queue works" with these six lines verbatim:
    1. "Requests made during an epoch wait together until it matures (every 7 days)."
    2. "At settlement the free buffer is shared pro-rata across all requests of the epoch."
    3. "What cannot be paid returns to you as shares and keeps earning."
    4. "One request is open at a time: collect a settled one before making another."
    5. "The queue is served before anyone else draws on the buffer."
    6. "Exits pause while a claim against the vault awaits its decision, or while the vault is paused."
- Modify: `app/src/components/portfolio/RedemptionFlow.tsx`. When `useCapabilities` reports atomic batch support for the chain, approve and request go out through `useSendCalls` (two calls, the same calldata as today). Otherwise the current two-step flow stays. The status is read back from the queue after confirmation.
- Remove: `components/redemption/RedemptionPanel.tsx` (unused) and `components/redemption/RedemptionHistory.tsx`, which the tab replaces.

- [ ] Build. In the browser, check the empty state and, after the owner's seed, one request with an Institutional LP test wallet. Commit `feat(portfolio): redemptions tab (I-7) with one-signature requests where the wallet supports it`.

### Task 10: Whole-branch verification

- [ ] `npm run ci:frontend:lint`, `npm run ci:frontend:typecheck`, every smoke listed in `ci.yml`, `npm --prefix app run build`, and `npm run ci:frontend:e2e` (the investor-read-path spec still passes). Paste the outputs.
- [ ] Push `feat/investor-path`. The owner sets the subgraph URL to v5, then opens the PR.

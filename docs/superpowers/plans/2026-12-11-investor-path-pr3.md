# Investor path, PR 3 (Market I-1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (chosen by the owner: inline). Steps use checkbox (`- [ ]`) syntax.

**Goal:** `/app` (investor view) becomes the I-1 Market of the owner's Figma set, on the real gen3 vaults: hero figures, a segmented control All | Vaults | Strategies with filters, a vault table grouped by status, the three "how to read this market" cards and an honest empty state for strategies.

**Architecture:**
- **Pure logic** in `app/src/lib/market/figures.ts`, tested by `app/scripts/market-figures-smoke.ts` in CI.
- **One batched hook** `useMarketVaults` reads every vault at once (the table needs all rows to filter and group); `useWhitelistedCount` reads the subgraph.
- **Components** in `app/src/components/market/`. `VaultTable` and `VaultRow` are replaced by `MarketTable` in every role view of `/app`.

**Tech Stack:** Next.js 16, wagmi 2 and viem 2, the subgraph v5, node strip-types smokes.

**Spec:** `docs/superpowers/specs/2026-12-10-investor-path-design.md`, section I-1, plus the Figma crop A_00 (I-1) and its note A_01.

## Global Constraints

The same as PR 1 and PR 2: every figure has an origin; no invented data; `SHARE_SYMBOL` is nbRV; English, institutional tone; Base Sepolia only; reads batched, refreshed no faster than every 30 s; no AI attribution in commits; investor screens never show premium owed by a cedant. The e2e rule stays: no "illustrative" or "not published" text on `/app` unless a curator has published terms.

## Review Focus

- **A vault whose reads fail** stays in the table as "Not read", never as $0, and is not summed into the hero (smoke: `marketTotals` partial).
- **An uncapped vault** (depositCap 0) shows "No cap", and the hero capacity says how many vaults are uncapped instead of summing 0 (smoke).
- **A vault with no assets** shows buffer "—", not NaN% (smoke: `freeBufferShare`).
- **Filters that match nothing** show "No vault matches these filters" with a Clear action, not an empty table.
- **The subgraph down**: the whitelisted-LP figure is omitted, the rest of the page works.

---

### Task 1: Market figure logic (pure) and smoke

**Files:** create `app/src/lib/market/figures.ts`, `app/scripts/market-figures-smoke.ts`; add the smoke to `.github/workflows/ci.yml`.

**Produces:**
- `type MarketStatus = 'live' | 'curation' | 'paused' | 'unknown'`
- `vaultStatus({ paused: boolean | null; awaitingCuration: boolean | null }): MarketStatus`: paused wins; null paused → unknown; awaiting → curation; else live.
- `interface MarketRow { address; name; status; tvl: bigint | null; cap: bigint | null; freeBuffer: bigint | null; bufferBps: bigint | null; lines: string[]; jurisdictions: string[]; portfolios: number | null; manager; dedicatedCedant }`
- `marketTotals(rows): { tvl: bigint | null; read: number; total: number; capacityOpen: bigint | null; uncapped: number; live: number }`: sums only rows read; capacityOpen = Σ max(cap − tvl, 0) over capped rows; null when no row is read.
- `capUsage(tvl, cap): number | null`: null when cap is 0 or either is null.
- `freeBufferShare(free, tvl): number | null`: null when tvl is 0 or null.
- `filterOptions(rows): { lines: string[]; jurisdictions: string[] }`: sorted, unique, empty strings dropped.
- `filterMarket(rows, f: { line?: string; jurisdiction?: string; status?: MarketStatus })`
- `groupByStatus(rows): { status: MarketStatus; rows: MarketRow[] }[]`: order live, curation, paused, unknown; empty groups dropped.
- `whitelistedLabel(count: number, cap: number): string`: "1000+" when count reaches cap.

- [ ] Write the smoke (assertions on every function above, including the Review Focus cases); run it: FAIL (module missing).
- [ ] Implement; run: PASS. Add to CI. Commit.

### Task 2: Hooks

**Files:** create `app/src/hooks/useMarketVaults.ts`, `app/src/hooks/useWhitelistedCount.ts`; add `WHITELISTED_QUERY` to `lib/protocol-subgraph/queries.ts`.

- `useMarketVaults(addresses): { rows: MarketRow[]; isLoading: boolean }`: per vault `getVaultInfo`, `getVaultAccounting`, `isAwaitingCuration`, `dedicatedCedant`, `complianceRegistry`, `getAllocatedPortfolios`; then `vaultPaused(vault)` on the registry and `portfolioAllocation` for the allocated ids; lines and jurisdictions from `useAllPortfolios` for the ids with a line &gt; 0. 30 s refresh.
- `useWhitelistedCount(): { count: number | null }`: `complianceAccounts(first: 1000, where: {whitelisted: true, blocked: false}) { id }`; null without the subgraph.
- [ ] tsc clean. Commit with Task 3.

### Task 3: Market components and page

**Files:** create `components/market/MarketTable.tsx`, `MarketControls.tsx` (segmented control and filters), `MarketCards.tsx` (three cards), `StrategiesEmpty.tsx`; modify `app/src/app/app/page.tsx`; delete `components/vault/VaultTable.tsx` and `VaultRow.tsx`.

- Hero: Vaults live, Vault TVL, Capacity open, Whitelisted LPs (omitted when null); a chip "TVL and capacity are on-chain".
- Table columns: Vault (name; syndicate name or "No syndicate yet"; dedicated cedant), Line · Geo chips, Portfolios, Illustr. APY (only when a curator published terms), TVL / Capacity, Free buffer (with floor), Status. Group headers per status. Footer note on sources.
- Cards: Vault (what it is, paid back by its buffer then the queue), Strategy (basket of vaults, being prepared), How they relate (look-through; no figures until a strategy exists).
- Segmented: All shows vaults then strategies; Vaults only the table; Strategies only the empty state. Selection in the URL (?view=).
- [ ] lint, tsc, all smokes, build, e2e (update the hero text check if the title changes). Commit.

### Task 4: Browser check and final review
- [ ] Screenshot `/app` disconnected; no page errors. Final whole-branch review; fixes with RED→GREEN.

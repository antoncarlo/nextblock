# Investor path, PR 2 (vault Performance and Allocation tabs) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (chosen by the owner: inline). Steps use checkbox (`- [ ]`) syntax.

**Goal:** The vault page `/app/vault/[address]` gets the I-4 (Performance) and I-5 (Allocation) tabs of the owner's Figma set, plus a "Your position" tab. Data comes from the gen3 vault; modelled figures wait for Wavenure.

**Architecture:**
- **Pure figure logic** goes in `app/src/lib/vault/metrics.ts`, tested by `app/scripts/vault-metrics-smoke.ts` in CI.
- **Tabs** use `PageTabs` (?tab=). Overview and Risk keep today's content.
- **New components** go in `app/src/components/vault/`. They reuse `components/ui/*`, `useVaultLines`, `useVaultPriceSeries` and `lookThrough` from PR 1.

**Tech Stack:** Next.js 16, wagmi 2 and viem 2, the subgraph v5, node strip-types smokes.

**Spec:** `docs/superpowers/specs/2026-12-10-investor-path-design.md`, sections I-4 and I-5, plus the corrections and the Base and skill checks.

## Global Constraints

The same as PR 1 (`docs/superpowers/plans/2026-12-10-investor-path-pr1.md`):
- every figure has an origin, and MODELLED shows no number;
- no invented data;
- `SHARE_SYMBOL` is nbRV;
- English, institutional tone;
- Base Sepolia only;
- reads are batched and refresh no faster than every 30 s;
- no AI attribution in commits;
- investor screens never show premium owed by a cedant.

## Review Focus

- **A vault with no assets or no lines** (the gen3 vault today) shows empty states, not NaN or 0% figures. Task 1 smoke and Task 3.
- **A dedicated vault** is not judged against the percentage concentration caps, which the contract skips for it. Only the absolute caps apply (Task 1 smoke: `limitUsage` with `dedicated`).
- **Realised loss ratio with no premium recorded** is "—", never Infinity (Task 1 smoke).
- **A portfolio with expiry 0, or already expired,** is never flagged as expiring (Task 1 smoke).
- **Quarterly returns from fewer than two points in a quarter** are left empty, not shown as 0% (Task 1 smoke).

---

### Task 1: Vault figure logic (pure) and smoke

**Files:** create `app/src/lib/vault/metrics.ts` and `app/scripts/vault-metrics-smoke.ts`; add the smoke to `.github/workflows/ci.yml`.

**Produces:**
- `lossRatio(claimsPaid: bigint, premiums: bigint): number | null`: null when premiums is 0.
- `returnSince(points: {t:number; v:number}[]): number | null`: last over first, minus 1; null with fewer than 2 points or a first value ≤ 0.
- `returnsByQuarter(points): { label: string; r: number }[]`: label like "Q4 26"; r from the first to the last point of each quarter, chained to the previous quarter's last point. Quarters with fewer than 2 points in reach are skipped.
- `hhi(values: bigint[]): number | null`: Σ share²; null when the sum is 0.
- `isExpiring(expiry: bigint, now: bigint, windowDays = 30): boolean`: false when expiry is 0, already past, or beyond the window.
- `limitUsage(input: { used: bigint; base: bigint; pctCapBps: bigint; absCap: bigint; dedicated: boolean; breach: boolean }): { limit: bigint | null; ratio: number | null; status: 'within' | 'near' | 'breach' | 'none' }`:
  - the limit is the stricter of base × pct / 10000 (ignored when `dedicated`) and absCap (ignored when 0);
  - near means ≥ 0.8;
  - breach means `breach === true` or ratio > 1;
  - none means no cap applies.
- `weightedExpectedLossBps(lines: { line: bigint; expectedLossBps: number }[]): number | null`: weighted by line; null with no line.

- [ ] Write the smoke with these assertions:
  - `lossRatio(0n,0n)===null`; `lossRatio(U(3),U(10))===0.3`;
  - `returnSince([{1,1},{2,1.1}])` ≈ 0.1, and null for one point;
  - `returnsByQuarter` over points spanning 2 quarters gives 2 entries with the right sign; a quarter with a single isolated point and no previous point is skipped;
  - `hhi([U(1),U(1)])===0.5`, `hhi([])===null`;
  - `isExpiring`: 0 gives false, past gives false, 10 days gives true, 40 days gives false;
  - `limitUsage`:
    - base 1000 and pct 4000 with absCap 0, used 360, gives status near and limit 400;
    - the same with absCap 300 gives limit 300, ratio 1.2, breach;
    - dedicated with absCap 0 gives none;
    - `breach:true` forces breach;
  - `weightedExpectedLossBps([{line U(100), el 400},{line U(300), el 800}])===700`; with `[]`, null.
- [ ] Run it and see it fail (module missing), implement, and see it pass. Commit `feat(vault): figure logic for performance and allocation`.

### Task 2: Vault reads hook

**File:** create `app/src/hooks/useVaultFigures.ts`.

`useVaultFigures(vault)` returns:
- `accounting` (from `getVaultAccounting`: balance, unearnedPremiums, pendingClaims, portfolioAllocated, availableBuffer, capacity, cap), `totalAssets`, `totalSupply`, `decimals`, `price` (convertToAssets of one share) and `bufferRatioBps`;
- `dedicatedCedant` (ZERO when shared);
- the allocator caps: `maxPortfolioConcentrationBps`, `maxCedantConcentrationBps`, `maxPortfolioExposure`, `maxCedantExposure` and `investableBase(vault)`;
- the subgraph `Vault` totals (`premiumsRecorded`, `claimsPaid`, `claimsReserved`) and the NAV attestations (`NAV_SERIES_QUERY`) for markers.

Everything is batched; it returns `null` fields while unknown. Commit.

### Task 3: Performance tab (I-4)

**File:** create `app/src/components/vault/PerformanceTab.tsx`:
- **Chart:** `LineChart` with `useVaultPriceSeries`, ranges 1M/6M/1Y/Max, and the count of on-chain NAV attestations under it.
- **"Returns by quarter":** a bar list from `returnsByQuarter`, COMPUTED.
- **Metrics table in three groups:**
  - *Performance*: TVL, value per share, return since inception (COMPUTED), buffer ratio (ON-CHAIN).
  - *Underwriting*: premiums recorded, claims paid, claims reserved, realised loss ratio (COMPUTED), unearned premium (UPR) and pending claims (ON-CHAIN), capacity used (portfolioAllocated / (portfolioAllocated + capacity)).
  - *Risk*: weighted expected loss set at approval (ON-CHAIN, labelled "set at approval"), then `ModelPending` for "PML 1/250 · VaR/TVaR 99% · ratings 1–5".
- **No benchmark column:** a note says it arrives with the data licence.

Commit.

### Task 4: Allocation tab (I-5)

**File:** create `app/src/components/vault/AllocationTab.tsx`:
- **Capital bar:** committed (portfolioAllocated + pendingClaims) against the free buffer, with a marker at `bufferRatioBps` of totalAssets.
- **Donut:** `lookThrough([{ vault: name, shares: totalSupply, totalSupply, lines }], dim)` with the toggles line, jurisdiction and cedant.
- **Limit usage:**
  - largest portfolio line against the portfolio caps;
  - largest cedant total against the cedant caps;
  - `breach` from `isInPassiveBreach(vault, id)` of that portfolio;
  - the status chip.
- **Portfolio book:** `DataTable` with name, cedant (short address), line, jurisdiction, structure, line amount, premium (`portfolioPremium`), cover dates, and the EXPIRING chip. Filter chips All and Expiring 30d.
- **Rail:** concentration index (HHI of lines and of cedants, COMPUTED, with formula title), the top 3 exposures, and `ModelPending` "Risk accumulation graph".

Commit.

### Task 5: Page tabs and "Your position"

**File:** modify `app/src/app/app/vault/[address]/page.tsx`:
- replace the inline tabs with `PageTabs` (Overview, Performance, Allocation, Risk, Your position), wrapped in `Suspense`;
- the Overview keeps the current content minus the position block;
- "Your position" holds the existing position block plus a link to `/app/portfolio`.

Update the e2e if it relies on the old tab buttons. Commit.

### Task 6: Verification

Run lint (0 errors), tsc, all CI smokes, build and e2e. Then push `feat/vault-tabs`.

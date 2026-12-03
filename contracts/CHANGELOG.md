# NextBlock Protocol — Changelog

All notable contract/ABI changes and security-relevant decisions.
Companion to `README.md` (audit package, part 1).

## [Generation 3: no PolicyRegistry in the deployment]

### Removed
- `DeployStack` no longer deploys a `PolicyRegistry`, and the deployment record no longer has the
  key `policyRegistry`. Nothing in generation 3 reads it: the vault and the factory stopped
  referencing it when the vault moved to the time of the chain. With it goes the movable clock and
  the `lockRealTime()` step of the runbook: there is nothing left to lock.
- `SanityCheck`, the rehearsal (which now checks that no policy registry is recorded), the address
  book generator and the app configuration drop the key.
- The source `src/PolicyRegistry.sol` and its tests stay for now: the subgraph still indexes the
  generation-2 deployment of it. They go when the subgraph is pointed at generation 3.

## [Generation 3: the vault values itself from its own storage]

### Changed
- **`InsuranceVault`**: the cover dates of a portfolio are copied into the vault the first time it
  pays premium, in the slot that already held the moment of the last collection. The registry never
  changes the dates of a portfolio, so the copy cannot go stale. Valuing the vault (every deposit,
  withdrawal, allocation and fee accrual) no longer calls the registry once per portfolio: a deposit
  with all 64 slots of the premium set taken went from about 5.4M gas to about 1M. No external
  function, event or figure changes; the storage layout does (a struct replaces a mapping of
  timestamps), which matters to nobody because vaults are not upgradeable.
- Tests: valuation makes no call to the registry with the set full; the gas of a deposit with the
  set full is bounded; a premium collected before the cover starts is earned from its start (a case
  no test covered before).

## [Generation 3: a claim is paid less the premium its cedant still owes]

### Changed
- **`ClaimManager.executeClaim` (BREAKING behaviour):** a cedant that still owes premium on the
  portfolio is paid the claim less what it owes. The part kept leaves the reserve of the claim all the
  same: the vault sends it to the `PremiumDistributor`, which treats it as premium received (same
  fees, same division by days, counted in `premiumAccounting.gross`). The claim is PAID in full as
  far as the reserve, the receipt and `ClaimPaid` go; the new event
  `ClaimOffsetAgainstPremium(claimId, portfolioId, offset, paid)` says how much went where.
  `InsuranceVault` is unchanged: the ClaimManager still holds no funds.
- When the vault can take no premium for days to come (the cover has ended, the portfolio is not on
  risk, or the claims have used up the line) the whole LP quota of the amount kept is set aside for
  who held the shares so far. When there is nobody to pay either, nothing is kept and the claim is
  paid whole.

### Added
- `PremiumDistributor`: `premiumOwed(id)` (ceded premium less gross received, never below zero),
  `isUnsettled(id)` (cover ended and premium still owed), `claimOffset(id, claimAmount)`,
  `receiveClaimOffset(id, amount)` (only the ClaimManager; the money must already be there),
  `premiumOffset(id)`, `claimManager`, `setClaimManager` (OWNER_ROLE), events `ClaimManagerSet`,
  `PremiumOffsetAgainstClaim`.
- `ClaimManager`: `premiumDistributor`, `setPremiumDistributor` (OWNER_ROLE), event
  `PremiumDistributorSet`. Until it is set a claim is paid whole, as before.
- Deployment: `DeployStack` makes the two contracts name each other; `SanityCheck` and the redeploy
  rehearsal verify it. Subgraph: `Claim.premiumOffset`.

### Known limits
- `premiumOwed` is measured against `cededPremium`, the premium the cedant declared on submission:
  no schedule of instalments exists on-chain, so the whole unpaid amount counts as owed from the
  first day of cover.
- If the vault's list of portfolios with premium is full (64), an offset with a part for days to come
  cannot enter it and the claim cannot be executed until the list has room.
- The offset must also be written in the contract with the cedant: the code applies it by itself.

### Tests
- `test/ClaimOffset.t.sol` (9, with fuzz), a claims action and one invariant more in
  `test/invariant/PastPremiumPoolInvariant.t.sol`. 15 mutations of the new code, all caught.

## [Generation 3: a premium is paid to who held the shares on the days it pays for]

### Changed
- `PremiumDistributor.receivePremium` divides the LP quota by the days it pays for. The part for days
  of cover already gone is set aside in the new `PastPremiumPool` and paid in USDC to who held the
  vault's shares on those days; only the part for days to come goes to the vault, where it is earned
  over what is left of the cover. The division is `(min(now, expiry) - start) / (expiry - start)`,
  rounded down, with `start` the later of the inception and the vault's first line. The fees are
  taken first, on the whole premium, as before.
- **A premium after the end of the cover is accepted (BREAKING behaviour):** an EXPIRED portfolio
  takes premium when its vault underwrote it; all of it is set aside. PAUSED, REJECTED and
  never-approved portfolios are refused as before. A premium no longer raises the share price for
  who happens to hold shares on the day it arrives.
- With no counted share in the whole interval there is nobody to pay: nothing is set aside and the
  quota goes to the vault as before. Until governance names a pool the distributor behaves as before.
- `InsuranceVault.underwrites` mapping is replaced by `underwrittenSince(portfolioId)` (instant of
  the first line, never cleared); `underwrites(portfolioId)` remains as a view with the same answer.

### Added
- `PastPremiumPool` (no owner, no role, no parameter): `setAside` (only the distributor), `pay(id,
  holder)` and `payMany(id, holders)` (anyone; at most 100 addresses; the USDC goes to the holder,
  never to the caller), views `owedTo`, `getSetAside`, `setAsideCount`, `paidTo`, `totalSetAside`,
  `totalPaid`. Each address is paid once per amount; parts are rounded down and the rounding stays
  in the pool; a blocked address is not paid and its part waits; a venue is never paid.
- `PremiumDistributor`: `setPastPremiumPool` (OWNER_ROLE), `pastPremiumPool`, `pastPremium(id)`,
  `previewDays(id, lpQuota)`, events `PastPremiumPoolSet`, `PastPremiumSetAside`.
- Deployment: `DeployStack` deploys the pool, names it in the distributor and records it as
  `pastPremiumPool`; `SanityCheck` and the redeploy rehearsal verify the bindings.

### Added (operations)
- `script/PastPremiumKeeper.s.sol` and the workflow `past-premium-keeper`: pay, of every amount set
  aside, each address that is owed something, at most 100 a transaction and 20 transactions a run.
  The list of addresses comes from the subgraph (new entity `ShareHolder`, written at the first
  share an address receives). Inactive until the pool address and the subgraph URL are set.

### Known limits
- A portfolio whose line was written after cover ended, or whose vault had no counted share during
  the cover, cannot take a premium after expiry: the vault refuses premium on an EXPIRED portfolio.
- Shares pledged in a venue are counted for nobody (provisional rule of the ledger): their days earn
  no past premium.
- Each premium is one amount set aside, and each holder is paid per amount: many small premiums mean
  many payments.

### Tests
- `test/PremiumByDay.t.sol` (13, with the Anna, Bruno, Carla example to the unit),
  `test/invariant/PastPremiumPoolInvariant.t.sol` (6 invariants and the proof that the handler
  reaches the states). 23 mutations of the new code, all caught.

## [Generation 3: shares in the redemption queue keep counting for who lodged them]

### Changed
- An investor who has given notice carries the risk until its shares are burned. `ShareTimeLedger` now
  keeps counting shares that wait in the redemption queue, in the name of the investor who lodged them:
  whole until the epoch is settled, then for the part that was not burned (rounded down), until the
  claim puts what is left back in the investor's balance. Step 2 left them counted for nobody.
- `RedemptionQueue` tells the ledger three facts, each at a fixed cost: `onRedemptionRequested` (from
  `requestRedemption`), `onEpochSettled` (from `settleEpoch`), `onRedemptionClaimed` (from `claim`).
  It reads the ledger from its vault at construction (`shareLedger`, immutable), so it serves only
  vaults of this generation.
- **One open request per LP (BREAKING behaviour):** `requestRedemption` reverts with
  `RQ__ClaimFirst(epochId)` while the LP has a settled request it has not claimed. New view
  `lastRequestEpoch(lp)`. A second request in the same open epoch is still added to the first.

### Added (ShareTimeLedger)
- `onRedemptionRequested(vault, holder, epochId, shares)`: only the queue the vault is bound to
  (`ComplianceRegistry.exitQueue`), else `ShareTimeLedger__NotTheExitQueue`. Refuses a settled epoch
  (`ShareTimeLedger__EpochSettled`) and a second open position (`ShareTimeLedger__ClaimFirst`). A
  bound queue the ledger had not been told of is marked as a venue there and then.
- `onEpochSettled(vault, epochId, burned)` and `onRedemptionClaimed(vault, holder, epochId)`: taken
  from whichever queue lodged, never revert on a caller that lodged nothing, and can only lower what
  is counted. A queue governance has unbound therefore still settles and pays those in it.
- Views `queuedSharesOf(vault, holder)`, `queuedSupply(vault, queue)`; `creditAt` and the views
  built on it include what the holder had in the queue. Events `QueuedSharesSet`, `QueueEpochSettled`.

### Deliberate non-guarantees
- Rounding: each position in a settled epoch may leave one share unit (10^-18 of a share) counted in
  total and for nobody. The parts never exceed the whole.
- The queue gives back shares rounded in favour of early claimers, as before; the ledger counts each
  position rounded down. The two differ by at most one share unit per position.

### Tests
- `test/ShareTimeLedgerVault.t.sol`: a queued investor is owed what a holder who left on the day of
  the settlement is owed; partial settlement; the claim neither adds nor takes; the past does not
  change; claim first; only the bound queue is listened to; an unbound queue still lets its investors
  out; a queue bound by hand is learnt at the first notice.
- `test/invariant/ShareTimeLedgerInvariant.t.sol`: the handler now settles epochs in full and in part,
  claims and commits capital to a line; new invariant on what counts in the queue.

### Sizes
- `ShareTimeLedger` 6,093 -> 10,990 bytes; `RedemptionQueue` 6,341 -> 7,073. `InsuranceVault` and
  `VaultDeployer` unchanged.

## [Generation 3: the ledger of who held the shares, and when]

### Added
- `src/ShareTimeLedger.sol`: one contract for the protocol, records kept per vault. It remembers who
  held a vault's shares and for how long, so that a premium can later be given to who carried the risk
  on the days it pays for. It holds no funds, has no owner, no role and no parameter. **This step only
  records**: the path of the premium is unchanged.
  - `onShareUpdate(from, to, value)`: called by a vault from `_update` on every mint, burn and
    transfer. No external call and no caller check: the records written are the caller's own, so a
    contract that is not a vault writes only where nobody reads.
  - Views on the past: `liveTimeAt`, `liveTimeBetween`, `creditAt`, `creditBetween`,
    `shareOf(vault, holder, from, to, amount)`. Every division rounds down: the parts of all holders
    together never exceed the whole. An instant in the future and an interval that ends before it starts
    are refused (`ShareTimeLedger__TimeInFuture`, `ShareTimeLedger__InvalidInterval`).
  - Venues: shares held by an approved venue (redemption queue, lending market) are held for others and
    are not counted; their part of the time goes to the other holders. `syncHolder(vault, holder)`,
    open to anyone, copies what `ComplianceRegistry.approvedVenue` says; `needsSync` tells when the
    two disagree. Event `HolderCountingSet(vault, holder, counted)`.
- `InsuranceVault.shareLedger` (immutable), new field `shareLedger` in `VaultInitParams`; a vault
  cannot be created with the zero address. `_update` tells the ledger last, once balances are final.
- `VaultFactory.shareLedger` (immutable): the constructor takes a ninth argument `shareLedger_` and
  refuses zero. Every vault of the factory reports to that one ledger from its first share.

### Changed
- `DeployStack` deploys the ledger before the factory, checks the binding on the factory and on the
  seed vault, and writes the key `shareTimeLedger` in the deployment record. `SanityCheck` and
  `scripts/rehearse-redeploy.sh` check the same binding. `DeployRedemptionQueue`,
  `DeployLendingMarket` and `DeployLendingLayer` call `syncHolder` for the venue they approve.

### Deliberate non-guarantees
- A venue approved later by governance is counted until someone calls `syncHolder`; the credit it
  gathered in the meantime stays in its name. Calling `syncHolder` is part of approving a venue
  (`docs/OPERATIONS.md`).
- Shares pledged in the lending market are not counted for the borrower: provisional rule, to be
  confirmed before the lending market is switched on for this generation.
- Shares in the redemption queue are not yet counted for the investor who queued them: that is the next
  step, and no premium is divided by the ledger before it.

### Tests
- `test/ShareTimeLedger.t.sol` (the ledger alone, with a reference computed in the test and compared
  by fuzz), `test/ShareTimeLedgerVault.t.sol` (through a real vault built by `DeployStack`),
  `test/invariant/ShareTimeLedgerInvariant.t.sol` (what is counted is what is held; the parts never
  exceed the whole; the past does not change; the queue gathers nothing; `fail_on_revert`, with a
  deterministic test proving the handler reaches the states the invariants are about).

### Cost and sizes
- Measured on the `DeployStack` stack, without and with the hook: deposit 113,790 -> 228,523 gas,
  transfer 65,274 -> 169,187, redeem 140,427 -> 238,070. The cost of a movement does not grow with the
  length of the history (shown by test).
- `InsuranceVault` 17,591 -> 17,805 bytes; `VaultDeployer` 20,985 -> 21,315: margin under EIP-170
  3,591 -> 3,261 bytes. `ShareTimeLedger` 6,093 bytes; `VaultFactory` 5,094.

## [Generation 3: a vault dedicated to one company, or shared]

### Added
- A vault is born either **dedicated** to one company or **shared**. `InsuranceVault.dedicatedCedant`
  (immutable; the zero address means shared) is set at creation and no function writes it afterwards.
  `VaultInitParams` gains the field `dedicatedCedant`.
- `VaultFactory.createDedicatedVault(name, symbol, vaultName, cedant, bufferRatioBps, managementFeeBps)`,
  `OWNER_ROLE`. The vault is created with no Syndicate. The company must hold `AUTHORIZED_CEDANT_ROLE`
  and must not hold `UNDERWRITING_CURATOR_ROLE`. Event `DedicatedVaultCreated(vault, cedant)`, emitted
  after `VaultCreated`, whose shape is unchanged. Errors `VaultFactory__NotACedant`,
  `VaultFactory__CedantIsCurator`. `createVault` and `createUnassignedVault` create shared vaults, as before.
- `NextBlockLens.dedicatedCedantOf(vault)`: the company, or zero; a vault of an earlier generation is
  answered as shared. The dashboard structs keep their shape.

### Changed (dedicated vaults only; a shared vault behaves exactly as before)
- `PremiumDistributor.setPortfolioVault` refuses to bind to a dedicated vault a portfolio whose cedant is
  not that company, whoever asks, governance included (`PremiumDistributor__NotDedicatedCedant`).
- `PremiumDistributor.receivePremium`: into a dedicated vault only its company pays
  (`PremiumDistributor__NotDedicatedPayer`); `PREMIUM_DEPOSITOR_ROLE` does not open it.
- `InsuranceVault.allocateToPortfolio` refuses a line on a portfolio of another company
  (`InsuranceVault__NotDedicatedCedant`), and any new line while the company holds the curator role
  (`InsuranceVault__CedantIsCurator`). `assignSyndicate` refuses the company as Syndicate of its own vault.
- `VaultAllocator`: the two percentage limits (per portfolio, per cedant) are not applied to a dedicated
  vault, and `passiveBreachStatus` / `isInPassiveBreach` report no breach for it. **Every absolute
  ceiling still applies**: `maxPortfolioExposure`, and `maxCedantExposure` measured across all vaults.
  This is a risk decision: on a dedicated vault the absolute ceilings are what bounds the exposure.
- Claims need no new rule: `submitClaim` already requires the cedant of the portfolio and a vault that
  underwrote it, and a dedicated vault underwrites only its company's portfolios. Shown by test.
- `DeployStack`, `SanityCheck` and `scripts/rehearse-redeploy.sh` check that the seed vault is shared.

### Tests
- `test/DedicatedVault.t.sol`: every rule broken and refused, a shared vault unchanged, one run from
  creation to a paid claim on the stack `DeployStack` builds with one key per role.

### Sizes
- `InsuranceVault` 17,086 -> 17,591 bytes. `VaultDeployer`, which carries the vault's creation code,
  20,372 -> 20,985: margin under EIP-170 4,204 -> 3,591 bytes.

## [Generation 3: fees leave by themselves]

### Changed (BREAKING behaviour, additive ABI)
- `PremiumDistributor.receivePremium` sends the protocol fee to `ProtocolRoles.treasury()` and the
  underwriting fee to the Syndicate of the bound vault, in the same transaction. Before, both waited in
  the distributor for `OWNER_ROLE` to collect them. `accruedProtocolFees` / `accruedUnderwritingFees`
  now mean "could not be sent" (no treasury named, or the settlement asset refused the recipient), and
  the two `claim*` functions collect exactly that.
- A vault with no Syndicate, or whose Syndicate lost the curator role, charges no underwriting fee: that
  part of the premium is forwarded to the vault with the LP quota.
- `InsuranceVault` sends its management fee to the treasury at every state-changing operation, out of
  cash that is neither reserved (unearned premium, claim reserves) nor committed to a line. What cannot be
  paid stays in `accumulatedFees`. Nothing is sent while the vault is paused. A treasury that cannot
  receive does not block the operation (`FeeForwardFailed`). The fee is sent after the operation's own
  state changes; releasing a line pays a waiting fee out of the cash it frees. Reserving and paying a
  claim book the fee and send nothing: a claim comes before a fee that has not left the vault.
- `InsuranceVault.claimFees` pays out of free cash only, as the automatic sending does; before, it could
  take cash that backed a line or a reserve.
- `InsuranceVault.underwritingCapacity` and the withdrawal buffer no longer count the fee owed as capital
  or as withdrawable cash.
- The management fee accrues on what providers own: a fee already accrued and still in the vault bears no
  fee. Before, an uncollected fee grew on itself at the providers' expense.

### Added
- `ProtocolRoles.treasury`, `setTreasury` (`OWNER_ROLE`; zero is accepted and stops the sending), event
  `TreasurySet`. `DeployStack` names the configured owner and verifies it; `GovernanceMigration` phase 1
  names the Safe, and phase 2 refuses while the treasury is the retiring key or nobody.
- `PremiumDistributor.previewPortfolioSplit(portfolioId, gross)` (the split a premium of that portfolio
  would have, and the Syndicate that would be paid), `totalProtocolFeesPaid`, `totalUnderwritingFeesPaid`,
  events `ProtocolFeePaid`, `UnderwritingFeePaid`. `previewSplit` keeps its shape and assumes a Syndicate.
- `InsuranceVault` event `FeeForwardFailed`.
- `test/AutomaticFees.t.sol`, `test/invariant/ManagementFeeInvariant.t.sol`,
  `test/helpers/RefusingTokenHarness.sol` (a settlement asset that refuses an address, for tests only);
  `PremiumDistributorInvariant` rewritten over the refusing asset, with every destination of a fee in its
  world.

## [Generation 3: who binds a portfolio to a vault]

### Changed (BREAKING behaviour, additive ABI)
- `PremiumDistributor.setPortfolioVault` no longer accepts any holder of the curator role naming any
  address. The vault must be one the factory created (`VaultNotRegistered`), the caller must be the
  Syndicate of that vault and hold the curator role, or hold `OWNER_ROLE` (`NotVaultSyndicate`), and a
  portfolio that already has a vault is moved by `OWNER_ROLE` only (`AlreadyBound`). Before, a curator
  could bind a portfolio to a vault another Syndicate manages, or to a contract that is no vault and
  keeps the providers' share of the premium it is sent.

### Added
- `PremiumDistributor.vaultFactory` and `setVaultFactory` (`OWNER_ROLE`), event `VaultFactorySet`. Until
  the factory is named nothing can be bound. `DeployStack` names it and verifies it; `SanityCheck` and the
  redeploy rehearsal check it.
- `test/PremiumRouteBinding.t.sol`; `test/helpers/RegisteredVault.sol`, which gives a fixture a vault made
  by a factory, since a vault deployed directly is no longer one a portfolio can be bound to.

## [Generation 3: the per-policy path is removed] — pre-mainnet review, finding N-11

### Removed (BREAKING ABI)
- `InsuranceVault`: `addPolicy`, `depositPremium`, `getVaultPolicy`, `getPolicyIds`, `policyIds`,
  `vaultPolicies`, `policyAdded`, `totalAllocationWeight`, `totalDeployedCapital`, `MAX_ACTIVE_POLICIES`,
  `registry`, `claimReceipt`, the events `PolicyAdded` / `PremiumDeposited` / `PolicyExpired` and the three
  policy errors. `VaultInitParams` loses `registry` and `claimReceipt`.
- `VaultFactory`: the `policyRegistry_` and `claimReceipt_` constructor parameters and their getters. The
  factory no longer registers each vault as a minter of claim receipts: a vault mints none, only the
  `ClaimManager` does.
- `script/DemoSetup.s.sol`, `script/LifecycleFlow.s.sol` and their tests: both existed to drive the removed path
  and the movable clock.
- `test/Gen3NoPolicyPath.t.sol` pins every absence.

### Changed
- The vault runs on the time of the chain. Its management fee was accrued on `PolicyRegistry.currentTime()`,
  a clock the owner could move until it was locked; it is now `block.timestamp`, as premium accrual already was.
- `getVaultInfo()` keeps its ten slots. The last two now carry the capital committed to portfolio lines and the
  number of portfolios the vault has written a line on. `getVaultAccounting()` keeps its eight; the fourth, which
  measured the removed path, is always zero.
- `MAX_PREMIUM_PORTFOLIOS` is the only cap on what the vault iterates; its bound is tested on portfolios in
  `test/InsuranceVaultUprBounds.t.sol`.

## [Generation 3 preparation] — branch `feat/gen3-prep`

### Removed (BREAKING ABI)
- `MockOracle` and its test. `InsuranceVault` loses the `oracle` field and the `oracle` member of
  `VaultInitParams`; `VaultFactory` loses the `oracle_` constructor parameter and the `oracle()` getter.
  Nothing in the vault ever read the oracle. `test/Gen3NoMockOracle.t.sol` pins both absences.

### Changed
- `NextBlockLens.DataSource.MOCK_ORACLE` is now `ORACLE_ATTESTED` (same ordinal 2, same ABI).
- OpenZeppelin Contracts 5.4.0 to 5.7.0; the full suite passes unchanged.

### Added
- `script/SeedVault.s.sol`: first test capital through the normal deposit path (default 120,000 USDC,
  hard ceiling 1,000,000), LP eligibility never implicit, never mints: the LP must hold the vault's real USDC.
- Off-chain: `protocol-nav` (book-value NAV from `totalAssets`) and `NAV_SOURCE=protocol` in the nav keeper.

## [Phase 12.1] — EIP-170 fix found by the Base Sepolia dry run

### Added
- `src/VaultDeployer.sol` — bind-once deployer holding the `InsuranceVault`
  creation code. Only the bound `VaultFactory` can deploy (curator gating
  preserved); unbound or foreign callers revert. No funds, no other authority.
- 2 tests in `test/VaultFactory.t.sol` (deployer gates: not-factory deploy,
  one-shot binding, zero-address, unbound deploy).

### Changed (BREAKING ABI)
- `VaultFactory` — constructor takes an 8th parameter `vaultDeployer_`;
  `createVault` now delegates instantiation to `VaultDeployer.deploy()`.
  Rationale: embedding `new InsuranceVault` pushed the factory runtime to
  **24,972 bytes > 24,576 (EIP-170)** — deploy would revert on Base Sepolia.
  Found by the Phase 12 dry run (local test EVMs do not enforce the limit).
  Sizes after the split: VaultFactory 4,126 B, VaultDeployer 22,663 B.
  No change to `createVault`'s signature, gating or events: frontend consumed
  surface is unaffected (no contracts.ts regeneration required); the
  deployments JSON gains a `vaultDeployer` key.
- `DeployStack.s.sol` — deploys + binds the VaultDeployer, verifies its code,
  serializes it in the address book. `DemoSetup.s.sol` and the three factory
  test suites updated accordingly.

### Security assumptions
- Vault creation still has exactly one path: curator-gated
  `VaultFactory.createVault` -> bound `VaultDeployer.deploy`.
- Test baseline: forge test: **357 passed, 0 failed** (was 355; +2).

## [Phase 12] — End-to-end demo flow (staging)

### Added
- `script/DemoFlow.s.sol` — repeatable 12-step demo on Anvil/Base Sepolia only
  (chain guard inherited from DeployStack): fresh stack, MockUSDC mint, LP
  KYC + deposit, portfolio onboarding (submit/review/approve/activate),
  premium split + UPR, allocation via VaultAllocator (sole path), mock
  NAV/risk attestations, claim lifecycle (PARAMETRIC for single-run live
  chains; committee approval + vault reserve/payout always enforced — the AI
  never pays), bordereau proposal (liveness never skipped), lens verification
  (script REVERTS unless expected states are AVAILABLE and bordereau is NONE
  until finalized) and delta-exact USDC conservation check.
- `test/DemoFlow.t.sol` — 6 tests (CI twin with vm.warp): exact conservation
  re-assertion, sole-allocation-path and sole-claim-path bypass closure on the
  live demo stack, full NON_PARAMETRIC dispute-window claim path, bordereau
  finalization only after liveness, lens/vault coherence after the demo.
- `DEMO_FLOW.md` — step-by-step guide: acting roles, on-chain effects, what to
  verify in the Lens/frontend, claim-path note, bordereau finalization
  commands, final checks table, frontend address-book consumption.

### Security assumptions
- Demo is staging-only and self-checking; conservation and sole-path rules are
  enforced by reverts, not by inspection.
- Test baseline: forge test: **355 passed, 0 failed** (was 349; +6).

## [Phase 11] — Deployment readiness (Base Sepolia staging)

### Added
- `script/DeployStack.s.sol` — full institutional stack deploy (asset, roles,
  registries, oracle/AI, economic modules, bordereau/adapters, factory + vault,
  lens) with: hard chain guard (Base Sepolia 84532 / Anvil 31337 only — any
  other chain reverts), env-driven role addresses (default: deployer),
  optional `USDC_ADDRESS` reuse, ordered post-deploy wiring (ClaimReceipt
  registrar, vault `claimManager`/`vaultAllocator` Phase 9.5 binding,
  canonical grants contracts-first), on-script verification (code.length on
  all 17 addresses, all canonical roles, both bindings, lens AVAILABLE) and
  deterministic `deployments/<chainId>-staging.json` output.
  Declared NOT idempotent: each run deploys a fresh stack.
- `script/SanityCheck.s.sol` — READ-ONLY post-deploy check (no broadcast):
  code on every module, canonical roles, vault bindings, lens readability,
  USDC shape. Loads the deployments JSON (`DEPLOYMENT_FILE` overridable).
- `.env.example` — Base Sepolia staging template; testnet placeholder key
  only, explicit "no mainnet / no real funds" policy.
- `test/DeployStack.t.sol` — 4 tests: full run on the local chain with
  wiring/roles/lens assertions, chain-guard rejection (Ethereum mainnet and
  Base mainnet), `USDC_ADDRESS` reuse, faucet cap behaviour.
- `deployments/` directory (gitkeep) + `fs_permissions` in `foundry.toml`.

### Changed
- `src/MockUSDC.sol` — mint is now a CAPPED public faucet (`FAUCET_CAP` =
  100M USDC per call; deployer uncapped for demo seeding). Same
  `mint(address,uint256)` signature: no test or ABI break. Staging only.
- `foundry.toml` — added `base_sepolia` RPC endpoint + BaseScan etherscan
  entry; REMOVED the legacy non-Base `arc_testnet` endpoint (Base-only MVP).

### Security assumptions
- Staging only: the deploy script cannot run on mainnet chains; MockUSDC
  carries no real value; role addresses default to the deployer.
- Production handover (multisig/timelock for OWNER_ROLE + deployer
  revocation) is explicitly out of scope and documented in the README.
- Test baseline: forge test: **349 passed, 0 failed** (was 345; +4).

## [Phase 10] — NextBlockLens (canonical read model)

### Added
- `src/NextBlockLens.sol` — read-only lens aggregating the 9 dashboard areas:
  protocol status, vault dashboard, LP status, portfolio status, premium,
  claim, oracle, bordereau and adapter dashboards.
  - **Never-reverting `get*` views**: missing/undeployed modules degrade to
    `DataStatus.UNAVAILABLE`, unknown keys to `NONE`, freshness violations to
    `STALE`, sentinel pauses to `PAUSED` — one missing module cannot break a view.
  - **Strict `raw*` twins** revert with the underlying module error (auditor use).
  - **Explicit data source labelling** (`DataSource`): `ONCHAIN`, `MOCK_ORACLE`
    (Braino.ai/WAVENURE mock feeds — advisory, never verified), `LEGACY_RETIRED`,
    `NOT_AVAILABLE`. The UI must label mock-fed data accordingly.
  - **Versioned schema**: `LENS_VERSION`, `SCHEMA_VERSION` and a `schemaVersion`
    field stamped into every view struct.
  - **No duplicated accounting**: every figure is read from the owning module
    (`getVaultAccounting()`, `getPremiumAccounting()`, `getClaim()`, ...);
    the lens never recomputes solvency, UPR or capacity.
  - Only mutable state: `ModuleAddresses` book, `setModules` gated by
    `OWNER_ROLE` (operational, non-economic — no core module trusts the lens).
- `test/NextBlockLens.t.sol` — 21 tests: vault-accounting coherence after a
  full premium→allocation→claim flow, gradual-rollout (all-zero module book),
  partial-module independence, status precedence (PAUSED > NONE > STALE >
  AVAILABLE), garbage-input never-revert sweep, non-custodial guarantee,
  `setModules` governance gate.

### Security assumptions
- The lens has no economic authority: a misconfigured module address can only
  degrade dashboards, never move funds.
- Test baseline: forge test: **345 passed, 0 failed** (was 324; +21 lens tests).

## [Phase 9.5-SH] — 2026-06-10 — Security Hardening

### Removed (BREAKING — InsuranceVault ABI)
- **Legacy demo claim path removed from `InsuranceVault`:**
  `checkClaim`, `reportEvent`, `submitClaim`, `exerciseClaim`,
  `_processClaim`, `_validateClaimPreconditions`, the
  `oracleReporter` / `insurerAdmin` identity bindings and their setters,
  and the related events/errors (`ClaimTriggered`, `ClaimAutoExercised`,
  `ClaimExercised`, `ClaimShortfall`, `OracleReporterUpdated`,
  `InsurerAdminUpdated`, …).
  **Rationale:** these functions could move USDC out of the vault while
  bypassing the Claims Committee and the mandatory dispute window. The ONLY
  claim flow is now the institutional `ClaimManager` path
  (Submitted → Assessed → Disputed → Approved → Paid / Rejected), with the
  vault as sole payout executor via the bound `claimManager` address.
- **`script/Keeper.s.sol` retired** (depended on the removed triggers).
  Replaced with a notice stub; an institutional keeper limited to
  `ClaimManager.executeClaim` may return with the deployment-readiness block.

### Changed (BREAKING — InsuranceVault ABI)
- **Allocation gate switched from role to binding:**
  `allocateToPortfolio` / `deallocateFromPortfolio` now accept ONLY the bound
  `vaultAllocator` contract (new `setVaultAllocator`, OWNER_ROLE; new error
  `InsuranceVault__NotVaultAllocator`; new event `VaultAllocatorUpdated`).
  **Rationale:** closes the direct-`ALLOCATOR_ROLE` bypass flagged in
  Phase 6 — every allocation must pass through the VaultAllocator proposal
  lifecycle (TTL, concentration limits, advisory oracle guard).
  Tested: an EOA holding `ALLOCATOR_ROLE` but not bound is rejected.

### Frontend
- ABIs regenerated (`app/src/config/contracts.ts`).
- `useClaimTrigger` hooks and the admin `ClaimTriggers` panel converted to
  explicit "removed" stubs; `ClaimReceipts` exercise action disabled with a
  9.5 notice. No component implies the legacy auto-payout path exists.
- Legacy lint debt cleared: 18 → 0 ESLint errors (entity escapes, typed
  props, empty-interface→type alias, deterministic render in landing
  animations, deferred setState in `useEns`; unused `ui/chart.tsx` scaffold
  emptied). No economic logic touched. `tsc --noEmit` and `next build` green.

### Test baseline
- `forge test`: **324 passed, 0 failed** (was 359; 38 legacy-claim tests
  removed with the legacy path, 3 new bypass-closure tests added).
- Invariant suite unchanged in scope (10 properties); handler now routes all
  (de)allocations through the VaultAllocator proposal lifecycle.

### Security assumptions introduced
- The vault trusts exactly two bound contracts: `claimManager` (claims) and
  `vaultAllocator` (allocations). Both bindings are OWNER_ROLE-set and emit
  events; production deployments must point them at the audited
  `ClaimManager` / `VaultAllocator` instances and then move OWNER_ROLE to a
  multisig/timelock.

## [Phases 1–9] — 2026-06-10

Initial institutional build-out from the legacy demo: ProtocolRoles (10
canonical roles), ComplianceRegistry, PortfolioRegistry, vault hardening
(compliance hooks, UPR, buffer, caps), PremiumDistributor (1.5%/10% split),
NavOracle (staleness/deviation/sentinel), VaultAllocator (proposals,
concentration limits, 70/30 demo split), ClaimManager + AIAssessor (advisory
AI, committee approval, ≥24h dispute window), BordereauOracle (UMA-style
liveness/dispute), AdapterRegistry (non-custodial allowlist), frontend
realignment (on-chain roles, data-source labels, no silent fallbacks).
Baseline at the end of Phase 9: 359 tests passed.

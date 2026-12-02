# NextBlock Operations Runbook (Base Sepolia staging)

## Environments

| Surface | Where | Notes |
|---|---|---|
| Frontend production | https://www.nextblock.finance (Vercel project `nextblock2`) | Deploys from `main` |
| Chain | Base Sepolia (84532) only | Addresses: `contracts/deployments/84532-staging.json` |
| Database | Supabase project ref `krycyeiwsplztagajauh` ("nextblock hackaton", antoncarlo's Org) | KYB tables, RLS deny-by-default. Caution: other projects exist in the same org with similar names — this ref is the only correct target |

## Required environment variables

Documented in `app/.env.example`. Public: `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`,
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Server-only:
`SUPABASE_SERVICE_ROLE_KEY` (Vercel encrypted env; rotate from the Supabase
dashboard if ever exposed), optional `BASE_SEPOLIA_RPC_URL` (defaults to the
public endpoint; used for read-only on-chain role checks in the KYB API).

## Routine checks

```bash
# Repo/CI sanity
git status --short && git log --oneline -3
npm run check:addressbook

# Frontend gates
npm run ci:frontend:lint && npm run ci:frontend:typecheck && npm run ci:frontend:build

# Contracts (Foundry required)
npm run ci:contracts:fmt && npm run ci:contracts:build && npm run ci:contracts:test

# Audit-prep (manual)
npm run audit:contracts:snapshot   # fails if gas profile drifted from baseline
npm run audit:contracts:coverage
```

## KYB production smoke (no secrets required)

```bash
B=https://www.nextblock.finance
curl -s "$B/api/kyb/applications/status?wallet=0x1111111111111111111111111111111111111111"
# expect {"available":true,...}; 503 means server env missing (fail-closed)
curl -s -o /dev/null -w '%{http_code}\n' "$B/api/kyb/applications"   # expect 401 (operator auth required)
```

Submissions use only clearly-marked fictitious data. Operator review happens
from the admin dashboard (wallet signature; requires on-chain KYC Operator or
Owner role). Note: operator auth uses the client clock — if reviews fail with
"signature expired", check the operator machine clock (max drift ~5 minutes).

## CI and deploy

- CI (`.github/workflows/ci.yml`): jobs addressbook / frontend / contracts on
  every push and PR; no secrets.
- Production deploy: Vercel builds `main`. Redeploys and env changes are
  owner actions from the Vercel dashboard; agents and CI never touch them.

## Address book changes

After any new deployment, update `contracts/deployments/84532-staging.json`,
run `npm run codegen:addressbook`, and commit both together; CI rejects
drift. Never hand-edit `app/src/config/generated/addressBook.ts`.

## Database migrations

SQL lives versioned in `supabase/migrations/`. Applying to the remote
project requires explicit owner authorization after SQL review, targets only
ref `krycyeiwsplztagajauh`, and is followed by read-only verification
(tables, RLS, zero anon/authenticated policies, advisors) and TypeScript
type regeneration.

**The version stamp must come from the repo file, not from the tool.**
Applying SQL through an API/MCP client stamps a *fresh* timestamp in
`supabase_migrations.schema_migrations`, which no longer matches the
filename in this directory. The schema ends up correct and the history ends
up lying: the Supabase check then reports *"Remote migration versions not
found in local migrations directory"*, and the next `db push` cannot reason
about what is applied.

That drift happened once (migrations 0013–0017, plus a duplicate
re-application of 0012 recorded as `20260702163229`). It was repaired by
renaming the local files to the applied stamps — a repo-only change; the
database was never touched, since the local SQL already described the live
schema exactly.

To check alignment at any time, compare the versions in
`supabase_migrations.schema_migrations` against the filename prefixes here.
The two lists must be identical, in the same order.

## PRODUCTION BLOCK (governance)

Governance phase 2 is **done** on the current Base Sepolia generation
(2026-10-02). A timelocked operation was rehearsed through the Safe, and then the
deployer EOA `0x090043bF030C12d8761441790EB2CF81F0eDcf2c` renounced OWNER_ROLE and
DEFAULT_ADMIN_ROLE; it holds no role at all. Role administration now sits with the
ProtocolTimelock and the governance Safe `0x0969B20f1d8a5628613f00fa6aDBE85e715fEf15`.

That does not unblock production. The Safe has three owners and threshold 2, but only
two of them have ever signed, and the timelock delay is 24 h: better than before, still
testnet governance. Until the third signer is proven, the operational roles are held by
real operators, the delay is set for mainnet, and the items in `docs/PROJECT_STATUS.md`
section 4 (external audit, legal wrapper) are closed:

- no mainnet deployment may be prepared or executed;
- no real-value asset may be referenced by any vault;
- the staging app keeps its permanent warning whenever the deployer key
  connects (`DeployerWalletWarning`), and that warning must not be removed.

Runbook and authorization gates: `docs/GOVERNANCE_PHASE2.md`.

## Governance operations (Base Sepolia)

- Phase 1 (done, 2026-10-02): ProtocolTimelock `0xD94ea36FD19a0D3Cb3A8EA1214C6F97A947e5950`
  (min delay 3600s at that time, 86 400 s since 2026-10-05) holds OWNER_ROLE + DEFAULT_ADMIN_ROLE on ProtocolRoles; Safe
  `0x0969B20f1d8a5628613f00fa6aDBE85e715fEf15` proposes/executes/cancels. The Safe of the
  previous generation (`0x8Fd8b45Ba2612E7535bbeB21615554701CfaF870`, 2-of-2) is retired.
- Rehearsal (done, 2026-10-02): one harmless operation scheduled by the Safe on the
  timelock, executed after the one-hour delay, `isOperationDone` true.
- Phase 2 RENOUNCE_DEPLOYER (done, 2026-10-02, block 47588905): the deployer EOA
  `0x090043bF030C12d8761441790EB2CF81F0eDcf2c` renounced OWNER_ROLE and
  DEFAULT_ADMIN_ROLE on ProtocolRoles and holds no role anywhere. The timelock
  holds DEFAULT_ADMIN_ROLE; OWNER_ROLE sits with the timelock and the Safe. It
  cannot be undone for that key; any later change goes through the Safe and the
  timelock (`contracts/script/GovernanceMigration.s.sol`, `RENOUNCE_DEPLOYER=true`).

## Dedicated and shared vaults

Present from the next contract generation. A vault is created shared (by a
Syndicate, or by governance with no Syndicate) or dedicated to one company (by
governance only, `VaultFactory.createDedicatedVault`). The dedication is fixed
at creation. Procedure and checks: `docs/runbook/02-curator-actions.md`,
section 1b.

Two things to keep in mind when operating one:

- the percentage concentration limits are not applied to a dedicated vault.
  Set the absolute ceilings (`VaultAllocator.setAbsoluteExposureCaps`) before
  capital is committed: they are the only bound on its exposure;
- a premium for a portfolio bound to a dedicated vault is accepted from the
  company alone. A keeper or an operator holding `PREMIUM_DEPOSITOR_ROLE`
  cannot pay it on the company's behalf.

## The ledger of who held the shares

Present from the next contract generation. Every vault tells one contract,
`ShareTimeLedger`, of each movement of its shares; nobody operates it and it
has no setting. One thing is an operator's duty: **when governance approves or
revokes a venue** (`ComplianceRegistry.setApprovedVenue`), call
`ShareTimeLedger.syncHolder(vault, venue)` for every vault in the same batch,
or right after. Anyone may call it and it can only copy what the registry
says. Until it is called, the ledger keeps counting the venue's shares as the
venue's own. `needsSync(vault, venue)` answers whether the call is due. The
deploy scripts of the redemption queue and of the lending market already make
the call for the venue they approve.

### Paying the premium of days already covered

The part of a premium that pays for days of cover already gone is set aside in
`PastPremiumPool` and paid in USDC to who held the vault's shares on those days.
Nobody operates the pool. A payment is started by anyone, with
`pay(id, holder)` or `payMany(id, holders)`, and the money goes to the holder.

The workflow `past-premium-keeper` starts them once a day: it asks the subgraph
for every address that ever held shares (entity `ShareHolder`) and runs
`script/PastPremiumKeeper.s.sol`. It does nothing until the repository variables
`PAST_PREMIUM_POOL_ADDRESS` and `PROTOCOL_SUBGRAPH_URL` are set, which is done
once, after the generation that has the pool is deployed and the subgraph points
at it. An address the Sentinel has blocked is passed over and its part waits.

Shares waiting in the redemption queue keep counting for the investor who
lodged them until the epoch is settled and they are burned. For this the queue
keeps one open request per investor: someone with a settled request not yet
collected is refused a new one (`RQ__ClaimFirst`) until they collect it. The
withdrawal screens say so and offer the collection first.

## RPC provider (BASE_SEPOLIA_RPC_URL)

Every server-side read goes through `app/src/lib/server/chain-client.ts`: the configured
endpoint first, the public Base Sepolia endpoint if that fails. A provider account can run
out of quota (HTTP 429, "Monthly capacity limit exceeded") for reasons that have nothing to do
with this app, because the quota belongs to the whole provider account. When that happens
the site keeps reading the chain through the public endpoint, and `/api/observability/health`
answers 200 with an `advisory` on the `rpc` check naming the failing host and the cause.

- A provider URL embeds its API key. Nothing returned by the app or printed in a log may carry
  it: `describeRpcFailure` produces the only text that leaves the server, and
  `app/scripts/rpc-smoke.ts` pins it. The scheduled workflows run on a public repository, so a
  workflow log is a public place.
- If a key was ever returned by a response or printed in a log, treat it as published: create a
  new key in the provider dashboard, put it in the Vercel variable and the GitHub secret
  `BASE_SEPOLIA_RPC_URL`, redeploy, then delete the old key.
- Give NextBlock its own provider account (or a plan with its own cap). The site uses a few
  thousand compute units a day; sharing an account with a heavy workload puts the site behind
  that workload's quota.

## Fees

Present from the next contract generation. The contracts deployed today hold
every fee until governance collects it.

Fees leave by themselves: in normal operation nothing has to be collected.

| Fee | Charged on | Goes to | When |
|---|---|---|---|
| Protocol fee (1.5% by default, 5% at most) | each ceded premium | the protocol treasury | in the transaction that pays the premium |
| Underwriting fee (10% by default, 20% at most) | each ceded premium | the Syndicate of the vault the portfolio is bound to | in the same transaction |
| Management fee (set per vault, 10% a year at most) | the assets of the vault that its providers own | the protocol treasury | at the next operation of the vault |

- The treasury is one address, `ProtocolRoles.treasury()`, named with
  `setTreasury` (OWNER_ROLE, through the timelock). A deployment names its
  owner; phase 1 of the governance migration names the Safe; phase 2 refuses
  to run while the treasury is the retiring key, or nobody.
- A vault with no Syndicate, or whose Syndicate no longer holds the curator
  role, charges no underwriting fee: that part of the premium stays with the
  providers. `PremiumDistributor.previewPortfolioSplit(portfolioId, gross)`
  says what a premium would pay, and to whom.
- The management fee is paid out of cash that is neither reserved (unearned
  premium, claim reserves) nor committed to a line. What cannot be paid stays
  owed and is tried again at the next operation. A fee still in the vault
  bears no fee of its own. A paused vault sends nothing.
- The operations that send it are a deposit, a withdrawal, a line written or
  released, and a premium. Reserving or paying a claim books the fee and sends
  nothing: a claim comes before a fee that has not left the vault, and may be
  reserved out of the cash that fee would have been paid with.
- A fee that cannot be sent never stops the premium, or a provider's exit. It
  stays where it arose: `accruedProtocolFees()` and
  `accruedUnderwritingFees()` on the distributor, `accumulatedFees()` on the
  vault. The reasons are four: no treasury is named, the settlement asset
  refuses the recipient, the vault is paused, or the vault has no free cash.
- What is held is collected by hand: `claimProtocolFees(recipient)`,
  `claimUnderwritingFees(recipient)` and `InsuranceVault.claimFees(recipient)`,
  all OWNER_ROLE. `claimFees` obeys the same limit as the automatic sending.

On a healthy deployment the three figures below are zero, or about to be. One
that stays above zero is the thing to look at.

```bash
cast call <protocolRoles> "treasury()(address)" --rpc-url $RPC
cast call <premiumDistributor> "accruedProtocolFees()(uint256)" --rpc-url $RPC
cast call <premiumDistributor> "accruedUnderwritingFees()(uint256)" --rpc-url $RPC
cast call <vault> "accumulatedFees()(uint256)" --rpc-url $RPC
```

## Incident quick reference

- Suspected key/secret exposure: rotate in Supabase/Vercel dashboards first,
  then audit git history and bundles.
- Stale or deviating NAV / suspicious claim: SENTINEL_ROLE can pause and
  dispute immediately (not timelocked by design).
- KYB API returning 503 in production: check Vercel env presence first
  (fail-closed behavior is intentional, not an outage of Supabase).

## Incident Response Runbook

Severity is assessed by the operator on call; every incident gets a short
written timeline (what was observed, when, what was done) appended to the
internal log before closing. Communication templates below are sent on the
official channels (status note on the landing page and/or the X account
linked in the footer).

### IR-1. Frontend outage

1. Confirm the outage: open https://www.nextblock.finance and
   https://www.nextblock.finance/api/health from two networks. A healthy
   instance returns `{"status":"ok",...}`.
2. Check Vercel: dashboard -> project `nextblock2` -> Deployments. Verify
   whether the latest production deployment is `Error`/`Canceled` or a
   recent deploy correlates with the outage start.
3. Rollback (owner action, Vercel dashboard): Deployments -> select the
   last known-good production deployment -> "Promote to Production"
   (instant rollback; no rebuild). Do NOT push fixes to `main` as a
   rollback mechanism - promote first, debug after.
4. If the deployment is healthy but the page errors, check the browser
   console for CSP violations (Content-Security-Policy is enforcing; a new
   third-party endpoint may need allow-listing in `app/next.config.ts` via
   a reviewed PR).
5. Verify recovery with step 1, then record the timeline.

Communication template: "NextBlock staging UI was unavailable from <start>
to <end> (UTC). On-chain contracts and funds-handling logic were not
affected. Root cause: <one line>. No action is required from users."

### IR-2. RPC failure (Base Sepolia)

Scope: the server-side KYB role checks and any local tooling use
`BASE_SEPOLIA_RPC_URL` (default `https://sepolia.base.org`); the browser
uses the wagmi default transport for chain 84532.

1. Diagnose: `cast block-number --rpc-url https://sepolia.base.org`. If it
   fails, try a fallback provider endpoint for Base Sepolia (e.g. an
   Alchemy/Infura/QuickNode Base Sepolia URL already provisioned for ops).
2. Symptom check in product: operator review actions failing with
   "on-chain role check unavailable" (fail-closed 403) indicates the
   SERVER RPC is down, not the auth system.
3. Switch the server fallback: Vercel dashboard -> project `nextblock2` ->
   Settings -> Environment Variables -> set `BASE_SEPOLIA_RPC_URL` to the
   fallback URL (owner action; never commit the URL if it embeds an API
   key) -> redeploy.
4. Verify: `/api/health` returns 200 (liveness), then perform one operator
   list request (signature path exercises the RPC read). Note: the health
   endpoint is liveness-only by design and does not probe the RPC; the
   operator list call is the functional probe.
5. If the public default RPC is degraded for browsers too, users may see
   stale reads; no funds impact is possible from staleness (reads only).

### IR-3. Smart contract pause (Sentinel actions)

Who: only addresses holding SENTINEL_ROLE on ProtocolRoles (verify with
`script/GovernanceCheck.s.sol`). Sentinel powers are risk-reducing only
and intentionally NOT timelocked.

Available levers (contract -> function):

- NavOracle: `pauseFeed(vault)` / `unpauseFeed(vault)`,
  `acknowledgeDeviation(vault)`.
- PortfolioRegistry: `pausePortfolio(id)` / `unpausePortfolio(id)`.
- ComplianceRegistry: `setBlocked(address,true)` (freezes an address).
- ComplianceRegistry: `setJurisdictionBlocked(code,true)` (closes a jurisdiction to
  new holders: an address placed in it receives no shares and can still redeem
  what it holds). Reopening one is OWNER_ROLE only, through the timelock. Present
  from the next contract generation.
- ComplianceRegistry: `setApprovedVenue(venue,false)` (revokes a custody venue at
  once; the KYC operator can do the same). Approving one is OWNER_ROLE only,
  through the timelock, from the next contract generation.
- ComplianceRegistry: `setVaultPaused(vault,true)` / `setVaultPaused(vault,false)`
  (stops a whole vault: no deposit, no withdrawal, no new line, no premium,
  no claim reserve or payment, no fee sent or collected; taking a line back and
  releasing the reserve of a rejected claim stay open). Present from the next
  contract generation: the vault deployed today has no pause.
- AdapterRegistry: `disableAdapter(adapterId)`.
- ClaimManager: `disputeClaim(id, reason)`, `freezeClaim(id)` /
  `unfreezeClaim(id)`.

Verification of pause state (read-only):

```bash
RPC=https://sepolia.base.org
cast call <navOracle> "vaultFeedPaused(address)(bool)" <vault> --rpc-url $RPC
cast call <portfolioRegistry> "getPortfolio(uint256)" <id> --rpc-url $RPC   # status enum: 4 = PAUSED
cast call <complianceRegistry> "vaultPaused(address)(bool)" <vault> --rpc-url $RPC   # next generation only
cast call <claimManager> "exitsHeld(address)(bool)" <vault> --rpc-url $RPC       # next generation only: true while a claim holds the exits
cast call <complianceRegistry> "exitQueue(address)(address)" <vault> --rpc-url $RPC  # next generation only: the queue the vault serves first
```

Criteria to pause: stale or deviating NAV beyond policy, suspicious claim
pattern, adapter misbehavior, compliance emergency. Pausing is preferred
over waiting: it cannot move funds and is reversible by the same role.

What a pause or a claim hold does to the keepers (next generation). The
redemption keeper skips a matured epoch while the vault lets no capital out
(skip reason `EXITS_HELD`) and settles it on the first run after the exits
reopen: the Liquidity Providers in that epoch keep their place. The claims
keeper skips an approved claim whose vault is paused or whose payee is
blocked, and pays it on the first run after. Neither needs a manual restart.

The redemption queue is bound to its vault by the deploy script
(`ComplianceRegistry.setExitQueue`, OWNER_ROLE). A queue that is not bound
takes no requests. While it holds queued shares, the vault keeps for it the
part of the buffer those shares are worth, so a direct withdrawal can take
only the rest.

Communication template: "A protective pause was activated on <component>
at <time> (UTC) by the protocol Sentinel following <signal>. Deposits and
funds are not affected. Normal operation will resume after review."

### IR-4. Safe / timelock emergency

Scope: a scheduled timelock operation must be stopped (wrong parameters,
compromised proposer intent, changed circumstances).

1. Identify the operation id:
   `id = hashOperation(target, value, data, predecessor, salt)` (see
   `docs/GOVERNANCE_PREFLIGHT.md` for the cast commands), and confirm
   state: `cast call <timelock> "isOperationPending(bytes32)(bool)" <id>`.
2. Cancel (only the Safe holds CANCELLER_ROLE): from the Safe UI, execute
   `cancel(bytes32 id)` on the ProtocolTimelock
   (`0xD94ea36FD19a0D3Cb3A8EA1214C6F97A947e5950`). Cancellation requires
   the standard Safe signer threshold - emergency does not reduce the
   quorum.
3. Verify: `isOperationPending(id)` returns false; re-run
   `GovernanceCheck` to confirm no unintended state change occurred.
4. Authorization rule: a cancellation is itself a governance action and
   requires the owner's explicit instruction recorded in writing (chat or
   issue), except when delay would complete a clearly erroneous or
   malicious operation - in that case signers cancel first and document
   immediately after.
5. Never improvise replacement operations in the same window: re-propose
   through the normal schedule -> delay -> execute path.

### IR-5. Key rotation

`SUPABASE_SERVICE_ROLE_KEY` (server-only, highest sensitivity):

1. Supabase dashboard (project `krycyeiwsplztagajauh`) -> Settings -> API
   -> rotate/regenerate the service role key. The old key is invalidated
   by rotation.
2. Vercel dashboard -> project `nextblock2` -> Environment Variables ->
   update `SUPABASE_SERVICE_ROLE_KEY` -> redeploy production.
3. Expect fail-closed 503 from KYB routes in the window between rotation
   and redeploy (intentional; keep the window short).
4. Verify: `/api/kyb/applications/status?wallet=0x1111...1111` returns
   `{"available":true,...}`; an operator list call succeeds.
5. Trigger: suspected exposure, personnel change, or routine rotation at
   least every 180 days. After any suspected exposure also audit Supabase
   logs for unauthorized access during the exposure window.

`NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` (public identifier, low
sensitivity - rotation defends against quota abuse/spoofing):

1. Reown (WalletConnect) dashboard -> create or regenerate the project id;
   configure the allowed origin `https://www.nextblock.finance`.
2. Vercel -> update `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` -> redeploy.
3. Verify: wallet connection modal opens and a WalletConnect session
   completes on the production URL (endpoints return 200/202, no 403).
4. Note: the value ships in the client bundle by design; treat rotation as
   hygiene, not secrecy.

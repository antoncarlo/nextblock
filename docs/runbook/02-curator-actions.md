# Underwriting Curator — operational runbook

The Curator is the **risk-shaping** role: vault provisioning, portfolio approval, binding a portfolio to its vault, capacity caps. Always bounded by the protocol's caps + timelock for risk-increasing actions.

On-chain role: `UNDERWRITING_CURATOR_ROLE` on `ProtocolRoles`.

---

## 1. Provision a vault for an approved cedant

**Trigger**: a cedant completes KYB + sanctions screening and reaches `status=approved` in `/app/admin` (KYB queue). The cedant's `/app/cedant/onboard` page shows "Step 3: Ready for vault provisioning".

**Procedure**:

1. From `/app/create-vault` (Curator-only), enter:
   - `name`: official cedant name, e.g. `"NextBlock Generali Hurricane 2026"`
   - `symbol`: short, e.g. `"nbUSDC-GEN-HUR"` (follow the `nbUSDC-XXX-YYY` convention so disclosure stays consistent)
   - `vaultName`: display name
   - `vaultManager_`: the Curator wallet (you) or a delegated Curator address
   - `bufferRatioBps`: typically 2000 (20%) for pilot
   - `managementFeeBps`: typically 50 (0.5% annualized) for pilot. From the next contract generation this fee goes to the protocol treasury by itself; what the Syndicate earns is the underwriting fee, sent to the vault's Syndicate with every premium
2. Sign the `VaultFactory.createVault(...)` transaction from your Safe.
3. Once mined, copy the returned vault address from the tx receipt.
4. Tell the cedant to paste the address into the `VaultProvisioningRecorder` panel on `/app/cedant/onboard` (Step 3), which calls `/api/cedant/[id]/provision-vault` and persists `cedant_profiles.primary_vault_address`.

**Verify**:
- `VaultCreated` event fires
- The vault is whitelisted as `approvedVenue` in `ComplianceRegistry` (the factory does this automatically; confirm via `cast call`)
- The cedant dashboard `/app/cedant/dashboard` shows "Vault: provisioned"
- The cedant can deposit USDC into the vault (LPs first need to be whitelisted)

---

## 1b. A vault dedicated to one company (governance, not the Curator)

Present from the next contract generation. A vault is born either **shared**, as in section 1, or **dedicated** to one company. The choice is made at creation and can never be changed.

**What "dedicated" means**:

- only portfolios of that company can be bound to the vault, and only on those a line is written;
- only that company pays premium into it (`PREMIUM_DEPOSITOR_ROLE` does not open it), and so only that company can claim there;
- the two percentage concentration limits (40% per portfolio, 60% per company) are **not applied**: the vault is on one company by construction. The absolute ceilings (`VaultAllocator.setAbsoluteExposureCaps`) still apply and are what bounds the exposure, so they are set **before** capital is committed. The page of the vault says this to investors.

**What it does not mean**: the company decides nothing about the money in the vault, which is the investors'. Its portfolios are approved by a Curator, its claims by the committee, and the company itself may not hold `UNDERWRITING_CURATOR_ROLE` (no new line is written while it does) nor be the Syndicate of its own vault.

**Procedure** (`OWNER_ROLE`: Safe, then timelock):

1. The company holds `AUTHORIZED_CEDANT_ROLE` (section 5) and is not a curator.
2. In `/app/admin`, panel "Create a vault dedicated to one company": fill in the names, the address of the company, buffer and management fee. The panel reads the two roles and says in words what would be refused.
3. "Open in the governance console" pre-fills `VaultFactory.createDedicatedVault(...)`. Download the schedule batch, run it from the Safe, wait the delay, run the execute batch.
4. Bind the allocator to the new vault (`setVaultAllocator`, `OWNER_ROLE`), as for any vault the factory creates after the deployment.
5. The vault has no Syndicate, so the first binding of a portfolio (section 2) is made by governance. With no Syndicate no underwriting fee is charged. Governance may assign an independent Syndicate later (`assignSyndicate`); from then it binds, and the underwriting fee is charged and paid to it.

**Verify**:
- `VaultCreated` followed by `DedicatedVaultCreated(vault, company)`
- `vault.dedicatedCedant()` is the company; the public page of the vault reads "Dedicated to one company"
- the company's dashboard (`/app/my-company`) lists it under "Your dedicated vault"

---

## 2. Bind a portfolio to its vault, and have its line written

**Trigger**: a portfolio has been approved (section 3) and a vault is to carry it.

A vault is on risk for a portfolio only up to the line it holds on it, and it takes that portfolio's premium only while it holds one. So the order is: bind, then the line, then the premium.

**Procedure** (split between Curator and Allocator):

1. **The Syndicate of the vault** calls `PremiumDistributor.setPortfolioVault(portfolioId, vault)`, from the management page of the vault (`/app/vault/<address>/manage`). Only a vault created by the factory can be named, and only its own Syndicate can name it: a curator who does not manage that vault is refused. A portfolio that already has a vault is moved by governance alone, and by nobody once it has received premium. Governance can also make the first binding, which is how a vault with no Syndicate gets one.
2. **Allocator** (`ALLOCATOR_ROLE`, a separate role) writes the line from the same page: `VaultAllocator.proposeAllocation(vault, portfolioId, amount)`, then `executeAllocation(proposalId)`. The page runs the two as one procedure. The contract checks the concentration limits both times, and refuses a line larger than the cover of the portfolio or than the vault can commit after its liquidity buffer.
3. **Cedant** pays the premium through `PremiumDistributor.receivePremium(portfolioId, gross)`, which splits it before the vault's share reaches the vault.

**Verify**:
- `PortfolioVaultSet(portfolioId, vault)` on the distributor
- `AllocationProposed` and `AllocationExecuted` on the allocator, `PortfolioAllocated(portfolioId, amount, totalForPortfolio)` on the vault
- `vault.portfolioAllocation(portfolioId)` equals the line, and the public page of the vault lists it under "Lines on portfolios"

---

## 3. Approve and activate a portfolio

**Trigger**: cedant submits a portfolio via `PortfolioRegistry.submitPortfolio`.

**Procedure**:

1. Cedant submission lands in `PortfolioRegistry` with status `REGISTERED`.
2. Curator reviews the submission off-chain (cedant's KYB profile, line of business, premium projections, the documentHash they posted).
3. Curator calls `PortfolioRegistry.startReview(portfolioId)`.
4. After due diligence, Curator calls `PortfolioRegistry.approvePortfolio(portfolioId, expectedLossBps)` — sets the expected loss ratio.
5. Curator calls `PortfolioRegistry.activatePortfolio(portfolioId)` — opens it to claim submissions.

**Verify**:
- All three events emitted in order
- `portfolio.status` is `ACTIVE` via `cast call`
- `portfolio.expectedLossBps` matches the value you set

---

## 4. Capacity caps + risk limits

NextBlock has caps at multiple levels — portfolio, cedant, line-of-business, vault. The Curator sets and revisits them.

**Procedure**:

1. Open `/app/admin/system-status` to confirm the deployed contracts you're acting against.
2. Cap-setting functions vary by contract (see NatSpec); they are timelocked when they would INCREASE risk.
3. For pilot, default caps were set at deploy time — only change them if the cedant requests a larger ceded capacity AND your underwriting analysis supports it.

**Verify**:
- Cap-change events emitted
- Subsequent `submitClaim` / `receivePremium` calls respect the new ceiling
- Audit log line in `kyb_review_events` or analogous if you record the decision in DB

---

## 5. Grant operational roles to a new cedant wallet

**Trigger**: a cedant is onboarded and needs `AUTHORIZED_CEDANT_ROLE` (to submit claims, register policies, propose bordereau) and `PREMIUM_DEPOSITOR_ROLE` (to pay premium directly on the vault).

**Procedure** (these grants belong to the Owner, not the Curator — but Curator coordinates):

1. Confirm the cedant's KYB status is `approved` and `ComplianceRegistry.canReceive(wallet)` returns `true`.
2. Owner Safe calls `ProtocolRoles.grantRole(AUTHORIZED_CEDANT_ROLE, cedantWallet)`.
3. Owner Safe calls `ProtocolRoles.grantRole(PREMIUM_DEPOSITOR_ROLE, cedantWallet)`.
4. Document the grant in the role-handoff log (`/app/admin` has a role-handoff panel for tracking).

**Verify**:
- `RoleGranted` events fire
- The cedant can submit claims (test once with a tiny amount on an active portfolio)
- The premium panel on the cedant dashboard pays a real premium for an approved portfolio through `PremiumDistributor.receivePremium`, without a role revert

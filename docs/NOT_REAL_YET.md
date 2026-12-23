# What is not real yet

One register of everything in the project that is a test fixture, a stand-in, or simply not
connected, with what it would take to close each. It is kept honest by being short and by being
checked against the chain, the database and the code on the date below. Last full check:
**2026-12-15** (main `5817bfe`, Base Sepolia, the production site and its database). If you make
something real, move it out of this file in the same change.

"Testnet" is not on this list. The protocol runs on Base Sepolia; that is what it is, and the
interface says so in those words and no others.

## 0. Which generation the site shows

Two generations are deployed on Base Sepolia, and `contracts/deployments/ACTIVE` names the one
the site, the address book and the subgraph read.

| | Simulation generation (`84532-sim.json`) | Generation 3 (`84532-staging.json`) |
|---|---|---|
| Read by the site | **Yes**, since PR #183 (2026-12-14), by the owner's choice | No |
| Dollar | A mintable test token whose on-chain name is "Mock USDC" (`0xa140…b4D2`); the deposit panel mints 100,000 to any wallet | Circle's testnet USDC (`0x036C…CF7e`) |
| Bordereau oracle | The stand-in (liveness and dispute, no bond) | UMA Optimistic Oracle V3 with a USDC bond |
| Governance | One key owns the stack (`0xf238…97cD`); no Safe, no timelock | Safe 2-of-3 (`0x0969…EF15`) behind a 24-hour timelock (`0xBb31…2c8e`) |
| Activity | The agents of the simulation and the test portfolios | None yet (no deposit) |

The figures on the site (vaults, TVL, claims) are therefore in a test dollar anyone can mint.
Switching back is one line in `ACTIVE`, then `npm run codegen:addressbook` and pointing the
subgraph manifest at the record (`indexer/scripts/point-manifest.mjs`).

## 1. Closed

| What was not real | How it was closed |
|---|---|
| Screening defaulted to a fixture that answered "clear" to everyone | Refused on production. Entities are screened against the official OFAC SDN, OFAC consolidated and UN lists; wallets against Chainalysis's public sanctions oracle on Base. 27 evidential screening runs are recorded |
| E-mail "sent" by a console logger; the AI assessor drafting from a fixture | Both refused on production: e-mail reports "not sent" without a provider, the assessor is idle until Braino is connected |
| Wallet configuration accepted other chains; a "Get Test USDC" button that could not work; unsourced landing figures; invented names and "demo" wording | Base only; the faucet link; sourced figures; the words are gone |
| `MockOracle` deployed and referenced by the vault | Removed from the contracts in generation 3 |
| A bordereau oracle with no bond | `UmaBordereauOracle` deployed in generation 3 against UMA OOv3 on Base Sepolia (the simulation generation still uses the stand-in, see section 0) |
| Governance by one key, a one-hour delay | Generation 3: Safe 2-of-3 and a 24-hour timelock, read on-chain on 2026-12-15 |
| KYC by a licensed provider | Didit is connected in live mode (`/api/kyb/applications/status` reports identity available, test mode off) and the owner has run it end to end |
| The site showed an e-mail user as signed out after a successful sign-in | The server verified sessions with a key only the browser had (`/api/app/me` answered 503 to every token). Fixed on `fix/email-session-server` |

## 2. Open, and only the owner can close it

| What | Evidence | How to close |
|---|---|---|
| The seven operational roles (Underwriting Curator, Sentinel, Claims Committee, KYC Operator, Allocator, Oracle node, Cedant) are held by the simulation's identities on both generations | deployment records; the same addresses appear in `84532-sim.json` and `84532-staging.json` | Name the real holder of each role, fill `contracts/roles.rotation.template.json`, run `node scripts/prepare-role-rotation.mjs --plan <file>`, sign the two batches from the Safe |
| The site's RPC key answers "Monthly capacity limit exceeded" although the account used about 233k compute units this month and none in the last seven days | `/api/observability/health`; Alchemy usage, 2026-12-15 | Raise or remove the capacity limit in Alchemy's billing settings, or give NextBlock its own account. The site works meanwhile on the public endpoint |
| Every e-mail sign-in shows as signed out on production | `/api/app/me` answers 503 | Merge `fix/email-session-server`; setting `NEXT_PUBLIC_SUPABASE_ANON_KEY` on Vercel would also have fixed it |
| A stale offering-terms row for the old vault `0x47b1…` | `/api/app/offering-terms` | Delete it, or tell us to |
| Product claims on the documentation site and in the blog (a 6 to 10% target yield described as illustrative, a minimum cession of about $5m, an issuance cost under $75k) | `app/public/docs/index.html`, `app/content/blog` | Keep them only if they are the real targets, worded as targets |

## 3. Open, and needs someone else

| What | What it is | What it needs |
|---|---|---|
| NAV, risk score, claim assessment, AI fit, strategy simulation | Advisory figures from Braino.ai / WAVENURE. Built and idle. The NAV published today is the protocol's book value from `totalAssets`, labelled as such. No strategy can be published: nobody holds `SIMULATION_ATTESTER_ROLE` | Sandbox URL, signing secret and fixtures from the vendor (`docs/AI_INTEGRATION.md`), then the role granted to their attester |
| E-mail | Sign-in links are sent by Supabase Auth and work. The site's own notifications and the welcome message have never been sent in production (no notification row) | Notifications: a Google app password for the company mailbox on Vercel (`EMAIL_PROVIDER=gmail`), one real send. Welcome message: it runs on Supabase through Resend and needs its key there, or a move to Gmail with a once-only mark in the database |
| Document storage | The pipeline keeps the file in a private bucket and pins only a manifest on IPFS. Nothing has been uploaded in production: 0 portfolio documents, 0 bordereaux, 0 claim evidence files, no storage object | A Pinata key on Vercel, then one real upload by a cedant |
| PEP and adverse media | Commercial datasets | A licence with a provider, wired into the existing adapter slot |
| The legal wrapper and the risk underneath | The vehicle that holds the treaty, and a treaty to hold | Counsel and a cedant; no code makes this real |
| Government bonds bought with the idle cash of the lending market | The accounting is built and tested (`BondReserve`, not deployed yet). On the simulation the bank account is a wallet and the purchases are simulated at the prices of the US Treasury auctions; no bond is bought | A bank and a segregated account, the vehicle it is held in, counsel's answer on the authorisation needed, and confirmation of the 10% level below which bonds are sold (20% in cash at purchase is decided) |

## 4. Open, and buildable without anyone's permission

| What | State today | What it takes |
|---|---|---|
| EU and UK sanctions lists | Built on `feat/eu-uk-sanctions`: the EU consolidated (FSF XML) and UK Sanctions List (FCDO XML) join OFAC and UN; checked live, 92,416 names in about 8 s on a cold load | Merge the branch; move this row to section 1 |
| Treaties and the terms of the capital | `TreatyDesk`, `CapitalTerms`, one market per vault and the screens are built and tested, not deployed. The site says nothing of them. See [TREATIES.md](TREATIES.md) | A new generation (the allocator and the strategies change), handlers in the subgraph, then the texts of the site |
| Partner pools | `PoolListing` and `ExternalPoolVault` are built and tested on a fork, not deployed. No reinsurance pool on Base can be listed as it is: see [PARTNER_POOLS.md](PARTNER_POOLS.md). `AdapterRegistry` is deployed, empty and unused | A partner, a deployment, the screens |
| Base mainnet (8453) | Every guard, the address book, the subgraph and the keepers accept Base Sepolia only | Deferred by the owner (2026-12-10) until the legal side exists |

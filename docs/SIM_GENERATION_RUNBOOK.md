# A new simulation generation, step by step

How generation 5 was deployed on Base Sepolia on 21 December 2026 (ProtocolRoles
`0x9A08851f0354A085700EFA97beb69A9566e42F11`, from block 74425806). The same steps make the
next one. Every command is run from this repository; the keys are the simulation's own
(`keys.map.json` and `.sim-keys.json`, on the operator's machine) and are never printed.
The deployer is the identity `safe-signer-2`: it owns the generation and is its treasury.

The scripts read their key from `PRIVATE_KEY` or `--private-key`; pass it from the key file
through a wrapper that sets it for the child process only and redacts it from the output.

1. **Pause the live agents.** They sign with the same keys: `gh workflow disable sim-keeper.yml`,
   then cancel the run in progress. A cancelled run does not start the next one.
2. **Gas.** The stack costs about 0.001 test ETH, the whole procedure about 0.003. Move test
   ETH from the roster wallets to the deployer if it has less.
3. **Keep the old record.** `cp contracts/deployments/84532-sim.json contracts/deployments/84532-sim-gen<N>.json`.
4. **The stack.** From `contracts/`, first without `--broadcast` (a dry run), then with it:
   `SIM_KEYMAP_JSON="$(cat keys.map.json)" forge script script/DeploySimGeneration.s.sol --rpc-url https://sepolia.base.org --private-key <key> --broadcast --slow`.
   It writes `deployments/84532-sim.json`. `--slow` is needed: the chain refuses a gapped nonce.
   Read back on the chain what matters: the fees of the first vault (`performanceFeeBps`,
   `hurdleBps`, `managementFeeBps`), `ClaimManager.claimsFeeBps`, `ProtocolRoles.treasury`.
5. **Lending.** `DEPLOYMENT_RECORD=deployments/84532-sim.json FEE_RECIPIENT=<deployer> forge script script/DeployLendingLayer.s.sol --rpc-url ... --broadcast --slow`.
6. **Free cash, Multiply and the bond book.** `DEPLOYMENT_RECORD=deployments/84532-sim.json BOND_CUSTODIAN=<deployer> forge script script/DeployLeverageLayer.s.sol --rpc-url ... --broadcast --slow`.
   The custodian is the account that receives the USDC of a bond purchase and returns it at maturity. It approves the BondReserve for USDC, never the market (the simulation does it by itself). On
   the simulation the swarm replaces it with its own identity on the first pass that finds it different.
7. **The simulation attester.** The deployer grants `keccak256("SIMULATION_ATTESTER_ROLE")` on
   ProtocolRoles to the identity `safe-signer-3` (`grantRole`).
8. **Books.** From `packages/sim/`:
   `node --experimental-strip-types src/bin/seed-portfolios.ts --prices <prezzi.json> --map <keys.map.json> --deployment ../../contracts/deployments/84532-sim.json --secret <.sim-keys.json>`.
   It can be run again after a stop. Its state goes to `reports/seed-live-<roles>.json`.
9. **Queues and senior/junior.** `DEPLOYMENT_RECORD=... TRANCHE_VAULTS=<main vault>,<vault of book V06A> forge script script/WireSimGeneration.s.sol --rpc-url ... --private-key <key> --broadcast --slow`.
10. **Strategies.** `node --experimental-strip-types src/bin/publish-strategies.ts --prices ... --map ... --deployment ... --secret ... --state reports/seed-live-<roles>.json`.
11. **Fees and first price.** `src/bin/apply-fees.ts ... --state reports/seed-live-<roles>.json`, then
    `src/bin/lending-run.ts ... --nav-only`. The main vault is empty until the swarm funds it, so
    this first price is zero and Multiply stays closed until a later pass publishes a price.
12. **What the repository keeps.** Copy the seed state to `packages/sim/live/`. Write each strategy's
    sheet to `app/public/strategy-sheets/<address, lowercase>.json` as `JSON.stringify` of its entry in
    `prezzi.json` (its keccak256 is the mandate's `sheetHash`: check one). Then
    `npm run codegen:addressbook`, `node packages/sim/scripts/gen-errors.mjs`.
13. **The index.** In `indexer/`: `node scripts/point-manifest.mjs <first block of the deploy>` (the lowest
    block number in `contracts/broadcast/DeploySimGeneration.s.sol/84532/run-latest.json`), raise the
    version in `package.json`, `npx graph codegen && npx graph build`,
    `npx goldsky subgraph deploy nextblock-protocol/v<N> --path .`.
14. **Switch.** Merge the pull request (the site and the keeper read main). Then move the tag the
    site reads: `npx goldsky subgraph tag create nextblock-protocol/v<N> --tag live` (delete the old
    tag first if the CLI asks), and enable the keeper again:
    `gh workflow enable sim-keeper.yml`, `gh workflow run sim-keeper.yml --ref main -f wait_minutes=0`.
15. **Check.** The first keeper run ends without findings; the site lists the new vaults; the
    nightly report starts a new ledger for the generation.

Found while doing it on 21 December: with a management fee, the capital that can be committed
is a hair under 90% of what was deposited a few seconds earlier (the fee accrues by the second),
so `seed-portfolios` asks the vault for its capacity instead of assuming it.

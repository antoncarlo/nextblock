# Treaties and the terms of the capital

How a treaty gets its capital, how long the capital stays and how the premium is divided. Built
and tested, **not deployed**: it needs a new generation, because the allocator and the strategies
change.

## The pieces

| Contract | What it does |
|---|---|
| `TreatyDesk` | Collects the capital of one treaty for one dedicated vault, outside the vault. The line is written whole or not at all. If the amount is not reached by the date, everyone takes back exactly what they put in. The line is released only once the cover is over, the time to file is over and every claim is decided and paid |
| `CapitalTerms` | One per strategy. Keeps the terms of its investors (none, 3, 6, 9, 12 months), divides what the strategy earns by amount and weight, a loss by amount alone, and refuses a deposit or a treaty that would leave a cover short of its capital before its end |
| `StrategyVault` | Bound once to the two above, before any share exists. From then on money enters only through its terms and backs only treaties |
| `VaultAllocator` | Asks the desk before writing or releasing the line of a treaty vault |
| `LendingSupplyVault` | Refuses a vault whose loan would come back to it, directly or through others |

## Things to know

- **12 months run from the cover.** Until a treaty takes it, a 12-month deposit waits at the lowest
  weight; after the longest wait it can leave. A treaty locks the oldest deposits it needs and no more.
- **The rule on the dates is strict.** Premium earned but not yet paid out raises what short money
  may ask for without raising the cash. A strategy that commits all it can will refuse new short
  money soon after. Keep some cash above the floor.
- **Update.** Call `CapitalTerms.sync()` when a line is written and when a term ends. What was
  earned before the call is divided on the weights of before. Anyone may call it.
- **A renewal without a gap needs a second vault.** The capital of a year answers for its claims
  until the time to file is over, so the same vault can carry the next year only after that. For a
  cover that starts the day the old one ends, open the new treaty on another vault with new capital.
- **Investors confirm once the new raise is open**, when the price of the new year is known, and not
  90 days before. The 90 days are the notice of the company.
- **Close the vault to direct deposits once it is full** with `InsuranceVault.setDepositCap`: who
  deposits directly would share the premium without having taken part in the raise.
- **Limits.** 32 backers for a raise (or fewer, larger ones), 100 holders who stay, 160 open unlock dates.
- **Everything in the terms is a parameter of governance** (`setTerms`, `setLimits`), within
  ceilings. The limits of a strategy are not: they are fixed when it is created.

## Putting it on a testnet generation

1. `script/DeployStack.s.sol` and the lending and strategy scripts, as in [SIM_GENERATION_RUNBOOK.md](SIM_GENERATION_RUNBOOK.md).
2. `script/OpenVaultMarkets.s.sol`: one lending market for every vault without one. Again whenever vaults are added.
3. `script/DeployTreatyLayer.s.sol`: the desk. It writes `treatyDesk` in the record; then `npm run codegen:addressbook`, and the screens appear.
4. For each strategy, before it is published: `script/DeployTreatyLayer.s.sol --sig "runStrategy()"`.
5. For each treaty: a dedicated vault under the allocator, `TreatyDesk.open`, the raise, then the line.

No subgraph handler reads these events yet: the screens read the chain.

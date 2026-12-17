# State of the live simulation generation

What the keeper needs between runs, and nothing secret: which vault and portfolio each test
book uses (`seed-live-<roles>.json`) and which claim each book filed (`claims-live-<roles>.json`),
for the generation whose ProtocolRoles address starts with `<roles>`. Everything here is public
on Base Sepolia. The keys stay in the repository secrets `SIM_KEYS_MAP` and `SIM_KEYS_SECRET`
and are written to a temporary folder only for the duration of a run.

Run by `.github/workflows/sim-keeper.yml` every hour, or by hand:
`packages/sim/scripts/keeper.sh <folder with keys.map.json and .sim-keys.json>`.

## The swarm

`src/bin/swarm.ts` runs in every keeper pass, every hour. Forty investors with different habits (whales,
steady savers, traders, panic sellers, yield chasers, junior and senior buyers, strategy
buyers), the three companies, the syndicate, the keeper and twelve attackers act one
transaction at a time. Each six-hour slot has its own market regime, in turn: calm, bull,
bear, catastrophe, bank run, recovery. Deposits grow toward 100 million test dollars.

It keeps no state of its own: vaults, strategies, senior/junior pools, books, claims and
pending exits are read from the chain. Its wallets are derived from one simulation key, so
they exist wherever the keys do; their gas comes from the roster's wallets. A claim filed by
the swarm carries its plan in the last three digits of its amount (1 false loss, 2 approve
in full, 3 approve half).

An attack is a FINDING when a step the protocol must refuse goes through, or when the
attacker ends richer by more than a dollar; a broken accounting rule (senior/junior split,
cash and shares not backed, queue escrow) is a P0 finding. A run with findings exits with
code 2, so the scheduled job turns red. Each run writes `reports/swarm-<time>-<regime>.json`.

## The term ladder

Four lines of dedicated vaults, named `3-Day Term #n`, `5-Day Term #n`, `10-Day Term #n` and
`15-Day Term #n`. Each vault carries one book of its term. When the book reaches its end, the
next hourly run closes it, opens vault #n+1 of the same line with a new book, seeds it with
the crowd's money, allocates the line, has the company pay the premium, and moves the holders
of #n into #n+1. The last book of every line ends at midnight in Rome between 31 December 2026
and 1 January 2027; after that the holders of the last vaults take their money out. The
ladder is read from the vault names on the chain: nothing is kept between runs.

## The daily report

`src/bin/daily-report.ts`, run by `.github/workflows/sim-daily-report.yml` at 00:05 in Rome,
writes the day that ended to the branch `sim-reports` (folder `daily/`): money on the
platform against the 100 million target, every strategy (value, share price, day and since
launch, composition, whether it takes deposits), the ladder, every vault, who deposited or
withdrew what and when, premiums, claims, gas left, and the swarm's hourly runs (actions
done and refused, the most frequent reasons, attacks and findings). A CSV with every move
and a JSON with all the data go with it. By hand:

`node --experimental-strip-types src/bin/daily-report.ts --deployment ../../contracts/deployments/84532-sim.json --out <folder> [--runs <folder of swarm-*.json>] [--day YYYY-MM-DD] [--map keys.map.json]`

## Flight delays on public data, and the two premium modes

The 3 and 5-day lines of the ladder are parametric flight-delay covers on one of the ten
busiest US airports, read on `data/flight-delays-bts-2024-12.json`: the share of flights
arriving 15 minutes late per day and airport in December 2024, computed from the US
Bureau of Transportation Statistics on-time file (URL and SHA-256 in the file). A day of
the cover is read on the same day of December 2024. Each airport's trigger is its 90th
percentile day; a day past it pays in proportion to how far it went, in full only if every
flight was late. The premium is 1.25 times the expected loss over every window of that
length in the month, paid at once (run-off). When the trigger is broken, the company files
the parametric claim, the evidence hash being the data row.

The 10 and 15-day lines, and half of the other books, are open treaties: a deposit premium
of a fifth at binding, then instalments as the cover runs, as bordereaux are settled. The
other books are run-off: the whole premium at once.

## Runs that do not depend on GitHub's schedule

GitHub often runs scheduled workflows hours late or not at all. Each keeper run starts the
next one 30 minutes after it ends (workflow_dispatch, the one event a workflow may start
for itself), until 1 January 2027 01:00 UTC; the hourly schedule only restarts the chain if
it breaks. From 23:00 UTC the chain also starts the nightly report.

## The lending market

The swarm uses the lending market like its users would. Lenders (steady savers, whales,
yield chasers, senior buyers) supply USDC and take it back, more in a run on the bank.
Borrowers (traders, panic sellers, junior buyers, strategy buyers) buy nbRV of the
market's vault, post it as collateral, borrow a share of what the LTV allows (larger in a
bull market or a catastrophe), repay, and take their collateral back. The keeper accrues
the interest and liquidates what is no longer healthy. Invariants: never more borrowed than
supplied, cash and collateral backed.

## What the nightly report measures

- Coverage: every event of every protocol contract seen on the chain that day and since the
  generation was born, from anyone (agents, people on the site); the events never seen are
  the functions nobody has used yet.
- Economics: what the platform earned (protocol fee on premiums, protocol share of lending
  interest, vault management fees), what the syndicates earned (underwriting fees, strategy
  fees), each investor's money in, out, value today and result (queued shares, collateral
  and debt included), each company's premiums against claims received.
- Ease of use: exits through the queues (median and longest wait), deposits that waited on a
  claim, and the operations refused most often.

The figures build on the previous day's report (a ledger carried in its JSON); the first
report builds them from the birth of the generation.

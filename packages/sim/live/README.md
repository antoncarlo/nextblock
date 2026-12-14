# State of the live simulation generation

What the keeper needs between runs, and nothing secret: which vault and portfolio each test
book uses (`seed-live-<roles>.json`) and which claim each book filed (`claims-live-<roles>.json`),
for the generation whose ProtocolRoles address starts with `<roles>`. Everything here is public
on Base Sepolia. The keys stay in the repository secrets `SIM_KEYS_MAP` and `SIM_KEYS_SECRET`
and are written to a temporary folder only for the duration of a run.

Run by `.github/workflows/sim-keeper.yml` every six hours, or by hand:
`packages/sim/scripts/keeper.sh <folder with keys.map.json and .sim-keys.json>`.

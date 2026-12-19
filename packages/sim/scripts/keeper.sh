#!/usr/bin/env bash
# The simulation generation, kept running. Every run (hourly from GitHub Actions): the
# vault NAV is republished (the lending market stops pricing collateral after a day), every
# claim is advanced as far as its window allows, and the swarm acts: the term ladder kept
# on cover, premiums paid, then investors, companies and attackers. Once a day: the lending
# desk and the bad actor go again.
#
#   packages/sim/scripts/keeper.sh <folder with keys.map.json and .sim-keys.json>
#
# The keys never leave the folder given: the programs read them from there.
#
# Optional environment:
#   SIM_STATE_DIR  where the seed and claims state live (default: packages/sim/live)
#   SIM_LOG_DIR    where the log goes (default: packages/sim/reports)
#   SIM_DAILY      1 runs the daily part, 0 skips it; unset decides from a marker file
#   SIM_SWARM_ACTIONS, SIM_SWARM_MINUTES   size of the swarm's run (default 40 actions, 20 minutes)
#   SIM_REPORT_DIR where the swarm writes its JSON report (default: packages/sim/reports)
# Exits non-zero when a step fails, so a scheduler sees it.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
KEYS="$1"
DEP="$HERE/../../contracts/deployments/84532-sim.json"
ROLES="$(node -e "console.log(require(process.argv[1]).protocolRoles.slice(2,10))" "$DEP")"
STATE="${SIM_STATE_DIR:-$HERE/live}"
LOGS="${SIM_LOG_DIR:-$HERE/reports}"
mkdir -p "$LOGS"
SEED="$STATE/seed-live-$ROLES.json"
CLAIMS="$STATE/claims-live-$ROLES.json"
LOG="$LOGS/keeper-$(date +%Y-%m-%d).log"
DAY="$LOGS/keeper-last-daily"
export BASE_SEPOLIA_RPC_URL="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
FAILED=0
run() {
  (cd "$HERE" && node --experimental-strip-types "src/bin/$1" --map "$KEYS/keys.map.json" --deployment "$DEP" --secret "$KEYS/.sim-keys.json" "${@:2}") >> "$LOG" 2>&1 || {
    echo "step failed: $1 ${*:2}" >> "$LOG"
    FAILED=1
  }
}
{
  echo; echo "=== $(date -Is) keeper"
} >> "$LOG"
# The fee schedule of the business plan: set once, then only read.
run apply-fees.ts --state "$SEED"
run lending-run.ts --nav-only
run claims-run.ts --state "$SEED" --claims "$CLAIMS"
# The crowd: investors, companies and attackers, in the market regime of this six-hour slot.
run swarm.ts --state "$SEED" --actions "${SIM_SWARM_ACTIONS:-40}" --minutes "${SIM_SWARM_MINUTES:-20}"
if [ "${SIM_DAILY:-}" = "1" ]; then
  DAILY=1
elif [ "${SIM_DAILY:-}" = "0" ]; then
  DAILY=0
elif [ ! -f "$DAY" ] || [ "$(cat "$DAY")" != "$(date +%Y-%m-%d)" ]; then
  DAILY=1
else
  DAILY=0
fi
if [ "$DAILY" = "1" ]; then
  run lending-run.ts
  run attack.ts --state "$SEED"
  date +%Y-%m-%d > "$DAY"
fi
grep -E "FINDING|stopped|step failed|^regime" "$LOG" | tail -8
exit "$FAILED"

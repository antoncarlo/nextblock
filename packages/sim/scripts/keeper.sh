#!/usr/bin/env bash
# The simulation generation, kept running. Every run: the vault NAV is republished (the
# lending market stops pricing collateral after a day) and every claim is advanced as far
# as its window allows. Once a day: the lending desk and the bad actor go again.
#
#   packages/sim/scripts/keeper.sh <folder with keys.map.json and .sim-keys.json>
#
# The keys never leave this machine: the programs read them from the folder given.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
KEYS="$1"
DEP="$HERE/../../contracts/deployments/84532-sim.json"
ROLES="$(node -e "console.log(require(process.argv[1]).protocolRoles.slice(2,10))" "$DEP")"
SEED="$HERE/reports/seed-live-$ROLES.json"
CLAIMS="$HERE/reports/claims-live-$ROLES.json"
LOG="$HERE/reports/keeper-$(date +%Y-%m-%d).log"
DAY="$HERE/reports/keeper-last-daily"
export BASE_SEPOLIA_RPC_URL="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
run() { (cd "$HERE" && node --experimental-strip-types "src/bin/$1" --map "$KEYS/keys.map.json" --deployment "$DEP" --secret "$KEYS/.sim-keys.json" "${@:2}") >> "$LOG" 2>&1; }
{
  echo; echo "=== $(date -Is) keeper"
} >> "$LOG"
run lending-run.ts --nav-only
run claims-run.ts --state "$SEED" --claims "$CLAIMS"
if [ ! -f "$DAY" ] || [ "$(cat "$DAY")" != "$(date +%Y-%m-%d)" ]; then
  run lending-run.ts
  run attack.ts --state "$SEED"
  date +%Y-%m-%d > "$DAY"
fi
grep -E "FINDING|stopped" "$LOG" | tail -5

"use client";

import { useState } from "react";
import { FilterChips } from "@/components/ui/FilterChips";
import { WatchlistToggle } from "@/components/ui/Watch";
import { useWatchlist } from "@/hooks/useWatchlist";
import { watchedRows } from "@/lib/watchlist";
import { StrategyHero } from "@/components/strategy/StrategyUi";
import { StrategyCatalogue } from "@/components/strategy/StrategyCatalogue";
import { useStrategies } from "@/hooks/useStrategies";
import { countByStatus, strategyTotals, type StrategyFilter, type StrategySort } from "@/lib/strategy/figures";
import { formatUSDCCompact } from "@/lib/formatting";

const FILTERS: { id: StrategyFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "live", label: "Live" },
  { id: "funding", label: "In funding" },
  { id: "refunding", label: "Refunding" },
];

const SORTS: { id: StrategySort; label: string }[] = [
  { id: "aum", label: "AUM" },
  { id: "capacity", label: "Capacity left" },
  { id: "cash", label: "Cash share" },
  { id: "vaults", label: "Vaults held" },
  { id: "name", label: "Name" },
];

/** I-2: every published strategy, with what the contracts say about them, filtered and sorted. */
export default function StrategiesPage() {
  const { deployed, rows } = useStrategies();
  const [status, setStatus] = useState<StrategyFilter>("all");
  const [sortBy, setSortBy] = useState<StrategySort>("aum");
  const [watchedOnly, setWatchedOnly] = useState(false);
  const { list } = useWatchlist();
  const published = rows.filter((r) => r.status !== "draft");
  const t = strategyTotals(rows);
  const counts = countByStatus(published);

  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#FAFAF8" }}>
      <StrategyHero
        crumbs={[{ label: "Market", href: "/app" }, { label: "Strategies" }]}
        title="Strategies"
        subtitle="A strategy holds several vaults under one syndicate's mandate, fixed on-chain when it is created: maximum weight per vault, cash floor, fees and caps. You hold nbST; the strategy holds the vaults."
        stats={
          deployed
            ? [
                { label: "Live", value: String(t.live), origin: "ON-CHAIN" },
                { label: "In funding", value: String(t.funding), origin: "ON-CHAIN" },
                { label: "AUM", value: formatUSDCCompact(t.aum), origin: "ON-CHAIN" },
                { label: "Capacity left", value: formatUSDCCompact(t.capacity), origin: "COMPUTED" },
                { label: "Vaults used", value: String(t.vaults), origin: "ON-CHAIN" },
              ]
            : []
        }
      />
      <div className="mx-auto flex flex-col gap-5" style={{ maxWidth: 1200, padding: "32px 32px 64px" }}>
        {published.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <FilterChips
                label="Filter strategies by state"
                chips={FILTERS.map((f) => ({ ...f, count: counts[f.id] }))}
                value={status}
                onChange={setStatus}
              />
              <WatchlistToggle count={watchedRows(published, list).length} on={watchedOnly} onChange={setWatchedOnly} />
            </div>
            <label className="glass-pill inline-flex items-center gap-2 text-xs text-gray-600" style={{ padding: "4px 10px", borderRadius: 999 }}>
              Sort by
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as StrategySort)}
                className="bg-transparent text-xs font-semibold text-gray-900 focus:outline-none"
                aria-label="Sort strategies"
              >
                {SORTS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <StrategyCatalogue status={status} sortBy={sortBy} watchedOnly={watchedOnly} />
      </div>
    </div>
  );
}

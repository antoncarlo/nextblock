"use client";

import Link from "next/link";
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
  { id: "funding", label: "Collecting deposits" },
  { id: "refunding", label: "Giving deposits back" },
];

const SORTS: { id: StrategySort; label: string }[] = [
  { id: "aum", label: "Amount held" },
  { id: "capacity", label: "Room left" },
  { id: "cash", label: "Free cash" },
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
    <>
      <StrategyHero
        crumbs={[{ label: "the Market", href: "/app" }, { label: "Strategies" }]}
        title="Strategies"
        subtitle="A strategy holds several vaults under terms its Syndicate fixed when it was created: the most it may put in one vault, its floor of free cash, its fees and its size. You hold shares of the strategy, and the strategy holds the vaults."
        stats={
          deployed
            ? [
                { label: "Live", value: String(t.live), origin: "ON-CHAIN" },
                { label: "Collecting deposits", value: String(t.funding), origin: "ON-CHAIN" },
                { label: "Held", value: formatUSDCCompact(t.aum), origin: "ON-CHAIN" },
                { label: "Still open", value: formatUSDCCompact(t.capacity), origin: "COMPUTED" },
                { label: "Vaults used", value: String(t.vaults), origin: "ON-CHAIN" },
              ]
            : []
        }
      />
      <div className="nb-wrap nb-body nb-stack">
        {published.length > 0 && (
          <div className="nb-toolbar">
            <div className="nb-toolbar__group">
              <FilterChips
                label="Filter strategies by state"
                chips={FILTERS.map((f) => ({ ...f, count: counts[f.id] }))}
                value={status}
                onChange={setStatus}
              />
              <WatchlistToggle count={watchedRows(published, list).length} on={watchedOnly} onChange={setWatchedOnly} />
            </div>
            <label className="nb-toolbar__sort">
              <span>Sort by</span>
              <select className="nb-control" value={sortBy} onChange={(e) => setSortBy(e.target.value as StrategySort)}>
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
        <section className="nb-card nb-card--row">
          <div>
            <h2 className="nb-h2">Multiply</h2>
            <p className="nb-card__lead">
              A leveraged position on one vault, kept at its target for you. It earns the vault&apos;s return on the whole
              position, less the interest on the loan, and bears its losses on the whole position too.
            </p>
          </div>
          <Link href="/app/multiply" className="nb-btn nb-btn--secondary">
            Open Multiply
          </Link>
        </section>
        <section className="nb-card nb-card--row">
          <div>
            <h2 className="nb-h2">Borrow</h2>
            <p className="nb-card__lead">
              Post the shares of a vault as collateral and borrow USDC against them. The shares stay yours; the loan
              carries interest and can be liquidated if the shares lose value.
            </p>
          </div>
          <Link href="/app/borrow" className="nb-btn nb-btn--secondary">
            Open Borrow
          </Link>
        </section>
      </div>
    </>
  );
}

"use client";

import Link from "next/link";
import { useState } from "react";
import { useAccount } from "wagmi";
import { FilterChips } from "@/components/ui/FilterChips";
import { OriginChip } from "@/components/ui/OriginChip";
import { StatusPill, StrategyHero, pct } from "@/components/strategy/StrategyUi";
import { useIsCurator, useStrategies } from "@/hooks/useStrategies";
import {
  cashShareBps,
  countByStatus,
  filterStrategies,
  fundingProgressBps,
  groupStrategies,
  sharePrice,
  type StrategyFilter,
  type StrategyRow,
} from "@/lib/strategy/figures";

const FILTERS: { id: StrategyFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "live", label: "Live" },
  { id: "funding", label: "In funding" },
  { id: "draft", label: "Draft" },
  { id: "refunding", label: "Refunding" },
];
import { formatUSDC, formatUSDCCompact } from "@/lib/formatting";

/** S-1: the syndicate's strategies, by status, and the way into the Builder. */
export default function SyndicateHome() {
  const { address: user } = useAccount();
  const isCurator = useIsCurator(user);
  const { deployed, rows, isLoading } = useStrategies();
  const mine = rows.filter((r) => user && r.syndicate?.toLowerCase() === user.toLowerCase());
  const aum = mine.reduce((s, r) => s + (r.nav ?? 0n), 0n);
  const [filter, setFilter] = useState<StrategyFilter>("all");
  const counts = countByStatus(mine);
  const shown = filterStrategies(mine, filter);

  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#FAFAF8" }}>
      <StrategyHero
        crumbs={[{ label: "Syndicate" }, { label: "My strategies" }]}
        title="My strategies"
        subtitle="Each strategy holds vaults under its own mandate, fixed when it is created. A different mandate is a new strategy: clone and change one parameter, never edit."
        stats={
          user && deployed
            ? [
                { label: "Strategies", value: String(mine.length), origin: "ON-CHAIN" },
                { label: "Live", value: String(mine.filter((r) => r.status === "live").length), origin: "ON-CHAIN" },
                { label: "In funding", value: String(mine.filter((r) => r.status === "funding").length), origin: "ON-CHAIN" },
                { label: "Drafts", value: String(mine.filter((r) => r.status === "draft").length), origin: "ON-CHAIN" },
                { label: "AUM", value: formatUSDCCompact(aum), origin: "ON-CHAIN" },
              ]
            : []
        }
        actions={
          isCurator ? (
            <Link href="/app/syndicate/strategy/new" className="glass-btn glass-btn-primary">
              New strategy
            </Link>
          ) : undefined
        }
      />
      <div className="mx-auto flex flex-col gap-6" style={{ maxWidth: 1200, padding: 32 }}>
        {!deployed && (
          <p className="glass-note glass-note-info p-4 text-sm">
            The strategy factory is not deployed on this network yet. The Builder opens as soon as it is.
          </p>
        )}
        {deployed && !user && <p className="text-sm text-gray-600">Connect the syndicate wallet to see its strategies.</p>}
        {deployed && user && isCurator === false && (
          <p className="glass-note glass-note-warn p-4 text-sm">
            This wallet does not hold the syndicate role (UNDERWRITING_CURATOR_ROLE), so it cannot create strategies. Apply as a
            Syndicate first.
          </p>
        )}
        {deployed && user && !isLoading && mine.length === 0 && isCurator && (
          <p className="text-sm text-gray-600">No strategy yet. Start one with New strategy.</p>
        )}
        {mine.length > 0 && (
          <FilterChips
            label="Filter strategies by state"
            chips={FILTERS.map((f) => ({ ...f, count: counts[f.id] }))}
            value={filter}
            onChange={setFilter}
          />
        )}
        {mine.length > 0 && shown.length === 0 && (
          <p className="text-sm text-gray-600">No strategy in this state.</p>
        )}
        {groupStrategies(shown).map((g) => (
          <section key={g.status}>
            <p className="section-label" style={{ marginBottom: 12 }}>{g.title}</p>
            <div className="grid gap-4 md:grid-cols-3">
              {g.rows.map((r) => (
                <StrategyCard key={r.address} r={r} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function StrategyCard({ r }: { r: StrategyRow }) {
  const price = sharePrice(r.nav, r.supply);
  return (
    <div className="glass-tile flex flex-col gap-3 p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 17, color: "#0F1218" }}>{r.name ?? "Not read"}</p>
          <p className="text-xs text-gray-500">{r.symbol}</p>
        </div>
        <StatusPill status={r.status} />
      </div>
      <dl className="grid grid-cols-2 gap-2 text-xs">
        <div>
          <dt className="text-gray-500">NAV</dt>
          <dd className="font-mono text-gray-900">{r.nav === null ? "—" : formatUSDCCompact(r.nav)}</dd>
        </div>
        <div>
          <dt className="text-gray-500">USDC per nbST</dt>
          <dd className="font-mono text-gray-900">{price === null ? "—" : formatUSDC(price)}</dd>
        </div>
        <div>
          <dt className="text-gray-500">Cash / floor</dt>
          <dd className="font-mono text-gray-900">{pct(cashShareBps(r.idle, r.nav))} / {pct(r.mandate?.bufferFloorBps)}</dd>
        </div>
        <div>
          <dt className="text-gray-500">{r.status === "funding" ? "Of soft cap" : "Vaults"}</dt>
          <dd className="font-mono text-gray-900">
            {r.status === "funding" ? pct(fundingProgressBps(r.nav, r.mandate?.softCap)) : `${r.heldVaults?.length ?? "—"} of ${r.mandate?.maxVaults ?? "—"}`}
          </dd>
        </div>
      </dl>
      <div className="flex items-center justify-between">
        <OriginChip origin="ON-CHAIN" />
        <div className="flex gap-2">
          <Link
            href={`/app/syndicate/strategy/new?from=${r.address}`}
            className="glass-btn glass-btn-secondary glass-btn-sm"
            title="A new strategy with this mandate as the starting point: change what differs, the original stays as it is"
          >
            Clone
          </Link>
          <Link href={`/app/syndicate/strategy/${r.address}`} className="glass-btn glass-btn-secondary glass-btn-sm">
            Open
          </Link>
        </div>
      </div>
    </div>
  );
}


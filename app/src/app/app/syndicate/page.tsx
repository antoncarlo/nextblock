"use client";

import Link from "next/link";
import { useState } from "react";
import { useAccount } from "wagmi";
import { FilterChips } from "@/components/ui/FilterChips";
import { Empty } from "@/components/nb/ui";
import { useSignIn } from "@/components/nb/SignIn";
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
  { id: "funding", label: "Collecting deposits" },
  { id: "draft", label: "Draft" },
  { id: "refunding", label: "Giving deposits back" },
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
  const { openSignIn } = useSignIn();

  return (
    <>
      <StrategyHero
        crumbs={[{ label: "the workspace", href: "/app/syndicates/dashboard" }, { label: "My strategies" }]}
        title="My strategies"
        subtitle="Each strategy holds vaults under its own terms, fixed when it is created. Different terms are a new strategy: copy one and change what differs."
        stats={
          user && deployed
            ? [
                { label: "Strategies", value: String(mine.length), origin: "ON-CHAIN" },
                { label: "Live", value: String(mine.filter((r) => r.status === "live").length), origin: "ON-CHAIN" },
                { label: "Collecting deposits", value: String(mine.filter((r) => r.status === "funding").length), origin: "ON-CHAIN" },
                { label: "Drafts", value: String(mine.filter((r) => r.status === "draft").length), origin: "ON-CHAIN" },
                { label: "Held", value: formatUSDCCompact(aum), origin: "ON-CHAIN" },
              ]
            : []
        }
        actions={
          isCurator ? (
            <Link href="/app/syndicate/strategy/new" className="nb-btn nb-btn--ondark">
              New strategy
            </Link>
          ) : undefined
        }
      />
      <div className="nb-wrap nb-body nb-stack">
        {!deployed && (
          <Empty title="Strategies are not open on this network yet">The builder opens here as soon as they are.</Empty>
        )}
        {deployed && !user && (
          <Empty title="Sign in to see your strategies">
            <button type="button" className="nb-btn nb-btn--primary" onClick={() => openSignIn()}>
              Sign in
            </button>
          </Empty>
        )}
        {deployed && user && isCurator === false && (
          <Empty title="This wallet is not a Syndicate">
            Only a Syndicate can create strategies.{" "}
            <Link href="/app/apply" className="nb-link">
              Get access
            </Link>
          </Empty>
        )}
        {deployed && user && !isLoading && mine.length === 0 && isCurator && (
          <Empty title="No strategy yet">Start one with New strategy, above.</Empty>
        )}
        {mine.length > 0 && (
          <FilterChips
            label="Filter strategies by state"
            chips={FILTERS.map((f) => ({ ...f, count: counts[f.id] }))}
            value={filter}
            onChange={setFilter}
          />
        )}
        {mine.length > 0 && shown.length === 0 && <Empty title="No strategy in this state" />}
        {groupStrategies(shown).map((g) => (
          <section key={g.status} className="nb-group">
            <h2 className="nb-h2">{g.title}</h2>
            <div className="nb-grid3">
              {g.rows.map((r) => (
                <StrategyCard key={r.address} r={r} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

function StrategyCard({ r }: { r: StrategyRow }) {
  const price = sharePrice(r.nav, r.supply);
  return (
    <article className="nb-card nb-scard">
      <div className="nb-card__head nb-card__head--wrap">
        <h3 className="nb-h3">{r.name ?? "Not read"}</h3>
        <StatusPill status={r.status} />
      </div>
      <dl className="nb-rows">
        <div>
          <dt>Value</dt>
          <dd>{r.nav === null ? "Not read" : formatUSDCCompact(r.nav)}</dd>
        </div>
        <div>
          <dt>One {r.symbol ?? "share"}</dt>
          <dd>{price === null ? "Not read" : formatUSDC(price)}</dd>
        </div>
        <div>
          <dt>Free cash, floor</dt>
          <dd>
            {pct(cashShareBps(r.idle, r.nav))}, floor {pct(r.mandate?.bufferFloorBps)}
          </dd>
        </div>
        <div>
          <dt>{r.status === "funding" ? "Of the amount to start" : "Vaults"}</dt>
          <dd>
            {r.status === "funding" ? pct(fundingProgressBps(r.nav, r.mandate?.softCap)) : `${r.heldVaults?.length ?? "not read"} of ${r.mandate?.maxVaults ?? "not read"}`}
          </dd>
        </div>
      </dl>
      <div className="nb-actions nb-actions--flush">
        <Link href={`/app/syndicate/strategy/${r.address}`} className="nb-btn nb-btn--secondary nb-btn--sm">
          Open
        </Link>
        <Link href={`/app/syndicate/strategy/new?from=${r.address}`} className="nb-btn nb-btn--secondary nb-btn--sm">
          Copy as new
        </Link>
      </div>
    </article>
  );
}

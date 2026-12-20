"use client";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useAccount } from "wagmi";
import { useVaultAddresses, useUserPositions } from "@/hooks/useVaultData";
import { useProtocolAccess } from "@/hooks/useProtocolAccess";
import { useMarketVaults } from "@/hooks/useMarketVaults";
import { useWhitelistedCount, WHITELISTED_CAP } from "@/hooks/useWhitelistedCount";
import { useOfferingTerms } from "@/hooks/useOfferingTerms";
import { MarketTable } from "@/components/market/MarketTable";
import { MarketFilters, MarketSegmented, MARKET_VIEWS } from "@/components/market/MarketControls";
import { MarketCards } from "@/components/market/MarketCards";
import { useStrategies } from "@/hooks/useStrategies";
import { StrategyCatalogue } from "@/components/strategy/StrategyCatalogue";
import { WATCHLIST_EMPTY, WatchlistToggle } from "@/components/ui/Watch";
import { useWatchlist } from "@/hooks/useWatchlist";
import { watchedRows } from "@/lib/watchlist";
import { OriginChip } from "@/components/ui/OriginChip";
import { useSelectedTab } from "@/components/ui/PageTabs";
import { filterMarket, filterOptions, heldByCount, marketTotals, whitelistedLabel, type MarketFilter } from "@/lib/market/figures";
import { formatUSDCCompact } from "@/lib/formatting";
import { useWalletRole, useActiveRole } from "@/components/shared/WalletRoleIndicator";
import Link from "next/link";

// ─── Vault list for the reinsurer and syndicate views ─────────────────────────
function VaultList() {
  const { data: vaultAddresses, isLoading, error } = useVaultAddresses();
  const { rows, isLoading: rowsLoading } = useMarketVaults(vaultAddresses as readonly `0x${string}`[] | undefined);
  const { terms } = useOfferingTerms();
  if (error) return <VaultsFailed />;
  return (
    <div className="card-institutional overflow-hidden">
      <MarketTable rows={rows} loading={isLoading || rowsLoading} terms={terms} empty="No vault has been deployed yet." />
    </div>
  );
}

function VaultsFailed() {
  return (
    <div className="card-institutional" style={{ padding: "40px", textAlign: "center", borderColor: "rgba(220,38,38,0.2)", background: "rgba(254,242,242,0.5)" }}>
      <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "14px", fontWeight: 500, color: "#991B1B" }}>Failed to load vaults</p>
      <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "12px", color: "#B91C1C", marginTop: "4px" }}>The vault factory could not be read. Try again in a moment.</p>
    </div>
  );
}

// ─── Hero condiviso ───────────────────────────────────────────────────────────
function Hero({ label, title, subtitle, stats, ctas, badge }: {
  label: string; title: string; subtitle: string; badge?: React.ReactNode;
  stats: { label: string; value: string }[];
  ctas: { label: string; href: string; primary?: boolean }[];
}) {
  return (
    <div data-track-section="app_hero" className="relative overflow-hidden" style={{ background: "linear-gradient(135deg, #0F1218 0%, #1B3A6B 100%)", padding: "64px 32px 72px" }}>
      <div className="absolute inset-0" style={{ backgroundImage: "url('/ships-illustration.jpg')", backgroundSize: "cover", backgroundPosition: "center 40%", opacity: 0.12 }} />
      <div className="absolute inset-0" style={{ background: "linear-gradient(to right, rgba(15,18,24,0.95) 0%, rgba(27,58,107,0.7) 100%)" }} />
      <div className="relative z-10 mx-auto" style={{ maxWidth: "1200px" }}>
        <div className="flex flex-wrap items-start justify-between gap-3" style={{ marginBottom: "12px" }}>
          <p className="section-label" style={{ color: "rgba(255,255,255,0.45)", margin: 0 }}>{label}</p>
          {badge}
        </div>
        <h1 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "clamp(28px, 4vw, 44px)", fontWeight: 400, color: "#FFFFFF", lineHeight: 1.15, marginBottom: "16px" }}>{title}</h1>
        <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "15px", color: "rgba(255,255,255,0.6)", maxWidth: "520px", lineHeight: 1.6, marginBottom: "36px" }}>{subtitle}</p>
        {stats.length > 0 && (
          <div className="flex flex-wrap gap-10" style={{ marginBottom: ctas.length > 0 ? "36px" : "0" }}>
            {stats.map(s => (
              <div key={s.label}>
                <div style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "30px", fontWeight: 400, color: "#FFFFFF", lineHeight: 1, marginBottom: "4px" }}>{s.value}</div>
                <div style={{ fontFamily: "'Inter', sans-serif", fontSize: "11px", fontWeight: 500, letterSpacing: "0.1em", textTransform: "uppercase", color: "rgba(255,255,255,0.4)" }}>{s.label}</div>
              </div>
            ))}
          </div>
        )}
        {ctas.length > 0 && (
          <div className="flex flex-wrap gap-4">
            {ctas.map(cta => (
              <Link key={cta.label} href={cta.href} style={{ display: "inline-block", padding: "12px 28px", background: cta.primary ? "#C9A84C" : "rgba(255,255,255,0.12)", color: "#FFFFFF", borderRadius: "50px", fontFamily: "'Inter', sans-serif", fontSize: "14px", fontWeight: 600, textDecoration: "none", border: cta.primary ? "none" : "1px solid rgba(255,255,255,0.2)" }}>
                {cta.label}
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Quick Actions ────────────────────────────────────────────────────────────
const ACTION_ICONS: Record<string, React.ReactNode> = {
  "Create Vault": (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1B3A6B" strokeWidth="1.5">
      <rect x="3" y="3" width="18" height="18" rx="3"/><path d="M12 8v8M8 12h8"/>
    </svg>
  ),
  "Deploy Vault": (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1B3A6B" strokeWidth="1.5">
      <rect x="3" y="3" width="18" height="18" rx="3"/><path d="M12 8v8M8 12h8"/>
    </svg>
  ),
  "Deposit Premium": (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1B3A6B" strokeWidth="1.5">
      <circle cx="12" cy="12" r="9"/><path d="M12 8v4l3 3"/>
    </svg>
  ),
  "View Analytics": (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1B3A6B" strokeWidth="1.5">
      <path d="M3 3v18h18"/><path d="M7 16l4-4 4 4 4-6"/>
    </svg>
  ),
  "My Dashboard": (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1B3A6B" strokeWidth="1.5">
      <rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/>
      <rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>
    </svg>
  ),
  "All Syndicates": (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1B3A6B" strokeWidth="1.5">
      <circle cx="9" cy="7" r="4"/>
      <path d="M3 21v-2a4 4 0 014-4h4a4 4 0 014 4v2"/>
      <path d="M16 3.13a4 4 0 010 7.75M21 21v-2a4 4 0 00-3-3.87"/>
    </svg>
  ),
  "Strategy Builder": (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1B3A6B" strokeWidth="1.5">
      <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>
    </svg>
  ),
};

function QuickActions({ actions }: { actions: { icon: string; title: string; desc: string; href: string }[] }) {
  return (
    <div style={{ backgroundColor: "#F2F1EE", borderBottom: "1px solid rgba(0,0,0,0.06)", padding: "32px" }}>
      <div className="mx-auto grid grid-cols-1 md:grid-cols-4 gap-4" style={{ maxWidth: "1200px" }}>
        {actions.map(a => (
          <Link
            key={a.title}
            href={a.href}
            className="card-institutional"
            style={{ display: "block", padding: "24px", textDecoration: "none" }}
          >
            <div style={{
              width: "36px", height: "36px", borderRadius: "8px",
              background: "rgba(27,58,107,0.07)",
              display: "flex", alignItems: "center", justifyContent: "center",
              marginBottom: "14px",
            }}>
              {ACTION_ICONS[a.title] ?? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1B3A6B" strokeWidth="1.5">
                  <circle cx="12" cy="12" r="9"/>
                </svg>
              )}
            </div>
            <div style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "15px", fontWeight: 400, color: "#0F1218", marginBottom: "6px" }}>
              {a.title}
            </div>
            <div style={{ fontFamily: "'Inter', sans-serif", fontSize: "12px", color: "#6B7280", lineHeight: 1.5 }}>
              {a.desc}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

// ─── Vista Investor / Non connesso: the Market (I-1) ──────────────────────────
function InvestorView() {
  const access = useProtocolAccess();
  const { address } = useAccount();
  const { data: vaultAddrs, isLoading: addrsLoading, error: addrsError } = useVaultAddresses();
  const vaults = vaultAddrs as readonly `0x${string}`[] | undefined;
  const { data: positions } = useUserPositions(vaultAddrs, address);
  const { rows, isLoading: rowsLoading } = useMarketVaults(vaults);
  const { count: whitelisted } = useWhitelistedCount();
  const totals = marketTotals(rows);
  const strategies = useStrategies();
  const strategiesLive = strategies.rows.filter((r) => r.status === "live").length;
  const strategiesFunding = strategies.rows.filter((r) => r.status === "funding").length;

  // Hero figures come from the vault reads; none is shown before they land.
  // A total over fewer vaults than exist says so: it is not the market's figure.
  const tvlNote = totals.read < totals.total ? ` (${totals.read} of ${totals.total} vaults read)` : "";
  const capNote = totals.capUnread > 0 ? ` (${totals.capUnread} not read)` : "";
  const heroStats = [
    ...(totals.tvl !== null && !rowsLoading
      ? [
          { label: "Vaults live", value: `${totals.live} of ${totals.total}` },
          { label: "Vault TVL" + tvlNote, value: formatUSDCCompact(totals.tvl) },
          {
            label: "Capacity open" + capNote,
            value: totals.capacityOpen !== null
              ? formatUSDCCompact(totals.capacityOpen) + (totals.uncapped > 0 ? ` + ${totals.uncapped} uncapped` : "")
              : totals.uncapped > 0 ? "No cap set" : "—",
          },
        ]
      : []),
    ...(strategies.deployed && !strategies.isLoading && strategies.rows.length > 0
      ? [{ label: "Strategies live", value: strategiesFunding ? `${strategiesLive} + ${strategiesFunding} in funding` : String(strategiesLive) }]
      : []),
    ...(whitelisted !== null ? [{ label: "Whitelisted LPs", value: whitelistedLabel(whitelisted, WHITELISTED_CAP) }] : []),
  ];

  const [nudgeDismissed, setNudgeDismissed] = useState(false);
  useEffect(() => {
    try {
      // eslint-disable-next-line
      setNudgeDismissed(localStorage.getItem('nb-lp-nudge-dismissed') === '1');
    } catch {
      // localStorage disabled — show the nudge, it is harmless.
    }
  }, []);
  // "Make your first deposit" is only true until there IS a first deposit:
  // every even index of the positions batch is a balanceOf result.
  const hasPosition = Boolean(
    positions?.some((r, i) => i % 2 === 0 && r.status === 'success' && (r.result as bigint) > 0n),
  );
  const showApprovedNudge =
    access.status === 'onchain' && access.isCompliantLP && !nudgeDismissed && !hasPosition;

  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#FAFAF8" }}>
      {/* Whitelist-approved LPs get pulled straight to the first deposit. */}
      {showApprovedNudge && (
        <div style={{ background: "#F0FDF4", borderBottom: "1px solid #BBF7D0", padding: "12px 32px" }}>
          <div className="mx-auto flex flex-wrap items-center justify-between gap-3" style={{ maxWidth: "1200px" }}>
            <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "13px", color: "#166534", margin: 0 }}>
              <strong>You are approved as an Institutional LP</strong> — your wallet is whitelisted on the ComplianceRegistry. Pick a vault below and make your first USDC deposit.
            </p>
            <button
              type="button"
              onClick={() => {
                setNudgeDismissed(true);
                try { localStorage.setItem('nb-lp-nudge-dismissed', '1'); } catch { /* no-op */ }
              }}
              style={{ fontSize: "12px", color: "#166534", background: "none", border: "none", cursor: "pointer", textDecoration: "underline" }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      <Hero
        label="Market · Products"
        title="Syndicate-Managed Reinsurance Vaults"
        subtitle="Whitelisted LPs deposit USDC into vaults that back ceded reinsurance portfolios, and hold nbRV shares. Returns come from earned premium net of claims, driven by insured events rather than market direction. Strategies hold several vaults under one syndicate's mandate."
        stats={heroStats}
        ctas={[]}
        badge={
          heroStats.length > 0 ? (
            <span className="flex items-center gap-2" style={{ fontSize: 11, color: "rgba(255,255,255,0.55)" }}>
              <OriginChip origin="ON-CHAIN" title="TVL, capacity and status read from the vault contracts" />
              {whitelisted !== null && <OriginChip origin="INDEXED" title="Whitelisted LPs counted from the compliance registry events" />}
            </span>
          ) : undefined
        }
      />
      <Suspense fallback={null}>
        <MarketBody rows={rows} loading={addrsLoading || rowsLoading} failed={Boolean(addrsError)} />
      </Suspense>
      {/* CTA Apply */}
      <div data-track-section="insurer_cta" style={{ padding: "48px 32px", textAlign: "center" }}>
        <p style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "22px", color: "#1B3A6B", marginBottom: "8px" }}>Are you a reinsurer or an underwriting manager?</p>
        <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "14px", color: "#6B7280", marginBottom: "24px" }}>Apply to cede a reinsurance portfolio as a Reinsurer, or to manage a vault as a Syndicate.</p>
        <Link href="/app/apply" className="glass-btn glass-btn-primary">
          Apply now
        </Link>
      </div>
    </div>
  );
}

/** Segmented control, filters, the explainer cards and the two catalogues. */
function MarketBody({ rows, loading, failed }: { rows: ReturnType<typeof useMarketVaults>["rows"]; loading: boolean; failed: boolean }) {
  const view = useSelectedTab(MARKET_VIEWS, "view");
  const [filter, setFilter] = useState<MarketFilter>({});
  const { terms } = useOfferingTerms();
  const options = useMemo(() => filterOptions(rows), [rows]);
  const [watchedOnly, setWatchedOnly] = useState(false);
  const { list } = useWatchlist();
  const shown = useMemo(() => filterMarket(watchedOnly ? watchedRows(rows, list) : rows, filter), [rows, filter, watchedOnly, list]);
  const totals = marketTotals(rows);
  const filtered = Boolean(filter.line || filter.jurisdiction || filter.status || filter.verification || filter.yield || filter.q);
  const { rows: strategyRows } = useStrategies();
  // Counts what this view lists: a starred draft strategy is not shown to investors.
  const watched =
    (view === "strategies" ? 0 : watchedRows(rows, list).length) +
    (view === "vaults" ? 0 : watchedRows(strategyRows.filter((s) => s.status !== "draft"), list).length);
  // Only strategies that took money count as holders: a draft holds nothing.
  const heldBy = useMemo(() => heldByCount(strategyRows.filter((s) => s.status === "live" || s.status === "funding")), [strategyRows]);

  return (
    <>
      <div style={{ backgroundColor: "#F2F1EE", borderBottom: "1px solid rgba(0,0,0,0.06)", padding: "16px 32px" }}>
        <div className="mx-auto flex flex-col gap-3" style={{ maxWidth: "1200px" }}>
          <div className="flex flex-wrap items-center gap-3">
            <MarketSegmented />
            <WatchlistToggle count={watched} on={watchedOnly} onChange={setWatchedOnly} />
          </div>
          {view !== "strategies" && (
            <MarketFilters filter={filter} onChange={setFilter} lines={options.lines} jurisdictions={options.jurisdictions} />
          )}
        </div>
      </div>
      <div className="mx-auto flex flex-col gap-10" style={{ maxWidth: "1200px", padding: "40px 32px" }}>
        {view === "all" && <MarketCards />}
        {view !== "strategies" && (
          <section data-track-section="vaults_table" className="card-institutional overflow-hidden">
            <div className="flex flex-wrap items-end justify-between gap-3" style={{ padding: "20px 16px 8px" }}>
              <div>
                <p className="section-label" style={{ marginBottom: "4px" }}>Vaults · curated by syndicates</p>
                <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "22px", fontWeight: 400, color: "#0F1218" }}>
                  {totals.total > 0 ? `${totals.total} ${totals.total === 1 ? "vault" : "vaults"} · ${totals.live} live` : "Select a vault to deposit"}
                </h2>
              </div>
              <OriginChip origin="ON-CHAIN" title="TVL, capacity, buffer and status read from the vault contracts" />
            </div>
            {failed ? (
              <VaultsFailed />
            ) : (
              <MarketTable
                rows={shown}
                loading={loading}
                terms={terms}
                heldBy={heldBy}
                empty={
                  filtered ? (
                    <span>
                      No vault matches these filters.{" "}
                      <button type="button" className="underline" onClick={() => setFilter({})}>Clear all</button>
                    </span>
                  ) : watchedOnly ? (
                    WATCHLIST_EMPTY
                  ) : (
                    "No vault has been deployed yet."
                  )
                }
              />
            )}
          </section>
        )}
        {view !== "vaults" && <StrategyCatalogue watchedOnly={watchedOnly} />}
      </div>
    </>
  );
}

// ─── Vista Insurance Company ──────────────────────────────────────────────────
function InsuranceCompanyView() {
  const userName = 'Reinsurer';
  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#FAFAF8" }}>
      <Hero
        label="Reinsurer Portal"
        title={`Welcome back, ${userName}`}
        subtitle="Cede reinsurance portfolios to Syndicate-managed vaults, pay ceded premium in USDC and follow your claims."
        stats={[]}
        ctas={[
          { label: "My Company", href: "/app/my-company", primary: true },
          { label: "Your steps", href: "/app/start#reinsurer" },
        ]}
      />
      <QuickActions actions={[
        { icon: "", title: "Submit a Portfolio", desc: "Enter the terms and attach the bordereau and treaty", href: "/app/my-company" },
        { icon: "", title: "Pay Ceded Premium", desc: "Pay premium in USDC for an approved portfolio", href: "/app/my-company" },
        { icon: "", title: "Claims", desc: "File a claim and follow its review", href: "/app/claims" },
        { icon: "", title: "SPV and Structuring", desc: "Tell us if you need a vehicle or already have one", href: "/app/contact" },
      ]} />
      <div style={{ maxWidth: "1200px", margin: "0 auto", padding: "48px 32px" }}>
        <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "24px", fontWeight: 400, color: "#1B3A6B", marginBottom: "8px" }}>Vaults</h2>
        <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "14px", color: "#6B7280", marginBottom: "32px" }}>The vaults that carry ceded portfolios on NextBlock</p>
        <VaultList />
      </div>
    </div>
  );
}

// ─── Vista Syndicate ──────────────────────────────────────────────────
function SyndicateManagerView() {
  const userName = 'Syndicate';
  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#FAFAF8" }}>
      <Hero
        label="Syndicate Portal"
        title={`Welcome back, ${userName}`}
        subtitle="Deploy and manage reinsurance vaults, decide which ceded portfolios they back, and earn the underwriting fee on the premium they take."
        stats={[]}
        ctas={[
          { label: "My Dashboard", href: "/app/syndicates/dashboard", primary: true },
          { label: "Deploy New Vault", href: "/app/create-vault" },
          { label: "Your steps", href: "/app/start#syndicate" },
        ]}
      />
      <QuickActions actions={[
        { icon: "", title: "Deploy Vault", desc: "Create a new reinsurance vault", href: "/app/create-vault" },
        { icon: "", title: "My Dashboard", desc: "Monitor your syndicates and performance", href: "/app/syndicates/dashboard" },
        { icon: "", title: "Strategy Builder", desc: "Build a strategy of vaults under an immutable mandate", href: "/app/syndicate" },
        { icon: "", title: "Review Portfolios", desc: "Approve, reject or activate submitted portfolios", href: "/app/syndicates/dashboard" },
      ]} />
      <div style={{ maxWidth: "1200px", margin: "0 auto", padding: "48px 32px" }}>
        <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "24px", fontWeight: 400, color: "#1B3A6B", marginBottom: "8px" }}>All Reinsurance Vaults</h2>
        <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "14px", color: "#6B7280", marginBottom: "32px" }}>All vaults deployed on the NextBlock protocol</p>
        <VaultList />
      </div>
    </div>
  );
}

/// ─── Router principale ────────────────────────────────────────────────────────
export default function AppPage() {
  const { isConnected } = useAccount();
  const { activeRole } = useActiveRole();
  // On-chain role resolution (ProtocolRoles/ComplianceRegistry)
  const { role: baseRole } = useWalletRole();
  // Il ruolo effettivo è l'override manuale (se impostato) oppure il ruolo base
  const role = activeRole ?? baseRole;
  if (!isConnected || role === "investor") return <InvestorView />;
  if (role === "insurance") return <InsuranceCompanyView />;
  if (role === "syndicate" || role === "admin") return <SyndicateManagerView />;
  return <InvestorView />;
}

"use client";
import { Suspense, use, useMemo } from "react";
import { PageTabs, useSelectedTab, type PageTab } from "@/components/ui/PageTabs";
import { WatchButton } from "@/components/ui/Watch";
import { OriginChip } from "@/components/ui/OriginChip";
import { PerformanceTab } from "@/components/vault/PerformanceTab";
import { AllocationTab } from "@/components/vault/AllocationTab";
import { VaultPoliciesTab } from "@/components/vault/VaultPoliciesTab";
import { VaultActivityTab } from "@/components/vault/VaultActivityTab";
import Link from "next/link";
import { useAccount, useChainId } from "wagmi";
import {
  useVaultInfoSafe,
  useUserShares,
  useMaxWithdraw,
  usePendingClaims,
  useCommittedCapital,
} from "@/hooks/useVaultData";
import { useVaultLines } from "@/hooks/useVaultLines";
import { useProtocolAccess } from "@/hooks/useProtocolAccess";
import { VaultLinesPanel } from "@/components/vault/VaultLinesPanel";
import { VaultDedicationNotice } from "@/components/vault/VaultDedicationNotice";
import { BufferVisualization } from "@/components/vault/BufferVisualization";
import { YieldTicker } from "@/components/vault/YieldTicker";
import { VaultYieldPanel } from "@/components/vault/VaultYieldPanel";
import { IdleCashNote } from "@/components/vault/IdleCashNote";
import { useVaultYield } from "@/hooks/useVaultYield";
import { useVaultPerformanceFee } from "@/hooks/useVaultPerformanceFee";
import { performanceFeeNote, performanceFeeShort } from "@/lib/fees/performance";
import { DepositSidebar } from "@/components/deposit/DepositSidebar";
import { useEnsName } from "@/hooks/useEns";
import {
  formatUSDC,
  formatFeeBps,
  formatBufferRatio,
  shortenAddress,
  getSharePriceNumber,
} from "@/lib/formatting";

// Display metadata: curator-supplied offering terms when published (backend,
// role-gated write), otherwise the illustrative defaults — labeled apart.
import { resolveVaultDisplay } from "@/config/vaultDisplay";
import { useOfferingTerms } from "@/hooks/useOfferingTerms";

const EXPLORER_URLS: Record<number, string> = {
  84532: "https://sepolia.basescan.org",
  8453: "https://basescan.org",
};

function getExplorerUrl(chainId: number, address: string): string | null {
  const base = EXPLORER_URLS[chainId];
  if (!base) return null;
  return `${base}/address/${address}`;
}

const VAULT_TABS: PageTab[] = [
  { id: "overview", label: "Overview" },
  { id: "performance", label: "Performance" },
  { id: "allocation", label: "Allocation" },
  { id: "policies", label: "Policies" },
  { id: "risk", label: "Risk" },
  { id: "activity", label: "Activity" },
  { id: "position", label: "Your position" },
];

// The syndicate runs the vault and does not invest in it: its pages carry no position tab.
const SYNDICATE_TABS: PageTab[] = VAULT_TABS.filter((t) => t.id !== "position");

export default function VaultDetailPage({ params }: { params: Promise<{ address: string }> }) {
  // The selected tab lives in the URL, which needs a Suspense boundary.
  return (
    <Suspense fallback={<VaultDetailSkeleton />}>
      <VaultDetail params={params} />
    </Suspense>
  );
}

function VaultDetail({ params }: { params: Promise<{ address: string }> }) {
  const resolvedParams = use(params);
  const vaultAddress = resolvedParams.address as `0x${string}`;
  const { address: userAddress, isConnected } = useAccount();
  const chainId = useChainId();

  const { data: vaultInfo, isLoading: vaultLoading } = useVaultInfoSafe(vaultAddress);
  const { terms: offeringTermsMap } = useOfferingTerms();
  const book = useVaultLines(vaultAddress, { proposals: false });
  const { data: committedCapital } = useCommittedCapital(vaultAddress);
  const access = useProtocolAccess();
  const { data: userShares } = useUserShares(vaultAddress, userAddress);
  const { data: maxWithdraw } = useMaxWithdraw(vaultAddress, userAddress);
  const { data: pendingClaimsData } = usePendingClaims(vaultAddress);
  const vaultYield = useVaultYield(vaultAddress);
  const perfFee = useVaultPerformanceFee(vaultAddress as `0x${string}`);

  const managerAddr = vaultInfo ? ((vaultInfo as unknown as [string, `0x${string}`])[1]) : undefined;
  const { ensName: managerEns } = useEnsName(managerAddr);
  const isSyndicate = isConnected && userAddress && managerAddr
    ? userAddress.toLowerCase() === managerAddr.toLowerCase()
    : false;
  // The management page is for the Syndicate of the vault, the Allocator and governance.
  const isManager = isSyndicate || (isConnected && (access.isAllocator || access.isOwner));
  // Read from the chain: the manager of this vault, or a wallet holding the syndicate role
  // (UNDERWRITING_CURATOR_ROLE). Investors keep the position tab.
  const syndicateView = isSyndicate || (isConnected && access.isCurator);
  const tabs = useMemo(() => (syndicateView ? SYNDICATE_TABS : VAULT_TABS), [syndicateView]);
  const tab = useSelectedTab(tabs);

  if (vaultLoading) return <VaultDetailSkeleton />;

  if (!vaultInfo) {
    // The vault read reverted or returned nothing. Say so with the real address;
    // do not invent a vault name or description to fill the page.
    const fallbackName = `Vault ${shortenAddress(vaultAddress)}`;
    const fallbackDisplay = resolveVaultDisplay(fallbackName, offeringTermsMap.get(vaultAddress.toLowerCase()));
    return (
      <div style={{ minHeight: "100vh", backgroundColor: "#FAFAF8" }}>
        <div data-track-section="vault_detail" className="relative overflow-hidden" style={{ background: "linear-gradient(135deg, #0F1218 0%, #1B3A6B 100%)", padding: "40px 32px 48px" }}>
          <div className="absolute inset-0" style={{ background: "linear-gradient(to right, rgba(15,18,24,0.95) 0%, rgba(27,58,107,0.65) 100%)" }} />
          <div className="relative z-10 mx-auto" style={{ maxWidth: "1200px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "24px" }}>
              <Link href="/app" style={{ fontFamily: "'Inter', sans-serif", fontSize: "13px", color: "rgba(255,255,255,0.5)", textDecoration: "none" }}>Vaults</Link>
              <span style={{ color: "rgba(255,255,255,0.25)", fontSize: "13px" }}>/</span>
              <span style={{ fontFamily: "'Inter', sans-serif", fontSize: "13px", color: "rgba(255,255,255,0.85)" }}>{fallbackName}</span>
            </div>
            <h1 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "clamp(24px, 3.5vw, 36px)", fontWeight: 400, color: "#FFFFFF", lineHeight: 1.15, marginBottom: "12px" }}>{fallbackName}</h1>
            <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "14px", color: "rgba(255,255,255,0.6)", maxWidth: "480px", lineHeight: 1.6, marginBottom: "24px" }}>{fallbackDisplay.strategy}</p>
            <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", padding: "6px 14px", borderRadius: "50px", background: "rgba(201,168,76,0.15)", border: "1px solid rgba(201,168,76,0.3)" }}>
              <span style={{ fontFamily: "'Inter', sans-serif", fontSize: "12px", color: "#C9A84C", fontWeight: 500 }}>Awaiting first deposit</span>
            </div>
          </div>
        </div>
        <div className="mx-auto" style={{ maxWidth: "1200px", padding: "48px 32px" }}>
          <div className="card-institutional" style={{ padding: "40px", textAlign: "center" }}>
            <h3 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "20px", fontWeight: 400, color: "#0F1218", marginBottom: "12px" }}>Vault initialising</h3>
            <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "14px", color: "#6B7280", lineHeight: 1.6, maxWidth: "480px", margin: "0 auto 24px" }}>
              This vault has been deployed but is awaiting its first deposit to initialise on-chain state. Once funded, all metrics will appear here.
            </p>
            <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "12px", color: "#9A9A9A" }}>Contract: {shortenAddress(vaultAddress)}</p>
          </div>
        </div>
      </div>
    );
  }

  // The last two slots of the tuple mean different things before and after generation 3,
  // and are not read: committed capital and the lines come from their own reads.
  const [name, manager, assets, shares, , bufferBps, feeBps] =
    vaultInfo as unknown as [string, `0x${string}`, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint];

  const display = resolveVaultDisplay(name, offeringTermsMap.get(vaultAddress.toLowerCase()));
  const sharePrice = getSharePriceNumber(assets, shares);
  const hasPosition = userShares !== undefined && userShares > 0n;
  const userValue = hasPosition && userShares ? (Number(userShares) * sharePrice) / 1e18 : 0;
  const pendingClaims = pendingClaimsData ?? 0n;

  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#FAFAF8" }}>
      {/* Hero banner */}
      <div
        className="relative overflow-hidden"
        style={{
          background: "linear-gradient(135deg, #0F1218 0%, #1B3A6B 100%)",
          padding: "40px 32px 48px",
        }}
      >
        <div className="absolute inset-0" style={{ backgroundImage: "url('/assets/our-vision-venice.png')", backgroundSize: "cover", backgroundPosition: "center", opacity: 0.08 }} />
        <div className="absolute inset-0" style={{ background: "linear-gradient(to right, rgba(15,18,24,0.95) 0%, rgba(27,58,107,0.65) 100%)" }} />
        <div className="relative z-10 mx-auto" style={{ maxWidth: "1200px" }}>
          {/* Breadcrumb */}
          <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "24px" }}>
            <Link href="/app" style={{ fontFamily: "'Inter', sans-serif", fontSize: "13px", color: "rgba(255,255,255,0.5)", textDecoration: "none", transition: "color 0.15s" }}
              className="hover:text-white">
              Vaults
            </Link>
            <span style={{ color: "rgba(255,255,255,0.25)", fontSize: "13px" }}>/</span>
            <span style={{ fontFamily: "'Inter', sans-serif", fontSize: "13px", color: "rgba(255,255,255,0.85)" }}>{name}</span>
            {isManager && (
              <>
                <span style={{ color: "rgba(255,255,255,0.25)", fontSize: "13px" }}>/</span>
                <Link href={`/app/vault/${vaultAddress}/manage`} style={{ fontFamily: "'Inter', sans-serif", fontSize: "13px", color: "#C9A84C", textDecoration: "none", fontWeight: 600 }}>Manage</Link>
              </>
            )}
          </div>

          {/* Vault name + strategy */}
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: "16px" }}>
            <div>
              <h1 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "clamp(24px, 3.5vw, 36px)", fontWeight: 400, color: "#FFFFFF", lineHeight: 1.15, marginBottom: "8px" }}>
                {name}
                {getExplorerUrl(chainId, vaultAddress) && (
                  <a href={getExplorerUrl(chainId, vaultAddress)!} target="_blank" rel="noopener noreferrer"
                    style={{ marginLeft: "10px", verticalAlign: "middle", opacity: 0.4, transition: "opacity 0.15s" }}
                    className="hover:opacity-70">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" style={{ display: "inline" }}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                    </svg>
                  </a>
                )}
                <span style={{ marginLeft: "4px", verticalAlign: "middle", display: "inline-block", lineHeight: 0 }}>
                  <WatchButton address={vaultAddress} name={name} size={20} dark />
                </span>
              </h1>
              {display.strategy && (
                <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "14px", color: "rgba(255,255,255,0.55)", fontStyle: "italic" }}>
                  &ldquo;{display.strategy}&rdquo;
                </p>
              )}
            </div>
            <div style={{ textAlign: "right", display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "12px" }}>
              {display.targetApy && (
                <div>
                  <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "11px", fontWeight: 500, letterSpacing: "0.1em", textTransform: "uppercase", color: "rgba(255,255,255,0.4)", marginBottom: "4px" }} >Target APY</p>
                  <p style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "32px", fontWeight: 400, color: "#FFFFFF", lineHeight: 1 }}>{display.targetApy}</p>
                </div>
              )}
              {isManager && (
                <Link
                  href={`/app/vault/${vaultAddress}/manage`}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    background: "rgba(201,168,76,0.15)",
                    border: "1px solid rgba(201,168,76,0.4)",
                    color: "#C9A84C",
                    padding: "8px 16px",
                    borderRadius: "8px",
                    fontSize: "13px",
                    fontWeight: 600,
                    fontFamily: "'Inter', sans-serif",
                    textDecoration: "none",
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M12 20h9M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" />
                  </svg>
                  Manage Vault
                </Link>
              )}
            </div>
          </div>

          {/* Stats row */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: "32px", marginTop: "28px", paddingTop: "24px", borderTop: "1px solid rgba(255,255,255,0.1)" }}>
            {[
              { label: "TVL", value: formatUSDC(assets) },
              { label: "Share Price", value: `$${sharePrice.toFixed(6)}` },
              {
                label: "Expected Yield",
                value:
                  vaultYield.yield?.expectedAnnualized == null
                    ? "—"
                    : `${(vaultYield.yield.expectedAnnualized * 100).toFixed(2)}% a year`,
              },
              { label: "Mgmt Fee", value: formatFeeBps(feeBps) },
              { label: "Perf Fee", value: perfFee.isLoading ? "—" : performanceFeeShort(perfFee), title: perfFee.isLoading ? undefined : performanceFeeNote(perfFee) },
              { label: "Buffer Ratio", value: formatBufferRatio(bufferBps) },
              { label: "Portfolios", value: book.isUnavailable || book.isLoading ? "—" : String(book.held.length) },
              { label: "Syndicate", value: /^0x0{40}$/i.test(String(manager)) ? "Not assigned" : display.manager || managerEns || shortenAddress(manager) },
            ].map((stat: { label: string; value: string; title?: string }) => (
              <div key={stat.label} title={stat.title}>
                <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "11px", fontWeight: 500, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.4)", marginBottom: "3px" }}>{stat.label}</p>
                <p style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "18px", fontWeight: 400, color: "#FFFFFF" }}>{stat.value}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Tab bar */}
      <div className="mx-auto" style={{ maxWidth: "1200px", padding: "16px 32px 0" }}>
        <PageTabs tabs={tabs} />
      </div>

      {/* Main content: the tab, with the deposit and withdraw panel beside every tab */}
      <div className="mx-auto grid gap-6 lg:grid-cols-3" style={{ maxWidth: "1200px", padding: "32px 32px 64px" }}>
        <div className="min-w-0 lg:col-span-2">
        {tab === "performance" ? (
          <PerformanceTab vault={vaultAddress} />
        ) : tab === "allocation" ? (
          <AllocationTab vault={vaultAddress} name={name} />
        ) : tab === "policies" ? (
          <VaultPoliciesTab vault={vaultAddress} />
        ) : tab === "activity" ? (
          <VaultActivityTab vault={vaultAddress} />
        ) : tab === "position" ? (
          <div>
            <div className="space-y-6">
              {/* User position */}
              {!isConnected ? (
                <div className="glass p-6 text-sm text-gray-500">Connect your wallet to see your position in this vault.</div>
              ) : !hasPosition ? (
                <div className="glass p-6 text-sm text-gray-500">You hold no shares of this vault.</div>
              ) : userShares && (
                <div className="card-institutional" style={{ padding: "24px 28px", borderColor: "rgba(27,58,107,0.15)", background: "rgba(27,58,107,0.03)" }}>
                  <p className="section-label" style={{ marginBottom: "12px", color: "#1B3A6B", display: "flex", gap: "8px", alignItems: "center" }}>Your Position <OriginChip origin="ON-CHAIN" /></p>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "16px" }}>
                    {[
                      { label: "Shares", value: (Number(userShares) / 1e18).toLocaleString("en-US", { maximumFractionDigits: 6 }) },
                      { label: "Value", value: `$${userValue.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` },
                      { label: "Max Withdraw", value: maxWithdraw !== undefined ? formatUSDC(maxWithdraw) : "—" },
                    ].map((item) => (
                      <div key={item.label}>
                        <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "11px", fontWeight: 500, letterSpacing: "0.08em", textTransform: "uppercase", color: "#1B3A6B", opacity: 0.6, marginBottom: "4px" }}>{item.label}</p>
                        <p style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "18px", fontWeight: 400, color: "#1B3A6B" }}>{item.value}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <Link href="/app/portfolio" className="text-sm font-semibold" style={{ color: "#1B3A6B" }}>All your positions and redemptions</Link>
            </div>
          </div>
        ) : tab === "overview" ? (
          <div>
            <div className="space-y-6">
              {/* What the vault earns: expected and realized yield, premium, capital at work */}
              <VaultYieldPanel vault={vaultAddress} />
              <IdleCashNote vault={vaultAddress} />

              {/* Syndicate info */}
              <div className="card-institutional" style={{ padding: "24px 28px" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
                  <div>
                    <p className="section-label" style={{ marginBottom: "4px" }}>
                      Vault Syndicate
                    </p>
                    <p style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "18px", fontWeight: 400, color: "#0F1218" }}>
                      {/^0x0{40}$/i.test(String(manager)) ? "No syndicate yet" : display.manager || managerEns || shortenAddress(manager)}
                    </p>
                    {(display.manager || managerEns) && (
                      <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "12px", color: "#9A9A9A", marginTop: "2px" }}>
                        {shortenAddress(manager)}
                      </p>
                    )}
                  </div>
                  {display.riskLevel && (
                    <span className="badge-institutional" style={{ padding: "6px 14px", borderRadius: "50px", fontFamily: "'Inter', sans-serif", fontSize: "12px", fontWeight: 500 }}>
                      {display.riskLevel} Risk
                    </span>
                  )}
                </div>
              </div>

              {/* Dedicated to one company, or shared */}
              <VaultDedicationNotice vaultAddress={vaultAddress} />

              {/* NAV Ticker */}
              <YieldTicker totalAssets={assets} totalSupply={shares} />

              {/* Where the capital is: committed to lines, or free */}
              {committedCapital !== undefined && (
                <div className="card-institutional" style={{ padding: "24px 28px" }}>
                  <BufferVisualization
                    totalAssets={assets}
                    committedCapital={committedCapital}
                    pendingClaims={pendingClaims}
                    bufferBps={bufferBps}
                  />
                </div>
              )}

              {/* The lines this vault holds on ceded portfolios */}
              <VaultLinesPanel vaultAddress={vaultAddress} />
            </div>

          </div>
        ) : (
          /* Risk tab */
          <div className="card-institutional" style={{ padding: "32px", maxWidth: "720px" }}>
            <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: "22px", fontWeight: 400, color: "#0F1218", marginBottom: "24px" }}>Risk Disclosures</h2>
            <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
              {[
                { title: "Vault Syndicate", body: /^0x0{40}$/i.test(String(manager)) ? "No syndicate yet: governance assigns one" : `${display.manager || managerEns || shortenAddress(manager)} (${shortenAddress(manager)})` },
                ...(display.targetApy ? [{ title: "Target APY", body: `The displayed ${display.targetApy} range is the target stated by the vault's curator — not measured performance, not a forecast, and not a promise of yield. Realized returns depend on premiums earned and claims incurred; losses, including total loss of capital, are possible.` }] : []),
                { title: "Underwriting", body: "The vault commits capital to ceded reinsurance portfolios as lines. A line is the most the vault answers for on the claims of that portfolio. Premium is earned over the cover period; a loss on a portfolio reduces the value of the shares." },
                { title: "Claims and exits", body: "A claim is filed by the cedant against a portfolio, assessed, and decided by the Claims Committee. While a claim is open on a portfolio of this vault, exits are held for up to 14 days, so that nobody leaves ahead of a loss. Requests in the redemption queue are served before direct withdrawals." },
                { title: "Buffer Ratio", body: `${formatBufferRatio(bufferBps)} of vault assets are kept liquid and are never committed to a line. The rest can be committed to portfolios, and capital committed to a line is not available for withdrawal until the line is released.` },
                { title: "Smart Contract Risk", body: "This vault is deployed on the Base Sepolia testnet. Its smart contracts have not been audited, and a mainnet deployment is planned only after independent security audits. Never deposit funds you cannot afford to lose." },
              ].map((item) => (
                <div key={item.title} style={{ paddingBottom: "24px", borderBottom: "1px solid rgba(0,0,0,0.06)" }}>
                  <h3 style={{ fontFamily: "'Inter', sans-serif", fontSize: "12px", fontWeight: 500, letterSpacing: "0.1em", textTransform: "uppercase", color: "#9A9A9A", marginBottom: "8px" }}>{item.title}</h3>
                  <p style={{ fontFamily: "'Inter', sans-serif", fontSize: "14px", color: "#4A4A4A", lineHeight: 1.7 }}>{item.body}</p>
                </div>
              ))}
            </div>
          </div>
        )}
        </div>
        <aside className="lg:sticky lg:top-24 lg:self-start">
          <DepositSidebar vaultAddress={vaultAddress} totalAssets={assets} totalSupply={shares} />
        </aside>
      </div>
    </div>
  );
}

function VaultDetailSkeleton() {
  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#FAFAF8" }}>
      <div style={{ background: "linear-gradient(135deg, #0F1218 0%, #1B3A6B 100%)", padding: "40px 32px 48px" }}>
        <div className="mx-auto" style={{ maxWidth: "1200px" }}>
          <div style={{ height: "12px", width: "120px", borderRadius: "4px", background: "rgba(255,255,255,0.1)", marginBottom: "24px" }} />
          <div style={{ height: "36px", width: "280px", borderRadius: "4px", background: "rgba(255,255,255,0.1)", marginBottom: "12px" }} />
          <div style={{ height: "14px", width: "360px", borderRadius: "4px", background: "rgba(255,255,255,0.07)" }} />
        </div>
      </div>
      <div className="mx-auto" style={{ maxWidth: "1200px", padding: "32px" }}>
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            {[80, 60, 120, 200].map((h, i) => (
              <div key={i} style={{ height: `${h}px`, borderRadius: "12px", background: "#E5E7EB", animation: "pulse 2s infinite" }} />
            ))}
          </div>
          <div style={{ height: "320px", borderRadius: "12px", background: "#E5E7EB", animation: "pulse 2s infinite" }} />
        </div>
      </div>
    </div>
  );
}

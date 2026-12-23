"use client";

import Link from "next/link";
import { Status } from "@/components/nb/ui";
import { Suspense, use, useMemo, useState } from "react";
import { useAccount, useReadContracts } from "wagmi";
import { formatUnits, isAddress, parseUnits } from "viem";
import { CLAIM_MANAGER_ABI, COMPLIANCE_REGISTRY_ABI, INSURANCE_VAULT_ABI, STRATEGY_FACTORY_ABI, STRATEGY_VAULT_ABI } from "@/config/contracts";
import { NEXTBLOCK_ADDRESSES } from "@/config/generated/addressBook";
import { PageTabs, useSelectedTab, type PageTab } from "@/components/ui/PageTabs";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { OriginChip } from "@/components/ui/OriginChip";
import { FilterChips } from "@/components/ui/FilterChips";
import { ModelPending } from "@/components/ui/ModelPending";
import { AmountInput } from "@/components/deposit/AmountInput";
import { Facts, Panel, StatusPill, StrategyHero, TxNote, pct } from "@/components/strategy/StrategyUi";
import { STRATEGY_FACTORY, useFactoryVaults, useStrategy, useStrategySheet, useStrategyWrite, type StrategyDetail } from "@/hooks/useStrategies";
import { useAllPortfolios } from "@/hooks/usePortfolioRegistry";
import { useOrderDrafts } from "@/hooks/useOrderDrafts";
import { isEmptyOrder, orderDraftKey } from "@/lib/strategy/orderDraft";
import { StrategyTreaties } from "@/components/treaty/StrategyTreaties";
import { StrategyActivityPanel } from "@/components/strategy/StrategyActivityPanel";
import {
  REFUSAL_TEXT,
  canPublish,
  cashShareBps,
  checkIncrease,
  exposureSummary,
  limitState,
  pipelineFit,
  type LimitState,
  type PipelineFit,
  type PipelineFitResult,
  publicationChecklist,
  weightBps,
} from "@/lib/strategy/figures";
import { formatUSDC, formatUSDCCompact, parseUSDC, shortenAddress } from "@/lib/formatting";

type Addr = `0x${string}`;
type Read = { status: "success" | "failure"; result?: unknown } | undefined;

const TABS: readonly PageTab[] = [
  { id: "overview", label: "Overview" },
  { id: "pipeline", label: "Vault pipeline" },
  { id: "allocation", label: "Allocation" },
  { id: "sheet", label: "Strategy sheet" },
  { id: "activity", label: "Activity" },
  { id: "publish", label: "Publication" },
];

export default function SyndicateStrategyPage({ params }: { params: Promise<{ address: string }> }) {
  return (
    <Suspense fallback={null}>
      <Workspace params={params} />
    </Suspense>
  );
}

function Workspace({ params }: { params: Promise<{ address: string }> }) {
  const { address: raw } = use(params);
  const strategy = isAddress(raw) ? (raw as Addr) : undefined;
  const { address: user } = useAccount();
  const d = useStrategy(strategy, user);
  const tab = useSelectedTab(TABS);
  const [target, setTarget] = useState<Addr | null>(null);
  const r = d.row;
  const m = r?.mandate;

  if (!STRATEGY_FACTORY || !strategy) return <div className="p-10 text-sm text-gray-600">No strategy here.</div>;
  const isSyndicate = Boolean(user && r?.syndicate && r.syndicate.toLowerCase() === user.toLowerCase());

  return (
    <div>
      <StrategyHero
        crumbs={[{ label: "My strategies", href: "/app/syndicate" }, { label: r?.name ?? "Strategy" }]}
        title={r?.name ?? "Strategy"}
        badge={r ? <StatusPill status={r.status} /> : undefined}
        stats={[
          { label: "Value", value: r?.nav == null ? "Not read" : formatUSDCCompact(r.nav), origin: "ON-CHAIN" },
          { label: "Vaults held", value: `${r?.heldVaults?.length ?? "Not read"} of ${m?.maxVaults ?? "Not read"}`, origin: "ON-CHAIN" },
          { label: "Free cash, floor", value: `${pct(cashShareBps(r?.idle ?? null, r?.nav ?? null))}, floor ${pct(m?.bufferFloorBps)}`, origin: "COMPUTED" },
          { label: "Most in one vault", value: pct(m?.maxWeightBps), origin: "ON-CHAIN" },
          { label: "Fees, yearly and on gains", value: `${pct(m?.managementFeeBps)} and ${pct(m?.performanceFeeBps)}`, origin: "ON-CHAIN" },
        ]}
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={`/app/syndicate/strategy/new?from=${strategy}`} className="nb-btn nb-btn--secondary nb-btn--sm">
              Clone & vary
            </Link>
            <Link href={`/app/strategy/${strategy}`} className="nb-btn nb-btn--secondary nb-btn--sm">
              Public page
            </Link>
          </div>
        }
      />
      {user && r && !isSyndicate && (
        <p className="nb-notice nb-notice--page">
          This wallet is not the syndicate of the strategy: you can look, not order.
        </p>
      )}
      <PageTabs tabs={TABS} />
      <div className="nb-wrap nb-body nb-cols">
        <div className="nb-stack">
          {tab === "overview" && <Overview d={d} />}
          {tab === "pipeline" && <Pipeline d={d} strategy={strategy} onPick={setTarget} selected={target} />}
          {tab === "sheet" && <Sheet strategy={strategy} sheetHash={m?.sheetHash} />}
          {tab === "activity" && <StrategyActivityPanel strategy={strategy} />}
          {tab === "allocation" && <Positions d={d} onPick={setTarget} selected={target} />}
          {tab === "allocation" && <StrategyTreaties strategy={strategy} positions={d.positions} isSyndicate={isSyndicate} onDone={d.refetch} />}
          {tab === "publish" && <Publication d={d} strategy={strategy} isSyndicate={isSyndicate} />}
        </div>
        <aside>{(tab === "pipeline" || tab === "allocation") && <OrderTicket d={d} strategy={strategy} target={target} isSyndicate={isSyndicate} />}</aside>
      </div>
    </div>
  );
}

interface PipelineRow {
  vault: Addr;
  name: string | null;
  tvl: bigint | null;
  open: bigint | null;
  held: boolean | null;
  /** who and where the vault covers, from its lines; null while unread */
  exposure: { cedants: number; jurisdictions: string[] } | null;
}

/** Every factory vault, its size, what it still takes from this strategy, and whether it is held now. */
function usePipeline(strategy: Addr): { rows: PipelineRow[]; isLoading: boolean } {
  const { vaults, isLoading } = useFactoryVaults();
  const registry = NEXTBLOCK_ADDRESSES.complianceRegistry as Addr;
  const first = useReadContracts({
    allowFailure: true,
    contracts: vaults.flatMap((v) => [
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: "name" as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: "totalAssets" as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: "maxDeposit" as const, args: [strategy] as const },
      { address: registry, abi: COMPLIANCE_REGISTRY_ABI, functionName: "vaultPaused" as const, args: [v] as const },
      { address: v, abi: INSURANCE_VAULT_ABI, functionName: "claimManager" as const },
    ]),
    query: { enabled: vaults.length > 0, refetchInterval: 30_000 },
  });
  const r1 = useMemo(() => (first.data ?? []) as Read[], [first.data]);
  const managers = vaults.map((v, i) => {
    const cm = r1[i * 5 + 4];
    return cm?.status === "success" ? (cm.result as Addr) : null;
  });
  const second = useReadContracts({
    allowFailure: true,
    contracts: vaults.map((v, i) => ({
      address: (managers[i] ?? "0x0000000000000000000000000000000000000000") as Addr,
      abi: CLAIM_MANAGER_ABI,
      functionName: "exitsHeld" as const,
      args: [v] as const,
    })),
    query: { enabled: first.isSuccess && managers.some(Boolean) },
  });
  const r2 = (second.data ?? []) as Read[];
  // The lines of each vault on every portfolio: who and where it covers.
  const { portfolios } = useAllPortfolios();
  const third = useReadContracts({
    allowFailure: true,
    contracts: vaults.flatMap((v) =>
      portfolios.map((pf) => ({ address: v, abi: INSURANCE_VAULT_ABI, functionName: "portfolioAllocation" as const, args: [pf.portfolioId] as const })),
    ),
    query: { enabled: vaults.length > 0 && portfolios.length > 0, refetchInterval: 60_000 },
  });
  const r3 = (third.data ?? []) as Read[];
  const rows = vaults.map((v, i) => {
    const at = (k: number) => r1[i * 5 + k];
    const ok = (x: Read) => x?.status === "success";
    const paused = ok(at(3)) ? at(3)!.result === true : null;
    const noManager = managers[i] !== null && /^0x0{40}$/i.test(managers[i]!);
    const claimHeld = noManager ? false : ok(r2[i]) ? r2[i]!.result === true : null;
    return {
      vault: v,
      name: ok(at(0)) ? (at(0)!.result as string) : null,
      tvl: ok(at(1)) ? (at(1)!.result as bigint) : null,
      open: ok(at(2)) ? (at(2)!.result as bigint) : null,
      held: paused === null || claimHeld === null ? null : paused || claimHeld,
      exposure: third.isSuccess
        ? exposureSummary(
            portfolios.map((pf, j) => {
              const x = r3[i * portfolios.length + j];
              return { line: x?.status === "success" ? (x.result as bigint) : 0n, cedant: pf.cedant, jurisdiction: pf.jurisdiction };
            }),
          )
        : null,
    };
  });
  return { rows, isLoading: isLoading || first.isLoading };
}

function Pipeline({ d, strategy, onPick, selected }: { d: StrategyDetail; strategy: Addr; onPick: (v: Addr) => void; selected: Addr | null }) {
  const { rows, isLoading } = usePipeline(strategy);
  const r = d.row;
  const [filter, setFilter] = useState<PipelineFit | "all">("all");
  const fitOf = (p: PipelineRow): PipelineFitResult | null => {
    if (!r?.mandate || r.nav === null || r.idle === null || p.held === null || p.open === null) return null;
    const pos = d.positions.find((x) => x.vault === p.vault);
    return pipelineFit({
      status: r.status,
      nav: r.nav,
      idle: r.idle,
      mandate: r.mandate,
      position: pos?.value ?? 0n,
      held: Boolean(pos),
      heldCount: r.heldVaults?.length ?? 0,
      vaultHeld: p.held,
      open: p.open,
    });
  };
  const fits = rows.map((p) => fitOf(p)?.fit ?? null);
  const count = (k: PipelineFit) => fits.filter((f) => f === k).length;
  const shown = filter === "all" ? rows : rows.filter((_, i) => fits[i] === filter);
  const columns: Column<PipelineRow>[] = [
    { key: "vault", header: "Vault", render: (p) => <span className="text-gray-900">{p.name ?? shortenAddress(p.vault)}</span> },
    { key: "tvl", header: "TVL", align: "right", render: (p) => <span className="nb-num">{p.tvl === null ? "Not read" : formatUSDCCompact(p.tvl)}</span> },
    {
      key: "covers",
      header: "Covers",
      render: (p) =>
        p.exposure === null ? (
          <span className="text-[13px] text-gray-400">Not read</span>
        ) : p.exposure.cedants === 0 ? (
          <span className="text-[13px] text-gray-500">No line yet</span>
        ) : (
          <span className="text-[13px] text-gray-700" title={p.exposure.jurisdictions.join(", ")}>
            {p.exposure.cedants === 1 ? "1 Reinsurer" : `${p.exposure.cedants} Reinsurers`}, {p.exposure.jurisdictions.slice(0, 2).join(", ")}
            {p.exposure.jurisdictions.length > 2 ? ` +${p.exposure.jurisdictions.length - 2}` : ""}
          </span>
        ),
    },
    { key: "open", header: "Takes from you", align: "right", render: (p) => <span className="nb-num">{p.open === null ? "Not read" : p.open > 10n ** 30n ? "No cap" : formatUSDCCompact(p.open)}</span> },
    {
      key: "fit",
      header: "Room under the terms",
      align: "right",
      render: (p) => {
        const f = fitOf(p);
        if (!f) return <span className="text-[13px] text-gray-400">Not read</span>;
        return <span className="nb-num">{f.fit === "fits" ? formatUSDCCompact(f.max) : "Not read"}</span>;
      },
    },
    {
      key: "chip",
      header: "Check",
      align: "right",
      render: (p) => {
        const f = fitOf(p);
        return f ? <FitChip fit={f.fit} reason={f.reason} /> : <span className="text-[13px] text-gray-400">Not read</span>;
      },
    },
    { key: "ai", header: "AI fit", align: "right", render: () => <span className="text-[13px] text-gray-400">model pending</span> },
  ];
  return (
    <>
      <Panel label="Vaults to choose from" title="Every vault, checked against the terms of the strategy" aside={<OriginChip origin="ON-CHAIN" />}>
        <div className="mb-3">
          <FilterChips
            label="Filter vaults by check"
            chips={[
              { id: "all", label: "All", count: rows.length },
              { id: "fits", label: "Fits", count: count("fits") },
              { id: "review", label: "Review", count: count("review") },
              { id: "blocked", label: "Blocked", count: count("blocked") },
            ]}
            value={filter}
            onChange={setFilter}
          />
        </div>
        <DataTable
          columns={columns}
          groups={[{ rows: shown }]}
          rowKey={(p) => p.vault}
          selectedKey={selected ?? undefined}
          onSelect={(p) => onPick(p.vault)}
          loading={isLoading}
          empty={rows.length === 0 ? "No vault is deployed yet." : "No vault with this check."}
        />
        <p className="mt-2 text-[13px] text-gray-500">
          &quot;Mandate allows&quot; is the largest Increase the contract accepts now, from the weight cap, the buffer floor and what the
          vault takes. Fits: an Increase goes through now. Review: the vault is acceptable, but nothing goes through now (strategy not live,
          weight at the cap, cash at the floor). Blocked: the vault is paused or has a claim undecided, takes nothing from this strategy,
          or the mandate holds its maximum number of vaults. The checks are those of the contract; no model score enters them. Select a row
          to open the order ticket.
        </p>
      </Panel>
      <ModelPending what="AI fit score, expected loss, PML 1/250 and peril concentration at the simulated weight" />
    </>
  );
}

const FIT_TONE: Record<PipelineFit, { label: string; tone: "positive" | "neutral" | "danger" }> = {
  fits: { label: "Fits", tone: "positive" },
  review: { label: "To review", tone: "neutral" },
  blocked: { label: "Blocked", tone: "danger" },
};

function FitChip({ fit, reason }: { fit: PipelineFit; reason: string }) {
  const t = FIT_TONE[fit];
  return (
    <span title={reason}>
      <Status tone={t.tone}>{t.label}</Status>
      <span className="nb-sr">: {reason}</span>
    </span>
  );
}

/** S-2 Overview: the mandate as fixed on-chain, the strategy's state, and its wiring. */
function Overview({ d }: { d: StrategyDetail }) {
  const r = d.row;
  const m = r?.mandate;
  const yes = (v: boolean | null) => (v === null ? "Not read" : v ? "Yes" : "No");
  return (
    <>
      <Panel label="Terms" title="Fixed on chain when the strategy was created" aside={<OriginChip origin="ON-CHAIN" />}>
        <Facts
          rows={[
            { label: "Most in one vault", value: pct(m?.maxWeightBps) },
            { label: "Floor of free cash", value: pct(m?.bufferFloorBps) },
            { label: "Maximum number of vaults", value: m ? String(m.maxVaults) : "Not read" },
            { label: "Management / performance fee", value: `${pct(m?.managementFeeBps)} / ${pct(m?.performanceFeeBps)}` },
            { label: "Needed to start, largest size", value: m ? `${formatUSDCCompact(m.softCap)}, ${formatUSDCCompact(m.hardCap)}` : "Not read" },
            { label: "Time to collect deposits", value: m ? `${Number(m.fundingPeriod / 86400n)} days` : "Not read" },
          ]}
        />
      </Panel>
      <Panel label="Where the strategy stands" title="Read on chain now" aside={r ? <StatusPill status={r.status} /> : undefined}>
        <Facts
          rows={[
            { label: "Value", value: r?.nav == null ? "Not read" : formatUSDC(r.nav) },
            { label: "Cash", value: r?.idle == null ? "Not read" : `${formatUSDC(r.idle)} (${pct(cashShareBps(r.idle, r.nav))})` },
            { label: "Vaults held", value: `${r?.heldVaults?.length ?? "Not read"} of ${m?.maxVaults ?? "Not read"}` },
            { label: "Exits held, deposits waiting", value: yes(r?.exitsHeld ?? null) },
            { label: "Simulation attested", value: yes(r?.simulationAttested ?? null) },
            { label: "Verified as a vault holder", value: yes(d.wiring.whitelisted) },
            { label: "Exit queue bound", value: yes(d.wiring.queueBound) },
          ]}
        />
      </Panel>
    </>
  );
}

/** S-2 Strategy sheet: the document the mandate commits to by its hash. Model figures stay with the risk model. */
function Sheet({ strategy, sheetHash }: { strategy: Addr; sheetHash?: string }) {
  const f = useStrategySheet(strategy, sheetHash);
  const weights = f ? Object.entries(f.weights).sort((a, b) => b[1] - a[1]) : [];
  return (
    <>
      <Panel label="Strategy sheet" title={f ? "Published, and it matches the fingerprint in the terms" : "No matching sheet found"} aside={<OriginChip origin="ON-CHAIN" title="The fingerprint is read from the terms and the file is checked against it" />}>
        <Facts
          rows={[
            { label: "Fingerprint in the terms", value: <span className="nb-break text-[13px]">{sheetHash ?? "Not read"}</span> },
            {
              label: "File",
              value: (
                <a href={`/strategy-sheets/${strategy.toLowerCase()}.json`} target="_blank" rel="noreferrer" className="nb-link text-[13px]">
                  {strategy.toLowerCase()}.json
                </a>
              ),
            },
          ]}
        />
        {weights.length > 0 && (
          <div className="mt-4">
            <h3 className="nb-h4">Weights the sheet states</h3>
            <ul className="mt-2 grid gap-x-10 gap-y-1 text-sm sm:grid-cols-2">
              {weights.map(([book, wgt]) => (
                <li key={book} className="flex justify-between gap-3">
                  <span className="text-gray-700">{book}</span>
                  <span className="nb-num">{(wgt * 100).toFixed(1)}%</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="mt-3 text-[13px] text-gray-500">
          A sheet that does not match the hash is not the document the syndicate committed to, and nothing is read from it. The
          sheet&apos;s expected return and bad year are not shown until the risk model attests the simulation.
        </p>
      </Panel>
    </>
  );
}

const LIMIT_LABEL: Record<LimitState, { label: string; tone: "positive" | "neutral" | "danger" }> = {
  over: { label: "Over the limit", tone: "danger" },
  near: { label: "Near the limit", tone: "neutral" },
  within: { label: "Within the limit", tone: "positive" },
};

function Positions({ d, onPick, selected }: { d: StrategyDetail; onPick: (v: Addr) => void; selected: Addr | null }) {
  const nav = d.row?.nav ?? null;
  const maxW = d.row?.mandate?.maxWeightBps ?? null;
  const [filter, setFilter] = useState<LimitState | "all">("all");
  const stateOf = (p: StrategyDetail["positions"][number]) => limitState(weightBps(p.value, nav), maxW);
  const shown = filter === "all" ? d.positions : d.positions.filter((p) => stateOf(p) === filter);
  const count = (k: LimitState) => d.positions.filter((p) => stateOf(p) === k).length;
  return (
    <Panel title="Positions" aside={<OriginChip origin="ON-CHAIN" />}>
      <div className="mb-3">
        <FilterChips
          label="Filter positions by limit"
          chips={[
            { id: "all", label: "All", count: d.positions.length },
            { id: "over", label: "Over limit", count: count("over") },
            { id: "near", label: "Near limit", count: count("near") },
            { id: "within", label: "Within", count: count("within") },
          ]}
          value={filter}
          onChange={setFilter}
        />
      </div>
      <DataTable
        columns={[
          { key: "v", header: "Vault", render: (p) => <span className="text-gray-900">{p.name ?? shortenAddress(p.vault)}</span> },
          { key: "val", header: "Value", align: "right", render: (p) => <span className="nb-num">{p.value === null ? "Not read" : formatUSDC(p.value)}</span> },
          {
            key: "w",
            header: "Weight / max",
            align: "right",
            render: (p) => {
              const w = weightBps(p.value, nav);
              const near = w !== null && maxW !== null && w >= maxW * 0.9;
              return <span className={`font-mono text-[13px] ${near ? "text-amber-700" : ""}`}>{pct(w)} / {pct(maxW)}</span>;
            },
          },
          {
            key: "limit",
            header: "Limit",
            align: "right",
            render: (p) => {
              const s = stateOf(p);
              return s ? (
                <Status tone={LIMIT_LABEL[s].tone}>{LIMIT_LABEL[s].label}</Status>
              ) : (
                <span className="text-[13px] text-gray-400">Not read</span>
              );
            },
          },
          { key: "q", header: "Queue", align: "right", render: (p) => <span className="text-[13px] text-gray-600">{p.requestOpen ? `Window ${p.epochId?.toString()}` : "None"}</span> },
        ]}
        groups={[{ rows: shown }]}
        rowKey={(p) => p.vault}
        selectedKey={selected ?? undefined}
        onSelect={(p) => onPick(p.vault)}
        empty={d.positions.length === 0 ? "No position yet: allocate from the pipeline." : "No position in this state."}
      />
      <p className="mt-2 text-[13px] text-gray-500">
        Near limit: at 90% of the maximum weight per vault or more. Over limit: above it, which can happen without an order when
        other positions lose value or cash leaves; the contract then refuses any further Increase in that vault. A target weight per
        vault is not on-chain: the mandate fixes only the maximum.
      </p>
    </Panel>
  );
}

function OrderTicket({ d, strategy, target, isSyndicate }: { d: StrategyDetail; strategy: Addr; target: Addr | null; isSyndicate: boolean }) {
  const [side, setSide] = useState<"increase" | "reduce">("increase");
  const [amount, setAmount] = useState("");
  const [shares, setShares] = useState("");
  const [reason, setReason] = useState("");
  const orders = useOrderDrafts();
  const inc = useStrategyWrite();
  const red = useStrategyWrite();
  const claim = useStrategyWrite();
  const r = d.row;
  const pos = d.positions.find((p) => p.vault === target);
  if (!target) {
    return (
      <Panel title="Order ticket">
        <p className="text-sm text-gray-600">Select a vault in the pipeline or in the positions.</p>
      </Panel>
    );
  }
  if (!r?.mandate || r.nav === null || r.idle === null) return <Panel title="Order ticket"><p className="text-sm text-gray-500">Reading the strategy.</p></Panel>;

  const assets = amount ? parseUSDC(amount) : 0n;
  const check = checkIncrease({
    status: r.status,
    nav: r.nav,
    idle: r.idle,
    position: pos?.value ?? 0n,
    held: Boolean(pos),
    heldCount: r.heldVaults?.length ?? 0,
    amount: assets,
    mandate: r.mandate,
    vaultHeld: pos?.vaultHeld === true,
    isVault: true,
  });
  let nbrv = 0n;
  try {
    nbrv = shares ? parseUnits(shares, 18) : 0n;
  } catch {
    nbrv = 0n;
  }
  const draftKey = orderDraftKey(strategy, target);
  const draft = orders.drafts[draftKey];
  // An order that was sent is no longer a draft.
  const done = () => {
    orders.discard(draftKey);
    d.refetch();
  };
  const loadDraft = () => {
    if (!draft) return;
    setSide(draft.side);
    setAmount(draft.amount);
    setShares(draft.shares);
    setReason(draft.reason);
  };
  const draftControls = (
    <div className="mt-3">
      <button
        type="button"
        className="nb-btn nb-btn--secondary nb-btn--block"
        disabled={isEmptyOrder({ side, amount, shares })}
        onClick={() => orders.save(draftKey, { side, amount, shares, reason })}
      >
        Save as draft order
      </button>
      {draft && (
        <p className="mt-2 text-[13px] text-gray-600">
          Draft saved {new Date(draft.savedAt).toLocaleString()}: {draft.side === "increase" ? `Increase ${draft.amount} USDC` : `Reduce ${draft.shares} vault shares`}.{" "}
          <button type="button" className="nb-link" onClick={loadDraft}>
            Load
          </button>{" "}
          ·{" "}
          <button type="button" className="nb-link" onClick={() => orders.discard(draftKey)}>
            Discard
          </button>
          <span className="block text-gray-500">Kept in this browser only; nothing is sent until you submit the order.</span>
        </p>
      )}
    </div>
  );

  return (
    <Panel title="Order ticket" aside={<span className="text-[13px] text-gray-500">{pos?.name ?? shortenAddress(target)}</span>}>
      <div role="group" aria-label="Direction of the order" className="nb-seg nb-seg--block mb-3">
        {(["increase", "reduce"] as const).map((s) => (
          <button key={s} type="button" aria-pressed={side === s} onClick={() => setSide(s)}>
            {s === "increase" ? "Increase" : "Reduce or exit"}
          </button>
        ))}
      </div>
      {side === "increase" ? (
        <>
          <AmountInput value={amount} onChange={setAmount} maxAmount={r.idle} maxLabel="Strategy cash" />
          <Facts
            rows={[
              { label: "Weight after", value: `${pct(check.weightAfterBps)} of ${pct(r.mandate.maxWeightBps)} allowed` },
              { label: "Cash after / floor", value: `${formatUSDCCompact(check.idleAfter)} / ${formatUSDCCompact(check.floor)}` },
              { label: "Wait", value: "None, the order is within the terms" },
            ]}
          />
          {assets > 0n && !check.fits && (
            <ul className="mt-2 space-y-1 text-[13px] text-red-700">
              {check.refusals.map((x) => (
                <li key={x}>{REFUSAL_TEXT[x]}</li>
              ))}
            </ul>
          )}
          <label className="mt-3 block text-[13px] text-gray-600">
            Reason, if you buy against the compatibility check (recorded on chain and shown to holders)
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className="nb-input mt-1" />
          </label>
          <button
            type="button"
            className="nb-btn nb-btn--primary nb-btn--block mt-3"
            disabled={!isSyndicate || !check.fits || inc.isPending || inc.pending}
            onClick={() => inc.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: "allocate", args: [target, assets, reason] }, { onSuccess: done })}
          >
            Subscribe in the vault
          </button>
          <TxNote {...inc} done="Subscribed: the vault shares are held by the strategy." />
          {draftControls}
        </>
      ) : (
        <>
          <p className="text-[13px] text-gray-600">
            Reducing is asking the vault to redeem, in its pro-rata queue and with its timing: the strategy is an investor of the
            vault like any other. Proceeds return to the strategy&apos;s cash.
          </p>
          <Facts rows={[{ label: "Vault shares held", value: pos?.shares == null ? "Not read" : Number(formatUnits(pos.shares, 18)).toLocaleString(undefined, { maximumFractionDigits: 4 }) }]} />
          {pos?.requestOpen ? (
            <>
              <p className="mt-2 text-[13px] text-gray-600">A request is open in window {pos.epochId?.toString()}. Collect it once the vault has settled that window.</p>
              <button
                type="button"
                className="nb-btn nb-btn--secondary nb-btn--block mt-3"
                disabled={claim.isPending || claim.pending}
                onClick={() => claim.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: "claimReduce", args: [target] }, { onSuccess: done })}
              >
                Claim the settled reduction
              </button>
              <TxNote {...claim} done="Claimed: the USDC is in the strategy's cash." />
            </>
          ) : (
            <>
              <input
                type="text"
                inputMode="decimal"
                placeholder="Vault shares to redeem"
                value={shares}
                onChange={(e) => setShares(e.target.value.replace(/[^0-9.]/g, ""))}
                className="nb-input mt-2"
              />
              <button
                type="button"
                className="nb-btn nb-btn--primary nb-btn--block mt-3"
                disabled={!isSyndicate || !pos || nbrv === 0n || nbrv > (pos.shares ?? 0n) || red.isPending || red.pending}
                onClick={() => red.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: "requestReduce", args: [target, nbrv] }, { onSuccess: done })}
              >
                Request redemption
              </button>
              <TxNote {...red} done="Request lodged in the vault's queue." />
              {draftControls}
            </>
          )}
        </>
      )}
    </Panel>
  );
}

function Publication({ d, strategy, isSyndicate }: { d: StrategyDetail; strategy: Addr; isSyndicate: boolean }) {
  const r = d.row;
  const pub = useStrategyWrite();
  if (!r) return null;
  const items = publicationChecklist(r, d.wiring);
  const ready = canPublish(items, r.status);
  return (
    <>
      <Panel label="Publication" title={r.status === "draft" ? "What must be done before deposits open" : "Published"} aside={<StatusPill status={r.status} />}>
        <ul className="nb-checklist">
          {items.map((i) => (
            <li key={i.id}>
              <span>{i.label}</span>
              <Status tone={i.done ? "positive" : "neutral"}>{i.done ? "Done" : i.done === null ? "Not read" : `Waiting for ${i.owner}`}</Status>
            </li>
          ))}
        </ul>
        {r.status === "draft" && (
          <>
            <button
              type="button"
              className="nb-btn nb-btn--primary mt-4"
              disabled={!ready || !isSyndicate || pub.isPending || pub.pending}
              onClick={() => pub.writeContract({ address: STRATEGY_FACTORY as Addr, abi: STRATEGY_FACTORY_ABI, functionName: "publish", args: [strategy] }, { onSuccess: () => d.refetch() })}
            >
              Publish strategy
            </button>
            <TxNote {...pub} done="Published. Deposits are open." />
            {!ready && <p className="mt-2 text-[13px] text-gray-500">Publishing opens when every line is done.</p>}
          </>
        )}
      </Panel>
      <Panel title="What governance does next">
        <p className="nb-card__lead">
          Two steps are not yours to sign. NextBlock verifies the strategy as a holder of vaults, and governance opens
          its exit queue, which comes into force after one day. The list above shows each as it is done.
        </p>
      </Panel>
      <ModelPending what="Simulation: range of value, distribution of returns, worst events, proposed weights" />
    </>
  );
}

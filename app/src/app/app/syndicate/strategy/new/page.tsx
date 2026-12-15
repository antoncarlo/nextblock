"use client";

import Link from "next/link";
import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useAccount, useWaitForTransactionReceipt } from "wagmi";
import { isAddress, keccak256, parseEventLogs, toBytes } from "viem";
import { STRATEGY_FACTORY_ABI } from "@/config/contracts";
import { OriginChip } from "@/components/ui/OriginChip";
import { Facts, Panel, StrategyHero, TxNote, pct } from "@/components/strategy/StrategyUi";
import { STRATEGY_FACTORY, useIsCurator, useStrategy, useStrategyWrite } from "@/hooks/useStrategies";
import { useVaultAddresses } from "@/hooks/useVaultData";
import { useMarketVaults } from "@/hooks/useMarketVaults";
import { minimumVaults, validateMandate, type MandateDraft } from "@/lib/strategy/figures";
import { formatUSDCCompact, parseUSDC } from "@/lib/formatting";
import { draftFile, parseDraft } from "@/lib/strategy/draft";

const STEPS = ["Global", "Risk appetite", "Vault universe", "Diversification", "Simulation"] as const;
const VERIFICATION = ["On-chain", "Oracle", "Off-chain"] as const;

interface Sheet {
  appetite: { targetLossRatio: string; apyMin: string; apyMax: string; maxPmlPerEvent: string };
  universe: { lines: string[]; jurisdictions: string[]; perils: string; verification: string[]; minCedantRating: string };
  diversification: { maxPerPeril: string; maxPerGeography: string; maxPerCedant: string; exclusions: string };
}

const toBps = (s: string) => Math.round(Number(s || "0") * 100);

export default function NewStrategyPage() {
  return (
    <Suspense fallback={null}>
      <Builder />
    </Suspense>
  );
}

function Builder() {
  const { address: user } = useAccount();
  const isCurator = useIsCurator(user);
  const params = useSearchParams();
  const from = params.get("from");
  const source = useStrategy(from && isAddress(from) ? (from as `0x${string}`) : undefined, undefined);
  const srcM = source.row?.mandate ?? null;

  const [step, setStep] = useState(0);
  const [g, setG] = useState({ name: "", symbol: "nbST-", softCap: "", hardCap: "", fundingDays: "30", mgmt: "0", perf: "10", floor: "20", feeRecipient: "" });
  const [risk, setRisk] = useState({ maxWeight: "35", maxVaults: "6" });
  const [sheet, setSheet] = useState<Sheet>({
    appetite: { targetLossRatio: "", apyMin: "", apyMax: "", maxPmlPerEvent: "" },
    universe: { lines: [], jurisdictions: [], perils: "", verification: ["On-chain", "Oracle"], minCedantRating: "" },
    diversification: { maxPerPeril: "", maxPerGeography: "", maxPerCedant: "", exclusions: "" },
  });
  const [cloned, setCloned] = useState(false);
  // Clone & vary: the on-chain mandate of the source strategy, once read.
  if (srcM && !cloned) {
    setCloned(true);
    setG((x) => ({
      ...x,
      softCap: String(Number(srcM.softCap) / 1e6),
      hardCap: String(Number(srcM.hardCap) / 1e6),
      fundingDays: String(Number(srcM.fundingPeriod) / 86400),
      mgmt: String(srcM.managementFeeBps / 100),
      perf: String(srcM.performanceFeeBps / 100),
      floor: String(srcM.bufferFloorBps / 100),
    }));
    setRisk({ maxWeight: String(srcM.maxWeightBps / 100), maxVaults: String(srcM.maxVaults) });
  }

  const draft: MandateDraft = {
    name: g.name,
    symbol: g.symbol,
    maxWeightBps: toBps(risk.maxWeight),
    bufferFloorBps: toBps(g.floor),
    maxVaults: Number(risk.maxVaults),
    managementFeeBps: toBps(g.mgmt),
    performanceFeeBps: toBps(g.perf),
    fundingDays: Number(g.fundingDays),
    softCap: g.softCap ? parseUSDC(g.softCap) : 0n,
    hardCap: g.hardCap ? parseUSDC(g.hardCap) : 0n,
    feeRecipient: g.feeRecipient || user || "",
  };
  const errors = validateMandate(draft);

  // The strategy sheet: the rules the mandate does not hold on-chain. Its hash is written
  // into the mandate, so the sheet published later can be checked against it.
  const sheetDoc = JSON.stringify({
        version: 1,
        name: draft.name,
        symbol: draft.symbol,
        syndicate: user ?? null,
        clonedFrom: from && isAddress(from) ? from : null,
        mandate: {
          maxWeightBps: draft.maxWeightBps,
          bufferFloorBps: draft.bufferFloorBps,
          maxVaults: draft.maxVaults,
          managementFeeBps: draft.managementFeeBps,
          performanceFeeBps: draft.performanceFeeBps,
          fundingDays: draft.fundingDays,
          softCap: draft.softCap.toString(),
          hardCap: draft.hardCap.toString(),
        },
        appetite: sheet.appetite,
        universe: sheet.universe,
        diversification: sheet.diversification,
      });
  const sheetHash = keccak256(toBytes(sheetDoc));

  const create = useStrategyWrite();
  const receipt = useWaitForTransactionReceipt({ hash: create.hash });
  const created = useMemo(() => {
    if (receipt.data?.status !== "success") return null;
    const logs = parseEventLogs({ abi: STRATEGY_FACTORY_ABI, eventName: "StrategyCreated", logs: receipt.data.logs });
    return logs[0]?.args.strategy ?? null;
  }, [receipt.data]);

  const submit = () =>
    create.writeContract({
      address: STRATEGY_FACTORY as `0x${string}`,
      abi: STRATEGY_FACTORY_ABI,
      functionName: "createStrategy",
      args: [
        draft.name,
        draft.symbol,
        draft.feeRecipient as `0x${string}`,
        {
          maxWeightBps: draft.maxWeightBps,
          bufferFloorBps: draft.bufferFloorBps,
          maxVaults: draft.maxVaults,
          managementFeeBps: draft.managementFeeBps,
          performanceFeeBps: draft.performanceFeeBps,
          fundingPeriod: BigInt(draft.fundingDays) * 86400n,
          softCap: draft.softCap,
          hardCap: draft.hardCap,
          sheetHash,
        },
      ],
    });

  const [draftNote, setDraftNote] = useState<string | null>(null);
  const saveDraft = () => {
    const blob = new Blob([draftFile({ g, risk, sheet }, new Date())], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${g.symbol || "strategy"}-draft.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setDraftNote("Draft saved as a file. Nothing was written on-chain.");
  };
  const loadDraft = async (file: File | undefined) => {
    if (!file) return;
    const d = parseDraft(await file.text());
    if (!d) {
      setDraftNote("That file is not a NextBlock strategy draft.");
      return;
    }
    setG(d.g);
    setRisk(d.risk);
    setSheet(d.sheet);
    setCloned(true);
    setDraftNote(`Draft loaded from ${file.name}.`);
  };

  const download = () => {
    const blob = new Blob([sheetDoc], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${draft.symbol || "strategy"}-sheet.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#FAFAF8" }}>
      <StrategyHero
        crumbs={[{ label: "Syndicate", href: "/app/syndicate" }, { label: "New strategy" }]}
        title={from ? "Clone & vary" : "New strategy"}
        subtitle={
          from
            ? "The mandate of the source strategy, ready to change. Change one parameter and compare: the difference is the price of that parameter."
            : "Five steps: global terms, risk appetite, the universe of vaults, diversification, then the simulation."
        }
        stats={[]}
      />
      <div className="mx-auto grid gap-6 lg:grid-cols-[1fr_320px]" style={{ maxWidth: 1200, padding: 32 }}>
        <div className="flex flex-col gap-6">
          {!STRATEGY_FACTORY && <p className="glass-note glass-note-info p-4 text-sm">The strategy factory is not deployed on this network yet.</p>}
          {user && isCurator === false && (
            <p className="glass-note glass-note-warn p-4 text-sm">This wallet does not hold the syndicate role and cannot create a strategy.</p>
          )}
          <ol className="flex flex-wrap gap-2" aria-label="Steps">
            {STEPS.map((s, i) => (
              <li key={s}>
                <button type="button" onClick={() => setStep(i)} className={`glass-btn glass-btn-sm ${i === step ? "glass-btn-primary" : "glass-btn-secondary"}`}>
                  {i + 1}. {s}
                </button>
              </li>
            ))}
          </ol>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="glass-btn glass-btn-secondary glass-btn-sm" onClick={saveDraft}>
              Save draft
            </button>
            <label className="glass-btn glass-btn-secondary glass-btn-sm cursor-pointer">
              Load draft
              <input type="file" accept="application/json,.json" className="sr-only" onChange={(e) => void loadDraft(e.target.files?.[0])} />
            </label>
            {draftNote && <span className="text-xs text-gray-600">{draftNote}</span>}
          </div>

          {step === 0 && (
            <Panel label="Step 1 of 5" title="Global terms" aside={<OriginChip origin="ON-CHAIN" title="Written into the mandate, never changed" />}>
              <Grid>
                <Field label="Name" value={g.name} onChange={(v) => setG({ ...g, name: v })} />
                <Field label="nbST symbol" value={g.symbol} onChange={(v) => setG({ ...g, symbol: v })} />
                <Field label="Soft cap (USDC)" value={g.softCap} onChange={(v) => setG({ ...g, softCap: v })} numeric />
                <Field label="Hard cap (USDC)" value={g.hardCap} onChange={(v) => setG({ ...g, hardCap: v })} numeric />
                <Field label="Funding period (days)" value={g.fundingDays} onChange={(v) => setG({ ...g, fundingDays: v })} numeric />
                <Field label="Buffer floor (%)" value={g.floor} onChange={(v) => setG({ ...g, floor: v })} numeric />
                <Field label="Management fee (% a year, max 2)" value={g.mgmt} onChange={(v) => setG({ ...g, mgmt: v })} numeric />
                <Field label="Performance fee (%, max 20)" value={g.perf} onChange={(v) => setG({ ...g, perf: v })} numeric />
                <Field label="Fee recipient" value={g.feeRecipient || user || ""} onChange={(v) => setG({ ...g, feeRecipient: v })} />
              </Grid>
              <p className="mt-3 text-xs text-gray-500">
                Fees are minted as nbST to the recipient, which must be a whitelisted address for them to accrue.
              </p>
              <div className="mt-4">
                <Facts
                  rows={[
                    { label: "Currency", value: "USDC on Base, the only settlement asset" },
                    { label: "Subscriptions", value: "Open in funding until the soft cap, then while live up to the hard cap" },
                    { label: "Redemptions", value: "At once up to the cash above the floor; beyond it, through the strategy's own queue, settled pro-rata at each epoch" },
                    { label: "Queue epoch", value: "7 days unless set otherwise when the queue is deployed (WireStrategy, REDEMPTION_EPOCH_SECONDS)" },
                  ]}
                />
              </div>
            </Panel>
          )}

          {step === 1 && (
            <Panel label="Step 2 of 5" title="Risk appetite">
              <Grid>
                <Field label="Maximum weight per vault (%)" value={risk.maxWeight} onChange={(v) => setRisk({ ...risk, maxWeight: v })} numeric chain />
                <Field label="Vaults held, at most (1 to 10)" value={risk.maxVaults} onChange={(v) => setRisk({ ...risk, maxVaults: v })} numeric chain />
                <Field label="Target loss ratio (%)" value={sheet.appetite.targetLossRatio} onChange={(v) => setSheet({ ...sheet, appetite: { ...sheet.appetite, targetLossRatio: v } })} numeric />
                <Field label="Maximum PML per event (% of capital)" value={sheet.appetite.maxPmlPerEvent} onChange={(v) => setSheet({ ...sheet, appetite: { ...sheet.appetite, maxPmlPerEvent: v } })} numeric />
                <Field label="Illustrative APY, low (%)" value={sheet.appetite.apyMin} onChange={(v) => setSheet({ ...sheet, appetite: { ...sheet.appetite, apyMin: v } })} numeric />
                <Field label="Illustrative APY, high (%)" value={sheet.appetite.apyMax} onChange={(v) => setSheet({ ...sheet, appetite: { ...sheet.appetite, apyMax: v } })} numeric />
              </Grid>
              <p className="mt-3 text-xs text-gray-500">
                Weight and number of vaults are enforced by the contract. Loss ratio, PML and APY are commitments of the strategy
                sheet: the contract does not measure them, the simulation and the track record do.
              </p>
            </Panel>
          )}

          {step === 2 && <Universe sheet={sheet} setSheet={setSheet} />}

          {step === 3 && (
            <Panel label="Step 4 of 5" title="Diversification">
              <Grid>
                <Field label="Maximum per peril (%)" value={sheet.diversification.maxPerPeril} onChange={(v) => setSheet({ ...sheet, diversification: { ...sheet.diversification, maxPerPeril: v } })} numeric />
                <Field label="Maximum per geography (%)" value={sheet.diversification.maxPerGeography} onChange={(v) => setSheet({ ...sheet, diversification: { ...sheet.diversification, maxPerGeography: v } })} numeric />
                <Field label="Maximum per cedant (%)" value={sheet.diversification.maxPerCedant} onChange={(v) => setSheet({ ...sheet, diversification: { ...sheet.diversification, maxPerCedant: v } })} numeric />
                <Field label="Declared exclusions" value={sheet.diversification.exclusions} onChange={(v) => setSheet({ ...sheet, diversification: { ...sheet.diversification, exclusions: v } })} />
              </Grid>
              <p className="mt-3 text-xs text-gray-500">
                These limits are part of the sheet. Buying against them is possible only with a reason, which the contract records
                and holders can read.
              </p>
            </Panel>
          )}

          {step === 4 && (
            <Panel label="Step 5 of 5" title="Simulation" aside={<OriginChip origin="MODELLED" />}>
              <div className="glass-note glass-note-info p-4 text-sm">
                <p className="font-semibold text-gray-800">The simulation is run by Wavenure, which is not connected yet.</p>
                <p className="mt-1 text-gray-600">
                  It applies the strategy to the history of premiums and claims of the eligible vaults and adds stochastic and
                  catastrophe scenarios: simulated NAV band, distribution of yearly returns, worst events. Nothing of it is shown
                  until it is real.
                </p>
              </div>
              <ol className="mt-4 space-y-2 text-sm text-gray-600">
                {["Loading history of eligible vaults", "Applying the strategy constraints", "Stochastic scenarios", "Catastrophe scenarios", "Snapshot and strategy sheet"].map((p) => (
                  <li key={p} className="flex items-center justify-between">
                    <span>{p}</span>
                    <span className="text-xs text-gray-400">waiting for Wavenure</span>
                  </li>
                ))}
              </ol>
              <p className="mt-4 text-sm text-gray-700">
                You can record the draft on-chain now. It takes no deposit: it is published, and its funding opens, only after its
                simulation is attested on-chain.
              </p>
            </Panel>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button type="button" className="glass-btn glass-btn-secondary" disabled={step === 0} onClick={() => setStep(step - 1)}>
              Back
            </button>
            {step < STEPS.length - 1 ? (
              <button type="button" className="glass-btn glass-btn-primary" onClick={() => setStep(step + 1)}>
                Continue
              </button>
            ) : created ? (
              <Link href={`/app/syndicate/strategy/${created}`} className="glass-btn glass-btn-primary">
                Open the draft
              </Link>
            ) : (
              <button
                type="button"
                className="glass-btn glass-btn-primary"
                disabled={errors.length > 0 || !STRATEGY_FACTORY || isCurator !== true || create.isPending || create.pending}
                onClick={submit}
              >
                Create the draft on-chain
              </button>
            )}
          </div>
          <TxNote pending={create.pending} confirmed={create.confirmed} reverted={create.reverted} error={create.error} done="Draft created on-chain. Keep the strategy sheet: its hash is in the mandate." />
        </div>

        <aside className="flex flex-col gap-4">
          <Panel title="Strategy summary">
            <Facts
              rows={[
                { label: "Weight per vault", value: pct(draft.maxWeightBps) },
                { label: "Buffer floor", value: pct(draft.bufferFloorBps) },
                { label: "Vaults, at most", value: String(draft.maxVaults || "—") },
                { label: "Vaults needed to invest", value: Number.isFinite(minimumVaults(draft.maxWeightBps, draft.bufferFloorBps)) ? String(minimumVaults(draft.maxWeightBps, draft.bufferFloorBps)) : "—" },
                { label: "Fees", value: `${pct(draft.managementFeeBps)} / ${pct(draft.performanceFeeBps)}` },
                { label: "Soft / hard cap", value: `${formatUSDCCompact(draft.softCap)} / ${formatUSDCCompact(draft.hardCap)}` },
              ]}
            />
            {errors.length > 0 && (
              <ul className="mt-3 space-y-1 text-xs text-red-700">
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Strategy sheet">
            <p className="break-all font-mono text-[11px] text-gray-600">{sheetHash}</p>
            <p className="mt-2 text-xs text-gray-500">This hash goes into the mandate. Publish the sheet itself so holders can check it.</p>
            <button type="button" className="glass-btn glass-btn-secondary glass-btn-sm mt-3" onClick={download}>
              Download the sheet
            </button>
          </Panel>
        </aside>
      </div>
    </div>
  );
}

function Universe({ sheet, setSheet }: { sheet: Sheet; setSheet: (s: Sheet) => void }) {
  const { data: addrs } = useVaultAddresses();
  const { rows } = useMarketVaults(addrs as readonly `0x${string}`[] | undefined);
  const lines = Array.from(new Set(rows.flatMap((r) => r.lines ?? []))).sort();
  const geos = Array.from(new Set(rows.flatMap((r) => r.jurisdictions ?? []))).sort();
  const u = sheet.universe;
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const covered = rows.filter(
    (r) =>
      (u.lines.length === 0 || (r.lines ?? []).some((l) => u.lines.includes(l))) &&
      (u.jurisdictions.length === 0 || (r.jurisdictions ?? []).some((j) => u.jurisdictions.includes(j))),
  );
  return (
    <Panel label="Step 3 of 5" title="Vault universe" aside={<OriginChip origin="ON-CHAIN" title="Lines and geographies of the portfolios the vaults hold" />}>
      <Chips label="Lines of business" options={lines} selected={u.lines} onToggle={(v) => setSheet({ ...sheet, universe: { ...u, lines: toggle(u.lines, v) } })} />
      <Chips label="Geographies" options={geos} selected={u.jurisdictions} onToggle={(v) => setSheet({ ...sheet, universe: { ...u, jurisdictions: toggle(u.jurisdictions, v) } })} />
      <Chips label="Claims verification allowed" options={[...VERIFICATION]} selected={u.verification} onToggle={(v) => setSheet({ ...sheet, universe: { ...u, verification: toggle(u.verification, v) } })} />
      {u.verification.includes("Off-chain") && (
        <p className="mt-1 text-xs text-amber-700">Vaults with off-chain claims settle more slowly: keep the buffer floor higher.</p>
      )}
      <Grid>
        <Field label="Perils (comma separated)" value={u.perils} onChange={(v) => setSheet({ ...sheet, universe: { ...u, perils: v } })} />
        <Field label="Minimum cedant rating" value={u.minCedantRating} onChange={(v) => setSheet({ ...sheet, universe: { ...u, minCedantRating: v } })} />
      </Grid>
      <p className="mt-4 text-sm text-gray-700">
        Universe coverage: <strong>{covered.length}</strong> of {rows.length} vaults today.
        {covered.length < 8 && " Below about eight vaults the diversification limits of the next step may not be satisfiable."}
      </p>
    </Panel>
  );
}

function Chips({ label, options, selected, onToggle }: { label: string; options: string[]; selected: string[]; onToggle: (v: string) => void }) {
  return (
    <div className="mb-3">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-gray-500">{label}</p>
      {options.length === 0 ? (
        <p className="text-xs text-gray-400">None on record yet.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {options.map((o) => (
            <button key={o} type="button" aria-pressed={selected.includes(o)} onClick={() => onToggle(o)} className={`glass-btn glass-btn-sm ${selected.includes(o) ? "glass-btn-primary" : "glass-btn-secondary"}`}>
              {o}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-4 sm:grid-cols-2">{children}</div>;
}

function Field({ label, value, onChange, numeric, chain }: { label: string; value: string; onChange: (v: string) => void; numeric?: boolean; chain?: boolean }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 flex items-center gap-2 text-xs text-gray-600">
        {label}
        {chain && <OriginChip origin="ON-CHAIN" title="Enforced by the contract" />}
      </span>
      <input
        type="text"
        inputMode={numeric ? "decimal" : undefined}
        value={value}
        onChange={(e) => onChange(numeric ? e.target.value.replace(/[^0-9.]/g, "") : e.target.value)}
        className="w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-900 focus:border-gray-400 focus:bg-white focus:outline-none"
      />
    </label>
  );
}

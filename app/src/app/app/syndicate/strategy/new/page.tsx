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
    setDraftNote("Draft saved as a file. Nothing was written on chain.");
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
    <div>
      <StrategyHero
        crumbs={[{ label: "My strategies", href: "/app/syndicate" }, { label: "New strategy" }]}
        title={from ? "Copy as new" : "New strategy"}
        subtitle={
          from
            ? "The terms of the strategy you copied, ready to change. Change one and compare: the difference is what that term costs."
            : "Five steps: global terms, risk appetite, the universe of vaults, diversification, then the simulation."
        }
        stats={[]}
      />
      <div className="nb-wrap nb-body nb-cols">
        <div className="nb-stack">
          {!STRATEGY_FACTORY && <p className="nb-notice">Strategies are not open on this network yet.</p>}
          {user && isCurator === false && (
            <p className="nb-notice">This wallet is not a Syndicate and cannot create a strategy.</p>
          )}
          <ol className="nb-chips nb-chips--flush nb-chips--list" aria-label="Steps">
            {STEPS.map((s, i) => (
              <li key={s}>
                <button type="button" onClick={() => setStep(i)} className="nb-chip" aria-pressed={i === step}>
                  {i + 1}. {s}
                </button>
              </li>
            ))}
          </ol>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={saveDraft}>
              Save draft
            </button>
            <label className="nb-btn nb-btn--secondary nb-btn--sm cursor-pointer">
              Load draft
              <input type="file" accept="application/json,.json" className="nb-sr" onChange={(e) => void loadDraft(e.target.files?.[0])} />
            </label>
            {draftNote && <span className="text-[13px] text-gray-600">{draftNote}</span>}
          </div>

          {step === 0 && (
            <Panel label="Step 1 of 5" title="Global terms" aside={<OriginChip origin="ON-CHAIN" title="Written into the terms, never changed" />}>
              <Grid>
                <Field label="Name" value={g.name} onChange={(v) => setG({ ...g, name: v })} />
                <Field label="Symbol of the share" value={g.symbol} onChange={(v) => setG({ ...g, symbol: v })} />
                <Field label="Needed to start (USDC)" value={g.softCap} onChange={(v) => setG({ ...g, softCap: v })} numeric />
                <Field label="Largest size (USDC)" value={g.hardCap} onChange={(v) => setG({ ...g, hardCap: v })} numeric />
                <Field label="Days to collect deposits" value={g.fundingDays} onChange={(v) => setG({ ...g, fundingDays: v })} numeric />
                <Field label="Floor of free cash (%)" value={g.floor} onChange={(v) => setG({ ...g, floor: v })} numeric />
                <Field label="Yearly fee (% a year, at most 2)" value={g.mgmt} onChange={(v) => setG({ ...g, mgmt: v })} numeric />
                <Field label="Fee on gains (%, at most 20)" value={g.perf} onChange={(v) => setG({ ...g, perf: v })} numeric />
                <Field label="Wallet that receives the fees" value={g.feeRecipient || user || ""} onChange={(v) => setG({ ...g, feeRecipient: v })} />
              </Grid>
              <p className="mt-3 text-[13px] text-gray-500">
                Fees are minted as nbST to the recipient, which must be a verified wallet for them to accrue.
              </p>
              <div className="mt-4">
                <Facts
                  rows={[
                    { label: "Currency", value: "USDC on Base, the only settlement asset" },
                    { label: "Subscriptions", value: "Open until the amount to start is collected, then while live up to the largest size" },
                    { label: "Redemptions", value: "At once up to the cash above the floor; beyond it, through the strategy's own queue, settled pro-rata at each window" },
                    { label: "Queue window", value: "7 days unless set otherwise when the queue is opened" },
                  ]}
                />
              </div>
            </Panel>
          )}

          {step === 1 && (
            <Panel label="Step 2 of 5" title="Risk appetite">
              <Grid>
                <Field label="Most in one vault (%)" value={risk.maxWeight} onChange={(v) => setRisk({ ...risk, maxWeight: v })} numeric chain />
                <Field label="Vaults held, at most (1 to 10)" value={risk.maxVaults} onChange={(v) => setRisk({ ...risk, maxVaults: v })} numeric chain />
                <Field label="Target loss ratio (%)" value={sheet.appetite.targetLossRatio} onChange={(v) => setSheet({ ...sheet, appetite: { ...sheet.appetite, targetLossRatio: v } })} numeric />
                <Field label="Maximum PML per event (% of capital)" value={sheet.appetite.maxPmlPerEvent} onChange={(v) => setSheet({ ...sheet, appetite: { ...sheet.appetite, maxPmlPerEvent: v } })} numeric />
                <Field label="Illustrative APY, low (%)" value={sheet.appetite.apyMin} onChange={(v) => setSheet({ ...sheet, appetite: { ...sheet.appetite, apyMin: v } })} numeric />
                <Field label="Illustrative APY, high (%)" value={sheet.appetite.apyMax} onChange={(v) => setSheet({ ...sheet, appetite: { ...sheet.appetite, apyMax: v } })} numeric />
              </Grid>
              <p className="mt-3 text-[13px] text-gray-500">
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
                <Field label="Maximum per Reinsurer (%)" value={sheet.diversification.maxPerCedant} onChange={(v) => setSheet({ ...sheet, diversification: { ...sheet.diversification, maxPerCedant: v } })} numeric />
                <Field label="Declared exclusions" value={sheet.diversification.exclusions} onChange={(v) => setSheet({ ...sheet, diversification: { ...sheet.diversification, exclusions: v } })} />
              </Grid>
              <p className="mt-3 text-[13px] text-gray-500">
                These limits are part of the sheet. Buying against them is possible only with a reason, which the contract records
                and holders can read.
              </p>
            </Panel>
          )}

          {step === 4 && (
            <Panel label="Step 5 of 5" title="Simulation" aside={<OriginChip origin="MODELLED" />}>
              <div className="nb-notice">
                <p className="font-semibold text-gray-800">The simulation is run by the risk model, which is not connected yet.</p>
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
                    <span className="text-[13px] text-gray-400">Waiting for the risk model</span>
                  </li>
                ))}
              </ol>
              <p className="mt-4 text-sm text-gray-700">
                You can record the draft on chain now. It takes no deposit: it is published, and deposits open, only after its
                simulation is confirmed on chain.
              </p>
            </Panel>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button type="button" className="nb-btn nb-btn--secondary" disabled={step === 0} onClick={() => setStep(step - 1)}>
              Back
            </button>
            {step < STEPS.length - 1 ? (
              <button type="button" className="nb-btn nb-btn--primary" onClick={() => setStep(step + 1)}>
                Continue
              </button>
            ) : created ? (
              <Link href={`/app/syndicate/strategy/${created}`} className="nb-btn nb-btn--primary">
                Open the draft
              </Link>
            ) : (
              <button
                type="button"
                className="nb-btn nb-btn--primary"
                disabled={errors.length > 0 || !STRATEGY_FACTORY || isCurator !== true || create.isPending || create.pending}
                onClick={submit}
              >
                Create the draft on chain
              </button>
            )}
          </div>
          <TxNote pending={create.pending} confirmed={create.confirmed} reverted={create.reverted} error={create.error} done="Draft created on chain. Keep the strategy sheet: its fingerprint is in the terms." />
        </div>

        <aside className="nb-stack nb-stack--tight">
          <Panel title="Strategy summary">
            <Facts
              rows={[
                { label: "Most in one vault", value: pct(draft.maxWeightBps) },
                { label: "Floor of free cash", value: pct(draft.bufferFloorBps) },
                { label: "Vaults, at most", value: String(draft.maxVaults || "Not read") },
                { label: "Vaults needed to invest", value: Number.isFinite(minimumVaults(draft.maxWeightBps, draft.bufferFloorBps)) ? String(minimumVaults(draft.maxWeightBps, draft.bufferFloorBps)) : "Not read" },
                { label: "Fees", value: `${pct(draft.managementFeeBps)} / ${pct(draft.performanceFeeBps)}` },
                { label: "Needed to start, largest size", value: `${formatUSDCCompact(draft.softCap)}, ${formatUSDCCompact(draft.hardCap)}` },
              ]}
            />
            {errors.length > 0 && (
              <ul className="mt-3 space-y-1 text-[13px] text-red-700">
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Strategy sheet">
            <p className="nb-break text-[13px]">{sheetHash}</p>
            <p className="mt-2 text-[13px] text-gray-500">This fingerprint goes into the terms. Publish the sheet itself so holders can check it.</p>
            <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm mt-3" onClick={download}>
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
        <p className="mt-1 text-[13px] text-amber-700">Vaults whose claims are assessed off chain settle more slowly: keep the floor of free cash higher.</p>
      )}
      <Grid>
        <Field label="Perils (comma separated)" value={u.perils} onChange={(v) => setSheet({ ...sheet, universe: { ...u, perils: v } })} />
        <Field label="Minimum Reinsurer rating" value={u.minCedantRating} onChange={(v) => setSheet({ ...sheet, universe: { ...u, minCedantRating: v } })} />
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
      <p className="nb-label mb-2">{label}</p>
      {options.length === 0 ? (
        <p className="text-[13px] text-gray-400">None on record yet.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {options.map((o) => (
            <button key={o} type="button" aria-pressed={selected.includes(o)} onClick={() => onToggle(o)} className="nb-chip">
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
      <span className="nb-label mb-1 flex items-center gap-2">
        {label}
        {chain && <OriginChip origin="ON-CHAIN" title="Enforced on chain" />}
      </span>
      <input
        type="text"
        inputMode={numeric ? "decimal" : undefined}
        value={value}
        onChange={(e) => onChange(numeric ? e.target.value.replace(/[^0-9.]/g, "") : e.target.value)}
        className="nb-input"
      />
    </label>
  );
}

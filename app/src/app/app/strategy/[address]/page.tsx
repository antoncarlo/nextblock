"use client";

import { publicFigures } from "@/lib/strategy/sheet";
import { RISK_MODEL_ATTESTERS } from "@/config/riskModel";
import { useStrategyAttester } from "@/hooks/useStrategyAttester";

import { Suspense, use, useMemo, useState } from "react";
import { useAccount } from "wagmi";
import { erc20Abi, formatUnits, isAddress, parseUnits } from "viem";
import { PageTabs, useSelectedTab, type PageTab } from "@/components/ui/PageTabs";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { OriginChip } from "@/components/ui/OriginChip";
import { ModelPending } from "@/components/ui/ModelPending";
import { AmountInput } from "@/components/deposit/AmountInput";
import { Facts, Panel, StatusPill, StrategyHero, TxNote, pct } from "@/components/strategy/StrategyUi";
import { STRATEGY_FACTORY, useStrategy, useStrategySheet, useStrategyWrite, type HeldPosition } from "@/hooks/useStrategies";
import { STRATEGY_VAULT_ABI } from "@/config/contracts";
import { REDEMPTION_QUEUE_ABI } from "@/config/redemption";
import { NEXTBLOCK_ADDRESSES } from "@/config/generated/addressBook";
import { capacityLeft, cashShareBps, fundingProgressBps, sharePrice, weightBps } from "@/lib/strategy/figures";
import { formatUSDC, formatUSDCCompact, parseUSDC, shortenAddress } from "@/lib/formatting";
import { useNowSeconds } from "@/hooks/useNowSeconds";
import { StrategyBadges } from "@/components/strategy/StrategyBadges";
import { WatchButton } from "@/components/ui/Watch";
import { useStrategyHistory } from "@/hooks/useStrategyHistory";
import { TrackRecordPanel } from "@/components/strategy/TrackRecordPanel";
import { StrategyActivityPanel } from "@/components/strategy/StrategyActivityPanel";
import { useProtocolAccess } from "@/hooks/useProtocolAccess";

const TABS: readonly PageTab[] = [
  { id: "overview", label: "Overview" },
  { id: "allocation", label: "Allocation" },
  { id: "activity", label: "Activity" },
  { id: "position", label: "Your position" },
];

// The syndicate runs the strategy and does not invest in it: its pages carry no position tab.
const SYNDICATE_TABS: readonly PageTab[] = TABS.filter((t) => t.id !== "position");

export default function StrategyPage({ params }: { params: Promise<{ address: string }> }) {
  return (
    <Suspense fallback={null}>
      <StrategyDetail params={params} />
    </Suspense>
  );
}

function StrategyDetail({ params }: { params: Promise<{ address: string }> }) {
  const { address: raw } = use(params);
  const strategy = isAddress(raw) ? (raw as `0x${string}`) : undefined;
  const { address: user } = useAccount();
  const d = useStrategy(strategy, user);
  const access = useProtocolAccess();
  // Read from the chain: the syndicate of this strategy, or a wallet holding the syndicate role
  // (UNDERWRITING_CURATOR_ROLE). Investors keep the position tab.
  const syndicateView =
    !!user && ((!!d.row?.syndicate && d.row.syndicate.toLowerCase() === user.toLowerCase()) || access.isCurator);
  const tabs = syndicateView ? SYNDICATE_TABS : TABS;
  const tab = useSelectedTab(tabs);
  const own = d.row;
  const { news } = useStrategyHistory(useMemo(() => (own ? [own] : []), [own]));

  if (!STRATEGY_FACTORY) return <Notice text="Strategies are not deployed on this network yet." />;
  if (!strategy) return <Notice text="This is not a strategy address." />;
  const r = d.row;
  if (!d.isLoading && (!r || r.name === null)) return <Notice text="No strategy answers at this address." />;

  const m = r?.mandate ?? null;
  const price = sharePrice(r?.nav ?? null, r?.supply ?? null);
  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#FAFAF8" }}>
      <StrategyHero
        crumbs={[{ label: "Strategies", href: "/app/strategies" }, { label: r?.name ?? "Strategy" }]}
        title={r?.name ?? "Strategy"}
        subtitle={r?.syndicate ? `Managed by ${shortenAddress(r.syndicate)} · ${r.symbol ?? "nbST"}` : undefined}
        badge={
          r ? (
            <>
              <StatusPill status={r.status} />
              <StrategyBadges news={news.get(strategy.toLowerCase())} />
              <WatchButton address={strategy} name={r.name ?? strategy} size={22} dark />
            </>
          ) : undefined
        }
        stats={[
          { label: "NAV", value: r?.nav == null ? "—" : formatUSDCCompact(r.nav), origin: "ON-CHAIN" },
          { label: "USDC per nbST", value: price === null ? "—" : `$${(Number(price) / 1e6).toFixed(4)}`, origin: "ON-CHAIN" },
          { label: "Vaults held", value: r?.heldVaults ? `${r.heldVaults.length} of ${m?.maxVaults ?? "—"}` : "—", origin: "ON-CHAIN" },
          { label: "Cash / floor", value: `${pct(cashShareBps(r?.idle ?? null, r?.nav ?? null))} / ${pct(m?.bufferFloorBps)}`, origin: "COMPUTED" },
          { label: "Capacity open", value: (() => { const c = capacityLeft(r?.nav ?? null, m?.hardCap); return c === null ? "—" : formatUSDCCompact(c); })(), origin: "COMPUTED" },
          { label: "Fees", value: `${pct(m?.managementFeeBps)} / ${pct(m?.performanceFeeBps)}`, origin: "ON-CHAIN" },
        ]}
      />
      {r?.exitsHeld && (
        <div className="glass-note glass-note-warn mx-auto mt-6 p-4 text-sm" style={{ maxWidth: 1200 }}>
          A vault this strategy holds has a claim awaiting a decision (or is paused). Until it is decided nobody leaves the
          strategy and the syndicate buys nothing in that vault. You can still put money in: it waits apart, outside the price,
          and becomes nbST after the decision, so the claim is neither your loss nor your gain.
        </div>
      )}
      <div style={{ backgroundColor: "#F2F1EE", padding: "16px 32px 0", borderBottom: "1px solid rgba(0,0,0,0.06)" }}>
        <div className="mx-auto" style={{ maxWidth: 1200 }}>
          <PageTabs tabs={tabs} />
        </div>
      </div>
      <div className="mx-auto flex flex-col gap-6" style={{ maxWidth: 1200, padding: "32px" }}>
        {tab === "overview" && <Overview d={d} />}
        {tab === "allocation" && <Allocation positions={d.positions} nav={r?.nav ?? null} maxWeight={m?.maxWeightBps ?? null} />}
        {tab === "activity" && <StrategyActivityPanel strategy={strategy} />}
        {tab === "position" && !syndicateView && <YourPosition d={d} strategy={strategy} />}
      </div>
    </div>
  );
}

function Notice({ text }: { text: string }) {
  return (
    <div className="mx-auto p-10 text-sm text-gray-600" style={{ maxWidth: 1200 }}>
      {text}
    </div>
  );
}

function Overview({ d }: { d: ReturnType<typeof useStrategy> }) {
  const r = d.row;
  const m = r?.mandate;
  const lifecycle = useStrategyWrite();
  const now = useNowSeconds();
  const canActivate = r?.status === "funding" && r.nav !== null && m && r.nav >= m.softCap;
  const canExpire = r?.status === "funding" && now > 0n && r.fundingDeadline !== null && now > r.fundingDeadline && r.nav !== null && m && r.nav < m.softCap;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {r && (
        <div className="min-w-0 lg:col-span-2">
          <TrackRecordPanel row={r} positions={d.positions} />
        </div>
      )}
      <Panel label="Mandate" title="Fixed at creation, never changed" aside={<OriginChip origin="ON-CHAIN" />}>
        <Facts
          rows={[
            { label: "Maximum weight per vault", value: pct(m?.maxWeightBps) },
            { label: "Buffer floor (cash kept)", value: pct(m?.bufferFloorBps) },
            { label: "Vaults held, at most", value: m ? String(m.maxVaults) : "—" },
            { label: "Management fee, yearly", value: pct(m?.managementFeeBps) },
            { label: "Performance fee, above high-water mark", value: pct(m?.performanceFeeBps) },
            { label: "Soft cap / hard cap", value: m ? `${formatUSDCCompact(m.softCap)} / ${formatUSDCCompact(m.hardCap)}` : "—" },
            { label: "Strategy sheet (hash)", value: m ? <span title={m.sheetHash}>{m.sheetHash.slice(0, 10)}…</span> : "—" },
          ]}
        />
        <p className="mt-3 text-xs text-gray-500">
          A different mandate is a different strategy: if the syndicate wants other limits it publishes a new one, and you choose
          whether to move.
        </p>
      </Panel>
      <Panel label="Lifecycle" title={r?.status === "funding" ? "Raising to the soft cap" : "Status"} aside={r ? <StatusPill status={r.status} /> : undefined}>
        <Facts
          rows={[
            { label: "Raised of soft cap", value: pct(fundingProgressBps(r?.nav ?? null, m?.softCap)), origin: "COMPUTED" },
            { label: "Funding deadline", value: r?.fundingDeadline ? new Date(Number(r.fundingDeadline) * 1000).toLocaleDateString() : "—" },
            // The factory records only the hash of a simulation report. Until the report itself
            // is published there is nothing an investor can read, so the label says exactly that.
            { label: "Simulation report", value: r?.simulationAttested ? "Hash recorded, report not published" : "Not attested", origin: "ON-CHAIN" },
          ]}
        />
        {(canActivate || canExpire) && (
          <div className="mt-4">
            <button
              type="button"
              className="glass-btn glass-btn-primary glass-btn-sm"
              disabled={lifecycle.isPending || lifecycle.pending}
              onClick={() =>
                lifecycle.writeContract({ address: r!.address, abi: STRATEGY_VAULT_ABI, functionName: canActivate ? "activate" : "expire" })
              }
            >
              {canActivate ? "Open the strategy (soft cap reached)" : "Close the funding and refund"}
            </button>
            <p className="mt-1 text-xs text-gray-500">Anyone may send this: the contract checks the condition itself.</p>
            <TxNote pending={lifecycle.pending} confirmed={lifecycle.confirmed} reverted={lifecycle.reverted} error={lifecycle.error} done="Done on-chain." />
          </div>
        )}
      </Panel>
      <div className="lg:col-span-2">
        <ModelFigures strategy={r?.address} sheetHash={m?.sheetHash} />
      </div>
    </div>
  );
}

/** Expected return, chance of a claim and the bad year, from the verified strategy sheet. */
function ModelFigures({ strategy, sheetHash }: { strategy?: `0x${string}`; sheetHash?: string }) {
  // Public only once a recognised risk-model attester (Wavenure) has attested the simulation.
  const sheet = useStrategySheet(strategy, sheetHash);
  const f = publicFigures(sheet, useStrategyAttester(strategy), RISK_MODEL_ATTESTERS);
  if (!f) return <ModelPending what="Expected return, chance of a claim in the year and the bad year" />;
  return (
    <Panel label="Model" title="What the strategy sheet expects" aside={<OriginChip origin="MODELLED" title="From the strategy sheet, verified against the hash in the mandate" />}>
      <Facts
        rows={[
          { label: "Expected return, a year", value: pct(Math.round(f.expectedReturn * 10_000)) },
          { label: "Chance of at least one claim in the year", value: f.pAnyHit === null ? "—" : pct(Math.round(f.pAnyHit * 10_000)) },
          { label: "Bad year (every tranche hit)", value: <span className="text-red-700">{pct(Math.round(f.badYear * 10_000))}</span> },
        ]}
      />
      <p className="mt-3 text-xs text-gray-500">
        Model figures from the sheet the syndicate published with the strategy, shown because the risk model (Wavenure) has attested
        the simulation on-chain and the sheet matches the hash written in the mandate. They are expectations, not results: the bad year is what the strategy can lose.
      </p>
    </Panel>
  );
}

function Allocation({ positions, nav, maxWeight }: { positions: HeldPosition[]; nav: bigint | null; maxWeight: number | null }) {
  const columns: Column<HeldPosition>[] = [
    { key: "vault", header: "Vault", render: (p) => <span className="text-gray-900">{p.name ?? shortenAddress(p.vault)}</span> },
    { key: "value", header: "Value", align: "right", render: (p) => <span className="font-mono text-[13px]">{p.value === null ? "Not read" : formatUSDC(p.value)}</span> },
    {
      key: "weight",
      header: "Weight / max",
      align: "right",
      render: (p) => <span className="font-mono text-[13px]">{pct(weightBps(p.value, nav))} / {pct(maxWeight)}</span>,
    },
    {
      key: "queue",
      header: "Exit request",
      align: "right",
      render: (p) => <span className="text-xs text-gray-600">{p.requestOpen ? `Queued, epoch ${p.epochId?.toString()}` : "None"}</span>,
    },
    { key: "state", header: "Vault", align: "right", render: (p) => <span className="text-xs text-gray-600">{p.vaultHeld ? "Paused" : "Open"}</span> },
  ];
  return (
    <Panel label="Look-through" title="Vaults the strategy holds" aside={<OriginChip origin="ON-CHAIN" />}>
      <DataTable columns={columns} groups={[{ rows: positions }]} rowKey={(p) => p.vault} empty="The strategy holds no vault yet: its capital is in cash." />
    </Panel>
  );
}

function YourPosition({ d, strategy }: { d: ReturnType<typeof useStrategy>; strategy: `0x${string}` }) {
  const { address: user } = useAccount();
  const [amount, setAmount] = useState("");
  const [out, setOut] = useState("");
  const [queued, setQueued] = useState("");
  const approve = useStrategyWrite();
  const deposit = useStrategyWrite();
  const settle = useStrategyWrite();
  const cancel = useStrategyWrite();
  const withdraw = useStrategyWrite();
  const queueApprove = useStrategyWrite();
  const request = useStrategyWrite();
  const u = d.user;
  if (!user) return <Notice text="Connect your wallet to see and change your position." />;

  const assets = amount ? parseUSDC(amount) : 0n;
  // Strategies of the current code take money at any time (depositRoom); the first
  // ones only through maxDeposit.
  const room = u.depositRoom ?? u.maxDeposit ?? 0n;
  const waits = u.depositsWait === true;
  const pending = u.pending ?? 0n;
  const needsApproval = (u.allowance ?? 0n) < assets;
  const outAssets = out ? parseUSDC(out) : 0n;
  let queuedShares = 0n;
  try {
    queuedShares = queued ? parseUnits(queued, 18) : 0n;
  } catch {
    queuedShares = 0n;
  }
  const queue = d.wiring.exitQueue && !/^0x0{40}$/i.test(d.wiring.exitQueue) ? d.wiring.exitQueue : null;
  const done = () => d.refetch();

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Panel label="Your position" title={u.assets === null ? "—" : formatUSDC(u.assets)} aside={<OriginChip origin="ON-CHAIN" />}>
        <Facts
          rows={[
            { label: "nbST held", value: u.shares === null ? "—" : Number(formatUnits(u.shares, 18)).toLocaleString(undefined, { maximumFractionDigits: 4 }) },
            { label: "Leave now, at most", value: u.maxWithdraw === null ? "—" : formatUSDC(u.maxWithdraw) },
            { label: "USDC in your wallet", value: u.usdc === null ? "—" : formatUSDC(u.usdc) },
          ]}
        />
      </Panel>
      <Panel label="Subscribe" title="Deposit USDC">
        {pending > 0n && (
          <div className="glass-note mb-4 p-3 text-sm">
            <p className="text-gray-800">
              {formatUSDC(pending)} of yours {waits ? "waits for the claim decision" : "is ready to become nbST"}.
            </p>
            <div className="mt-2 flex gap-2">
              {!waits && (
                <button
                  type="button"
                  className="glass-btn glass-btn-primary"
                  disabled={settle.pending}
                  onClick={() => settle.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: "settleDeposit", args: [user] }, { onSuccess: done })}
                >
                  Receive my nbST
                </button>
              )}
              <button
                type="button"
                className="glass-btn glass-btn-secondary"
                disabled={cancel.pending}
                onClick={() => cancel.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: "cancelDeposit", args: [] }, { onSuccess: done })}
              >
                Take it back
              </button>
            </div>
            <TxNote {...settle} done="Your nbST are in your wallet." />
            <TxNote {...cancel} done="The USDC is back in your wallet." />
          </div>
        )}
        {room === 0n ? (
          <p className="text-sm text-gray-600">
            Deposits are closed for your wallet now: the strategy is not raising, it is full, it is paused, or your wallet is
            not whitelisted.
          </p>
        ) : (
          <>
            <AmountInput value={amount} onChange={setAmount} maxAmount={room} maxLabel="Open to you" />
            {waits && (
              <p className="mt-2 text-xs text-gray-600">
                A claim on a vault the strategy holds is being decided. Your USDC waits apart and becomes nbST at the price after
                the decision: the claim is not yours.
              </p>
            )}
            <button
              type="button"
              className="glass-btn glass-btn-primary mt-3 w-full"
              disabled={assets === 0n || assets > room || approve.pending || deposit.pending}
              onClick={() =>
                needsApproval
                  ? approve.writeContract({ address: NEXTBLOCK_ADDRESSES.usdc as `0x${string}`, abi: erc20Abi, functionName: "approve", args: [strategy, assets] }, { onSuccess: done })
                  : u.depositRoom !== null
                    ? deposit.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: "requestDeposit", args: [assets, user] }, { onSuccess: done })
                    : deposit.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: "deposit", args: [assets, user] }, { onSuccess: done })
              }
            >
              {needsApproval ? "Approve USDC" : waits ? "Deposit (nbST after the decision)" : "Deposit"}
            </button>
            <TxNote {...approve} done="USDC approved. Now deposit." />
            <TxNote {...deposit} done={waits ? "Deposited: your USDC waits for the decision." : "Deposited: your nbST are in your wallet."} />
          </>
        )}
      </Panel>
      <Panel label="Leave" title="Withdraw or queue">
        <AmountInput value={out} onChange={setOut} maxAmount={u.maxWithdraw ?? 0n} maxLabel="From the strategy's cash" />
        <button
          type="button"
          className="glass-btn glass-btn-secondary mt-3 w-full"
          disabled={outAssets === 0n || outAssets > (u.maxWithdraw ?? 0n) || withdraw.pending}
          onClick={() => withdraw.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: "withdraw", args: [outAssets, user, user] }, { onSuccess: done })}
        >
          Withdraw now
        </button>
        <TxNote {...withdraw} done="Withdrawn: the USDC is in your wallet." />
        <div className="mt-5 border-t pt-4" style={{ borderColor: "rgba(15,18,24,0.08)" }}>
          <p className="text-xs text-gray-600">
            Above the cash, give notice in the strategy&apos;s queue: at the end of the window you receive your share of what the
            strategy can free, pro-rata with everyone else, and the rest back as nbST.
          </p>
          {queue ? (
            <>
              <input
                type="text"
                inputMode="decimal"
                placeholder="nbST to queue"
                value={queued}
                onChange={(e) => setQueued(e.target.value.replace(/[^0-9.]/g, ""))}
                className="font-mono-num mt-2 w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm"
              />
              <button
                type="button"
                className="glass-btn glass-btn-secondary glass-btn-sm mt-2"
                disabled={queuedShares === 0n || queuedShares > (u.shares ?? 0n) || queueApprove.pending || request.pending}
                onClick={() =>
                  queueApprove.confirmed
                    ? request.writeContract({ address: queue, abi: REDEMPTION_QUEUE_ABI, functionName: "requestRedemption", args: [queuedShares] }, { onSuccess: done })
                    : queueApprove.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: "approve", args: [queue, queuedShares] })
                }
              >
                {queueApprove.confirmed ? "Give notice" : "Approve nbST for the queue"}
              </button>
              <TxNote {...queueApprove} done="Approved. Now give notice." />
              <TxNote {...request} done="Notice given: your nbST wait in the queue until the window closes." />
            </>
          ) : (
            <p className="mt-2 text-xs text-gray-500">The strategy&apos;s exit queue is not bound yet.</p>
          )}
        </div>
      </Panel>
    </div>
  );
}


/** Every subscription, redemption and order of the strategy, newest first, from the indexer. */

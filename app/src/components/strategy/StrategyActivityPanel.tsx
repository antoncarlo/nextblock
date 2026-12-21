"use client";

import { DataTable, type Column } from "@/components/ui/DataTable";
import { OriginChip } from "@/components/ui/OriginChip";
import { Panel } from "@/components/strategy/StrategyUi";
import { useStrategyActivity, type StrategyEvent } from "@/hooks/useStrategyActivity";
import { formatUSDC, shortenAddress } from "@/lib/formatting";

const EVENT_LABEL: Record<StrategyEvent["kind"], string> = {
  DEPOSIT: "LP subscribed",
  WITHDRAW: "LP redeemed",
  INCREASE: "Syndicate bought a vault",
  OVERRIDE: "Bought against the compatibility check",
  REDUCE_REQUEST: "Syndicate asked a vault to redeem",
  REDUCE_CLAIM: "Redemption from a vault received",
};

/** A strategy's subscriptions, redemptions and orders, newest first. Shared by the public and the syndicate pages. */
export function StrategyActivityPanel({ strategy }: { strategy: `0x${string}` }) {
  const a = useStrategyActivity(strategy);
  const columns: Column<StrategyEvent>[] = [
    { key: "when", header: "When", render: (e) => <span className="text-[13px] text-gray-600">{new Date(e.timestamp * 1000).toLocaleString()}</span> },
    { key: "what", header: "What", render: (e) => <span className="text-sm text-gray-900">{EVENT_LABEL[e.kind]}</span> },
    {
      key: "who",
      header: "Vault or wallet",
      render: (e) => <span className="font-mono text-[13px] text-gray-600">{e.vaultName ?? (e.party ? shortenAddress(e.party) : "Not read")}</span>,
    },
    { key: "amount", header: "USDC", align: "right", render: (e) => <span className="nb-num">{e.assets === null ? "Not read" : formatUSDC(e.assets)}</span> },
    {
      key: "tx",
      header: "",
      align: "right",
      render: (e) => (
        <a href={`https://sepolia.basescan.org/tx/${e.txHash}`} target="_blank" rel="noreferrer" className="nb-link text-[13px]">
          Transaction
        </a>
      ),
    },
  ];
  return (
    <Panel label="Activity" title="What happened in this strategy" aside={<OriginChip origin="ON-CHAIN" title="From the record of the strategy's events on chain" />}>
      {a.failed ? (
        <p className="text-sm text-gray-600">The record of events is not answering. The activity shows when it does.</p>
      ) : (
        <DataTable columns={columns} groups={[{ title: "", rows: a.events }]} rowKey={(e) => e.id} loading={a.loading} empty="Nothing has happened in this strategy yet." />
      )}
    </Panel>
  );
}

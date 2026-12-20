'use client';

import { useMemo, useState } from 'react';
import { useReadContracts } from 'wagmi';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { HeroStats } from '@/components/ui/HeroStats';
import { OriginChip } from '@/components/ui/OriginChip';
import { RedemptionFlow } from '@/components/portfolio/RedemptionFlow';
import { AllExitQueuesPanel, StrategyExitsPanel } from '@/components/portfolio/ExitQueuesPanels';
import { ExitHoldNotice, useExitHold } from '@/components/deposit/ExitHoldNotice';
import { useRedemptionQueue } from '@/hooks/useRedemptionQueue';
import { useWalletActivity } from '@/hooks/useWalletActivity';
import { usePortfolioSummary } from '@/hooks/usePortfolioSummary';
import { getRedemptionQueueAddress, REDEMPTION_QUEUE_ABI } from '@/config/redemption';
import { INSURANCE_VAULT_ABI, NAV_ORACLE_ABI } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { averageSettlementWait, estimatedFill, requestStatus, requestsEmptyMessage, waitText, type RequestStatus } from '@/lib/portfolio/figures';
import { formatUSDC } from '@/lib/formatting';
import { SHARE_SYMBOL } from '@/lib/disclosure';

const ZERO = '0x0000000000000000000000000000000000000000' as const;
const LAST_EPOCHS = 5;

/** The six rules of our RedemptionQueue, in the words shown to investors. */
export const QUEUE_RULES = [
  'Requests made during an epoch wait together until it matures (every 7 days).',
  'At settlement the free buffer is shared pro-rata across all requests of the epoch.',
  'What cannot be paid returns to you as shares and keeps earning.',
  'One request is open at a time: collect a settled one before making another.',
  'The queue is served before anyone else draws on the buffer.',
  'Exits pause while a claim against the vault awaits its decision, or while the vault is paused.',
];

interface RequestRow {
  epochId: bigint;
  shares: bigint;
  timestamp: number;
  claimed: boolean;
  assetsPaid: bigint;
  sharesReturned: bigint;
  status: RequestStatus;
  fromChainOnly: boolean;
}

type Epoch = { totalSharesRequested: bigint; settledShares: bigint; settledAt: number; settled: boolean };
type Read = { status: 'success' | 'failure'; result?: unknown } | undefined;

function asEpoch(r: Read): Epoch | null {
  if (r?.status !== 'success' || !Array.isArray(r.result)) return null;
  const t = r.result as unknown[];
  return { totalSharesRequested: t[0] as bigint, settledShares: t[1] as bigint, settledAt: Number(t[3] as bigint), settled: t[4] as boolean };
}

/** I-7: the investor's redemption requests, the state of the queue, and the way to ask for more. */
export function RedemptionsTab() {
  const queueAddress = getRedemptionQueueAddress();
  const q = useRedemptionQueue(queueAddress);
  const { activity, state } = useWalletActivity();
  const summary = usePortfolioSummary();
  const vault = q.vault ?? ZERO;
  const hold = useExitHold(q.vault);
  const { navOracle } = useAddresses();
  const now = Number(useNowSeconds());
  // The price the oracle attests for the vault: it prices collateral, not this queue.
  const nav = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: navOracle, abi: NAV_ORACLE_ABI, functionName: 'getNav' as const, args: [vault] as const },
      { address: navOracle, abi: NAV_ORACLE_ABI, functionName: 'maxStaleness' as const },
    ],
    query: { enabled: vault !== ZERO, refetchInterval: 60_000 },
  });

  const requested = activity.items.filter((i) => i.kind === 'request');
  const epochIds = useMemo(() => {
    const ids = new Set<bigint>(requested.map((r) => r.epochId as bigint));
    ids.add(q.currentEpochId);
    for (let k = 1n; k <= BigInt(LAST_EPOCHS) && q.currentEpochId - k >= 0n; k++) ids.add(q.currentEpochId - k);
    return [...ids];
  }, [requested, q.currentEpochId]);

  const { data } = useReadContracts({
    allowFailure: true,
    contracts: [
      ...epochIds.map((id) => ({ address: queueAddress ?? ZERO, abi: REDEMPTION_QUEUE_ABI, functionName: 'epochs' as const, args: [id] as const })),
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'maxWithdraw' as const, args: [queueAddress ?? ZERO] as const },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'totalAssets' as const },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'name' as const },
    ],
    query: { enabled: q.available && vault !== ZERO, refetchInterval: 30_000 },
  });
  const epochs = new Map<bigint, Epoch | null>(epochIds.map((id, i) => [id, asEpoch(data?.[i] as Read)]));
  const tail = data?.slice(epochIds.length) as Read[] | undefined;
  const free = tail?.[0]?.status === 'success' ? (tail[0].result as bigint) : 0n;
  const totalAssets = tail?.[1]?.status === 'success' ? (tail[1].result as bigint) : 0n;
  const vaultName = tail?.[2]?.status === 'success' ? String(tail[2].result) : null;

  const price = summary.queueVaultPrice;
  const unit = summary.queueVaultShareUnit;
  const value = (s: bigint) => (unit > 0n ? (s * price) / unit : 0n);

  const rows: RequestRow[] = requested.map((r) => {
    const claim = activity.items.find((c) => c.kind === 'claim' && c.epochId === r.epochId);
    const settled = epochs.get(r.epochId as bigint)?.settled ?? false;
    return {
      epochId: r.epochId as bigint,
      shares: r.shares ?? 0n,
      timestamp: r.timestamp,
      claimed: !!claim,
      assetsPaid: claim?.assets ?? 0n,
      sharesReturned: claim?.shares ?? 0n,
      status: requestStatus({ settled, claimed: !!claim, sharesRequested: r.shares ?? 0n, sharesReturned: claim?.shares ?? 0n }),
      fromChainOnly: false,
    };
  });
  // A request just made may not be indexed yet: the chain already knows it.
  if (q.openEpochRequested > 0n && !rows.some((r) => r.epochId === q.currentEpochId)) {
    rows.unshift({
      epochId: q.currentEpochId,
      shares: q.openEpochRequested,
      timestamp: 0,
      claimed: false,
      assetsPaid: 0n,
      sharesReturned: 0n,
      status: 'Queued',
      fromChainOnly: true,
    });
  }

  const [selected, setSelected] = useState<string>('');
  const current = epochs.get(q.currentEpochId);
  const fill = estimatedFill(free, current?.totalSharesRequested ?? 0n, price, unit === 0n ? 1n : unit);

  const pending = rows.filter((r) => r.status === 'Queued').reduce((s, r) => s + value(r.shares), 0n);
  const claimableNow =
    q.claimable && q.claimable.settled && q.claimable.hasRequest && !q.claimable.alreadyClaimed ? q.claimable.assetsPaid : 0n;

  const columns: Column<RequestRow>[] = [
    { key: 'epoch', header: 'Epoch', render: (r) => <span className="font-mono">#{r.epochId.toString()}</span> },
    { key: 'shares', header: `Shares (${SHARE_SYMBOL})`, align: 'right', render: (r) => <span className="font-mono">{unit > 0n ? (Number(r.shares) / Number(unit)).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '—'}</span> },
    { key: 'value', header: 'Est. value', align: 'right', render: (r) => <span className="font-mono">{formatUSDC(value(r.shares))}</span> },
    { key: 'paid', header: 'Paid', align: 'right', render: (r) => <span className="font-mono">{r.claimed ? formatUSDC(r.assetsPaid) : '—'}</span> },
    {
      key: 'fill',
      header: 'Est. fill',
      align: 'right',
      render: (r) =>
        r.status === 'Queued' && r.epochId === q.currentEpochId && fill !== null ? (
          <span className="font-mono" title="Free buffer over the value requested in this epoch, if it were settled now">
            {(fill * 100).toFixed(0)}%
          </span>
        ) : (
          '—'
        ),
    },
    { key: 'status', header: 'Status', align: 'right', render: (r) => <StatusChip status={r.status} /> },
  ];

  const recent = Array.from({ length: LAST_EPOCHS }, (_, k) => q.currentEpochId - BigInt(k + 1))
    .filter((id) => id >= 0n)
    .map((id) => epochs.get(id))
    .filter((e): e is Epoch => !!e && e.settled && e.totalSharesRequested > 0n);
  const fillRate =
    recent.length === 0
      ? null
      : recent.reduce((s, e) => s + Number(e.settledShares) / Number(e.totalSharesRequested), 0) / recent.length;

  // Request to settlement of its epoch, over this wallet's own requests.
  const wait = averageSettlementWait(
    rows.map((r) => ({ requestedAt: r.timestamp, settledAt: epochs.get(r.epochId)?.settled ? (epochs.get(r.epochId)?.settledAt ?? 0) : 0 })),
  );
  const attested = nav.data?.[0]?.status === 'success' ? Number((nav.data[0].result as readonly [bigint, number, bigint])[2]) : null;
  const staleness = nav.data?.[1]?.status === 'success' ? Number(nav.data[1].result as bigint) : null;

  if (!q.available) {
    return (
      <div className="space-y-6">
        <AllExitQueuesPanel />
        <div className="glass p-6 text-sm text-gray-500">The main vault&apos;s redemption queue is not configured on this deployment.</div>
        <StrategyExitsPanel />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <HeroStats
        items={[
          { label: 'Pending', value: formatUSDC(pending), origin: 'ESTIMATE', note: 'Queued shares at today\'s price' },
          { label: 'Claimable now', value: formatUSDC(claimableNow), origin: 'ON-CHAIN' },
          { label: 'Open requests', value: String(rows.filter((r) => r.status === 'Queued' || r.status === 'Claimable').length), origin: 'ON-CHAIN' },
          {
            label: 'Current epoch matures',
            value: q.currentEpochMaturesAt > 0 ? new Date(q.currentEpochMaturesAt * 1000).toLocaleDateString() : '—',
            origin: 'ON-CHAIN',
            note: `Epoch #${q.currentEpochId.toString()}`,
          },
          { label: 'Estimated fill', value: fill === null ? '—' : `${(fill * 100).toFixed(0)}%`, origin: 'ESTIMATE', note: 'If the epoch settled now' },
        ]}
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <AllExitQueuesPanel mainQueue={queueAddress} />
          <section className="glass">
            <header className="flex items-start justify-between gap-3 px-5 pt-5">
              <div>
                <p className="section-label">Your redemption requests · {vaultName ?? 'main vault'}</p>
                <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
                  {rows.length === 1 ? '1 request' : `${rows.length} requests`} · pro-rata queue
                </h2>
              </div>
              <OriginChip origin={state === 'ready' ? 'INDEXED' : 'ON-CHAIN'} />
            </header>
            <DataTable
              columns={columns}
              groups={[{ rows }]}
              rowKey={(r) => r.epochId.toString()}
              selectedKey={selected || rows[0]?.epochId.toString()}
              onSelect={(r) => setSelected(r.epochId.toString())}
              loading={state === 'loading'}
              empty={requestsEmptyMessage(state)}
            />
            {state === 'unavailable' && rows.length > 0 && (
              <p className="px-5 pt-3 text-xs text-amber-700">{requestsEmptyMessage('unavailable')}</p>
            )}
            <p className="px-5 pb-5 pt-3 text-xs leading-relaxed text-gray-500">
              Paid is what reached your wallet. Est. fill is the share of the current epoch the free buffer would pay if it were
              settled now: an estimate that moves with deposits, premiums and other requests until settlement. The payer is always
              the contract, never a person.
            </p>
          </section>

          <section className="glass p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="section-label">Vault buffer and epoch</p>
                <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
                  Free buffer {formatUSDC(free)}
                </h2>
              </div>
              <OriginChip origin="ON-CHAIN" />
            </div>
            <BufferBar total={totalAssets} free={free} requested={value(current?.totalSharesRequested ?? 0n)} />
            <dl className="mt-4 grid gap-4 sm:grid-cols-3 text-sm">
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Epoch matures</dt>
                <dd className="mt-1">{q.currentEpochMaturesAt > 0 ? new Date(q.currentEpochMaturesAt * 1000).toLocaleString() : '—'}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Requested this epoch</dt>
                <dd className="mt-1">{formatUSDC(value(current?.totalSharesRequested ?? 0n))}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Fill, last {LAST_EPOCHS} epochs</dt>
                <dd className="mt-1">{fillRate === null ? 'No settled epoch with requests yet' : `${(fillRate * 100).toFixed(0)}%`}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Avg settlement, your requests</dt>
                <dd className="mt-1" title="From each request to the settlement of its epoch">{wait === null ? 'No settled request yet' : waitText(wait)}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Vault price attested</dt>
                <dd className="mt-1">
                  {attested === null
                    ? 'No valid attestation'
                    : `${now > attested ? waitText(now - attested) : 'just now'} ago${staleness !== null ? `, valid until ${new Date((attested + staleness) * 1000).toLocaleString()}` : ''}`}
                </dd>
              </div>
            </dl>
            <div className="mt-4 empty:hidden">
              <ExitHoldNotice hold={hold} />
            </div>
          </section>
          <StrategyExitsPanel />
        </div>

        <aside className="space-y-6 lg:sticky lg:top-24 lg:self-start">
          <RedemptionFlow queueAddress={queueAddress} />
          <section className="glass p-5">
            <p className="section-label">How the queue works</p>
            <ol className="mt-3 space-y-2 text-sm text-gray-700">
              {QUEUE_RULES.map((rule, i) => (
                <li key={rule} className="flex gap-2">
                  <span className="font-semibold text-gray-400">{i + 1}</span>
                  <span>{rule}</span>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}

function StatusChip({ status }: { status: RequestStatus }) {
  const tone: Record<RequestStatus, string> = { Queued: '#B45309', Claimable: '#047857', Partial: '#1B3A6B', Claimed: '#4B5563' };
  return (
    <span className="glass-pill" style={{ color: tone[status], fontSize: 11, fontWeight: 600 }}>
      {status}
    </span>
  );
}

function BufferBar({ total, free, requested }: { total: bigint; free: bigint; requested: bigint }) {
  if (total === 0n) return <p className="mt-4 text-sm text-gray-400">The vault holds no assets yet.</p>;
  const pct = (v: bigint) => Math.min(100, Number((v * 10_000n) / total) / 100);
  const committed = total > free ? total - free : 0n;
  return (
    <div className="mt-4">
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-gray-100">
        <div style={{ width: `${pct(committed)}%`, background: '#1B3A6B' }} title="Committed to lines and reserves" />
        <div style={{ width: `${pct(free)}%`, background: '#2F7D6D' }} title="Free buffer" />
      </div>
      <div className="mt-2 flex flex-wrap gap-4 text-xs text-gray-600">
        <span>Committed {formatUSDC(committed)}</span>
        <span>Free buffer {formatUSDC(free)}</span>
        <span>Requested in queue {formatUSDC(requested)}</span>
      </div>
    </div>
  );
}

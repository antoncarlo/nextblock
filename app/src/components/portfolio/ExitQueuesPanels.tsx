'use client';

import Link from 'next/link';
import { useAccount, useReadContracts } from 'wagmi';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { OriginChip } from '@/components/ui/OriginChip';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { useExitQueues, useStrategyExits, type ExitQueueRow } from '@/hooks/useExitQueues';
import type { StrategyExitEvent, StrategyExitRow } from '@/lib/portfolio/queues';
import { formatUSDC, shortenAddress } from '@/lib/formatting';

type Addr = `0x${string}`;

const productHref = (r: { kind: 'vault' | 'strategy'; product: string }) =>
  r.kind === 'strategy' ? `/app/strategy/${r.product}` : `/app/vault/${r.product}?tab=position`;

/** The wallet's open request in every exit queue, vaults and strategies together. */
export function AllExitQueuesPanel({ mainQueue }: { mainQueue?: Addr }) {
  const { address } = useAccount();
  const { rows, queuesRead, isLoading, failed } = useExitQueues(address);

  const columns: Column<ExitQueueRow>[] = [
    {
      key: 'product',
      header: 'Product',
      render: (r) => (
        <div>
          <p className="text-gray-900">{r.name ?? shortenAddress(r.product)}</p>
          <p className="text-xs text-gray-500">{r.kind === 'strategy' ? 'Strategy · nbST' : 'Vault · nbRV'}</p>
        </div>
      ),
    },
    { key: 'epoch', header: 'Epoch', render: (r) => <span className="font-mono">#{r.epochId?.toString() ?? '—'}</span> },
    { key: 'value', header: 'Est. value', align: 'right', render: (r) => <span className="font-mono">{r.value === null ? 'Not read' : formatUSDC(r.value)}</span> },
    {
      key: 'epochShare',
      header: 'Share of epoch',
      align: 'right',
      render: (r) => (
        <span className="font-mono" title="Your request over everything asked in the same epoch: settlement is pro-rata, so every request gets the same fraction">
          {r.standing?.epochShareBps == null ? '—' : `${(r.standing.epochShareBps / 100).toFixed(2)}%`}
        </span>
      ),
    },
    {
      key: 'payable',
      header: 'Payable now (est.)',
      align: 'right',
      render: (r) => (
        <span className="font-mono" title="What the free buffer would pay this request if the epoch settled now; moves with deposits, premiums and other requests">
          {r.standing?.payableNow == null ? '—' : formatUSDC(r.standing.payableNow)}
        </span>
      ),
    },
    {
      key: 'claim',
      header: 'To collect',
      align: 'right',
      render: (r) => <span className="font-mono">{r.state === 'claimable' ? formatUSDC(r.claimableAssets) : '—'}</span>,
    },
    {
      key: 'state',
      header: 'Status',
      align: 'right',
      render: (r) => (
        <span className="glass-pill" style={{ color: r.state === 'claimable' ? '#047857' : '#B45309', fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999 }}>
          {r.state === 'claimable' ? 'Claimable' : r.paused ? 'Queued · paused' : 'Queued'}
        </span>
      ),
    },
    {
      key: 'go',
      header: '',
      align: 'right',
      render: (r) =>
        mainQueue && r.queue.toLowerCase() === mainQueue.toLowerCase() ? (
          <span className="text-xs text-gray-500">Below</span>
        ) : (
          <Link href={productHref(r)} className="text-xs underline" style={{ color: '#1B3A6B' }}>
            Open
          </Link>
        ),
    },
  ];

  return (
    <section className="glass">
      <header className="flex items-start justify-between gap-3 px-5 pt-5">
        <div>
          <p className="section-label">All your exit queues</p>
          <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
            {rows.length === 1 ? '1 open request' : `${rows.length} open requests`} across {queuesRead} {queuesRead === 1 ? 'queue' : 'queues'}
          </h2>
        </div>
        <OriginChip origin="ON-CHAIN" />
      </header>
      {!address ? (
        <p className="p-6 text-sm text-gray-500">Connect your wallet to see your requests in every queue.</p>
      ) : failed ? (
        <p className="p-6 text-sm text-amber-700">The queues could not be read now. This is not an empty list: try again shortly.</p>
      ) : (
        <DataTable
          columns={columns}
          groups={[{ rows }]}
          rowKey={(r) => r.queue}
          loading={isLoading}
          empty="No open or uncollected request in any vault or strategy queue."
        />
      )}
      <p className="px-5 pb-5 pt-3 text-xs leading-relaxed text-gray-500">
        Every vault and every strategy has its own queue. Each row is read from its queue on-chain, so a request made a moment ago is
        already here. Est. value is at today&apos;s share price. Settlement is pro-rata, so a request has no place in line: Share of epoch is its part of everything asked, and Payable now is what the free buffer would pay it if the epoch settled now, an estimate. To collect is what a settled epoch pays.
      </p>
    </section>
  );
}

/** The strategies' own exits from vaults: they wait in the same queues as investors. */
export function StrategyExitsPanel() {
  const { open, events, loading, unavailable } = useStrategyExits();
  const vaults = [...new Set([...open.map((o) => o.vault.toLowerCase()), ...events.map((e) => e.vault.toLowerCase())])] as Addr[];
  const names = useReadContracts({
    allowFailure: true,
    contracts: vaults.map((v) => ({ address: v, abi: INSURANCE_VAULT_ABI, functionName: 'name' as const })),
    query: { enabled: vaults.length > 0 },
  });
  const nameOf = (v: string) => {
    const i = vaults.indexOf(v.toLowerCase() as Addr);
    const r = names.data?.[i];
    return r?.status === 'success' ? String(r.result) : shortenAddress(v);
  };

  const openCols: Column<StrategyExitRow>[] = [
    {
      key: 's',
      header: 'Strategy',
      render: (r) => (
        <Link href={`/app/strategy/${r.strategy}`} className="text-gray-900 underline-offset-2 hover:underline">
          {r.strategyName || shortenAddress(r.strategy)}
        </Link>
      ),
    },
    { key: 'v', header: 'Leaving vault', render: (r) => nameOf(r.vault) },
    { key: 'e', header: 'Epoch', render: (r) => <span className="font-mono">#{r.epochId.toString()}</span> },
    {
      key: 'sh',
      header: 'Shares asked (nbRV)',
      align: 'right',
      render: (r) => <span className="font-mono">{(Number(r.shares) / 1e18).toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>,
    },
  ];
  const eventCols: Column<StrategyExitEvent>[] = [
    { key: 'd', header: 'Date', render: (e) => <span className="whitespace-nowrap text-[13px]">{new Date(e.timestamp * 1000).toLocaleDateString()}</span> },
    { key: 's', header: 'Strategy', render: (e) => e.strategyName || shortenAddress(e.strategy) },
    { key: 'v', header: 'Vault', render: (e) => nameOf(e.vault) },
    { key: 'k', header: 'Order', render: (e) => (e.kind === 'REDUCE_REQUEST' ? 'Reduce asked' : 'Reduce collected') },
    { key: 'a', header: 'USDC received', align: 'right', render: (e) => <span className="font-mono">{e.assets === null ? '—' : formatUSDC(e.assets)}</span> },
    {
      key: 't',
      header: 'Transaction',
      align: 'right',
      render: (e) => (
        <a href={`https://sepolia.basescan.org/tx/${e.txHash}`} target="_blank" rel="noreferrer" className="text-xs underline" style={{ color: '#1B3A6B' }}>
          {shortenAddress(e.txHash)}
        </a>
      ),
    },
  ];

  return (
    <section className="glass">
      <header className="flex items-start justify-between gap-3 px-5 pt-5">
        <div>
          <p className="section-label">Strategies&apos; exits</p>
          <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
            {open.length === 1 ? '1 strategy is leaving a vault' : `${open.length} strategy exits open`}
          </h2>
        </div>
        <OriginChip origin="INDEXED" />
      </header>
      {unavailable ? (
        <p className="p-6 text-sm text-amber-700">The protocol index cannot be read now, so the strategies&apos; exits are not shown.</p>
      ) : (
        <>
          <DataTable columns={openCols} groups={[{ rows: open }]} rowKey={(r) => r.strategy + r.vault} loading={loading} empty="No strategy is leaving a vault now." />
          {events.length > 0 && (
            <div className="pt-2">
              <p className="section-label px-5">Latest Reduce orders</p>
              <DataTable columns={eventCols} groups={[{ rows: events.slice(0, 20) }]} rowKey={(e) => e.id} empty="" />
            </div>
          )}
        </>
      )}
      <p className="px-5 pb-5 pt-3 text-xs leading-relaxed text-gray-500">
        A strategy leaves a vault through that vault&apos;s queue, in the same epoch as investors and with the same pro-rata share of the
        free buffer. Its request is part of what the epoch settles, so it moves your estimated fill as any other request does.
      </p>
    </section>
  );
}

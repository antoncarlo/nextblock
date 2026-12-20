'use client';

import Link from 'next/link';
import { useState } from 'react';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { Donut } from '@/components/ui/Donut';
import { LineChart } from '@/components/ui/LineChart';
import { OriginChip } from '@/components/ui/OriginChip';
import { PastPremiumPanel } from '@/components/portfolio/PastPremiumPanel';
import { useHoldings, type HeldVault } from '@/hooks/useHoldings';
import { usePortfolioSeries } from '@/hooks/usePortfolioSeries';
import { useBorrowCapacity } from '@/hooks/useBorrowCapacity';
import { usePortfolioSummary } from '@/hooks/usePortfolioSummary';
import { useRedemptionQueue } from '@/hooks/useRedemptionQueue';
import { getRedemptionQueueAddress } from '@/config/redemption';
import { booksShare, lookThrough, type LookThroughDimension, type VaultBooks } from '@/lib/portfolio/figures';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { formatUSDC, formatUSDCCompact } from '@/lib/formatting';
import { SHARE_SYMBOL } from '@/lib/disclosure';
import { useAccount, useReadContracts } from 'wagmi';
import { useStrategyHoldings, type StrategyHolding } from '@/hooks/useStrategies';
import { useStrategyLookThrough } from '@/hooks/useStrategyLookThrough';

const DIMENSIONS: { id: LookThroughDimension; label: string }[] = [
  { id: 'lineOfBusiness', label: 'Lines of business' },
  { id: 'jurisdiction', label: 'Jurisdictions' },
  { id: 'cedant', label: 'Cedants' },
  { id: 'vault', label: 'Vaults' },
];

function shares(v: bigint, decimals: number): string {
  if (decimals === 0) return '—';
  return (Number(v) / 10 ** decimals).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** I-6: what the Institutional LP holds, what it is worth, and what it can do next. */
export function PositionsTab() {
  const { loading, vaults, holdings } = useHoldings();
  const [dim, setDim] = useState<LookThroughDimension>('lineOfBusiness');
  const { address: wallet } = useAccount();
  const viaStrategies = useStrategyLookThrough(wallet);
  const exposure = [...holdings, ...viaStrategies.holdings];

  const columns: Column<HeldVault>[] = [
    {
      key: 'vault',
      header: 'Vault',
      render: (v) => (
        <div>
          <p className="text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 16 }}>
            {v.position.name}
          </p>
          <p className="text-xs text-gray-500">Held directly · {SHARE_SYMBOL}</p>
        </div>
      ),
    },
    { key: 'shares', header: 'Shares', align: 'right', render: (v) => <span className="font-mono">{shares(v.position.shares, v.decimals)}</span> },
    {
      key: 'price',
      header: 'Value / share',
      align: 'right',
      render: (v) => <span className="font-mono">{v.price > 0n ? `$${(Number(v.price) / 1e6).toFixed(4)}` : '—'}</span>,
    },
    { key: 'value', header: 'Value', align: 'right', render: (v) => <span className="font-mono font-semibold">{formatUSDC(v.position.valueUsdc)}</span> },
    {
      key: 'manage',
      header: '',
      align: 'right',
      render: (v) => (
        <Link href={`/app/vault/${v.position.address}`} className="text-sm font-semibold" style={{ color: '#1B3A6B' }}>
          Manage
        </Link>
      ),
    },
  ];

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="min-w-0 space-y-6 lg:col-span-2">
        <StrategyPositions />
        <section className="glass">
          <header className="flex items-start justify-between gap-3 px-5 pt-5">
            <div>
              <p className="section-label">Open positions</p>
              <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
                {vaults.length === 1 ? '1 vault' : `${vaults.length} vaults`}
              </h2>
            </div>
            <OriginChip origin="ON-CHAIN" />
          </header>
          <DataTable
            columns={columns}
            groups={[{ title: `Vaults held directly — ${SHARE_SYMBOL} shares`, rows: vaults }]}
            rowKey={(v) => v.position.address}
            loading={loading}
            empty={
              <span>
                You do not hold vault shares yet.{' '}
                <Link href="/app" className="font-semibold" style={{ color: '#1B3A6B' }}>
                  Browse the market
                </Link>
              </span>
            }
          />
          <p className="px-5 pb-5 pt-3 text-xs leading-relaxed text-gray-500">
            Shares, value per share and value are read from the vault contracts on Base Sepolia. The value of a share moves with
            the vault&apos;s net assets: premiums earned raise it, claims paid lower it. Capital is at risk.
          </p>
        </section>

        <PortfolioValueHistory />

        <section className="glass p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="section-label">Exposure breakdown</p>
              <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
                Look-through by {DIMENSIONS.find((d) => d.id === dim)?.label.toLowerCase()}
              </h2>
            </div>
            <OriginChip origin="COMPUTED" title="Each vault line times your share of that vault's supply, directly and through the strategies you hold" />
          </div>
          <div className="my-4 flex flex-wrap gap-2">
            {DIMENSIONS.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setDim(d.id)}
                className={`glass-btn glass-btn-sm ${d.id === dim ? 'glass-btn-primary' : 'glass-btn-secondary'}`}
              >
                {d.label}
              </button>
            ))}
          </div>
          <Donut
            slices={lookThrough(exposure, dim)}
            format={formatUSDCCompact}
            empty="The vaults you hold, directly or through strategies, have no portfolio lines yet: your capital sits in their liquidity buffer."
          />
          <p className="mt-3 text-xs leading-relaxed text-gray-500">
            {viaStrategies.strategies > 0
              ? `Includes what you hold through ${viaStrategies.strategies === 1 ? '1 strategy' : `${viaStrategies.strategies} strategies`}: your share of each strategy times the vault shares it holds, those waiting in a vault's queue included. A vault held both ways counts once, as one exposure.`
              : 'Vaults held directly. Strategies you subscribe to are added here through the vaults they hold.'}
          </p>
        </section>
      </div>

      <aside className="min-w-0 space-y-6 lg:sticky lg:top-24 lg:self-start">
        <YieldAccrualCard vaults={vaults} />
        <PastPremiumPanel />
        <QueueCard />
        <BorrowCard />
      </aside>
    </div>
  );
}

/** I-6: one line for the whole portfolio, vaults and strategies together. */
function PortfolioValueHistory() {
  const series = usePortfolioSeries();
  if (series.state === 'empty') return null;
  return (
    <section className="glass p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="section-label">Portfolio value · {series.products === 1 ? '1 product' : `${series.products} products`}</p>
          <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
            Today&apos;s holdings over time
          </h2>
        </div>
        <OriginChip origin="COMPUTED" title="The shares you hold today, each at the price its vault or strategy had at that moment" />
      </div>
      <div className="mt-4">
        {series.state === 'unavailable' ? (
          <p className="py-8 text-center text-sm text-gray-400">The indexer is not answering: no history is drawn.</p>
        ) : series.state === 'loading' ? (
          <div className="h-40 animate-pulse rounded-lg bg-gray-100" />
        ) : series.points.length < 2 ? (
          <p className="py-8 text-center text-sm text-gray-400">Not enough price history yet to draw a line.</p>
        ) : (
          <LineChart series={[{ label: 'Value of today\'s holdings (USDC)', points: series.points }]} ranges={['1M', '6M', '1Y', 'Max']} />
        )}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-gray-500">
        The shares you hold today, valued at the price each vault or strategy had over time: it shows how the value of what you
        hold has moved, not your past balance, since deposits and withdrawals made along the way are not replayed. A vault&apos;s
        price is observed when its shares move, a strategy&apos;s every hour. A benchmark line (ILS index) is added once the data
        licence is in place.
      </p>
    </section>
  );
}

/**
 * I-6 "Yield accrual": the holder's share today of the books of the vaults held directly.
 */
function YieldAccrualCard({ vaults }: { vaults: HeldVault[] }) {
  const reads = useReadContracts({
    allowFailure: true,
    contracts: vaults.flatMap((v) => [
      { address: v.position.address, abi: INSURANCE_VAULT_ABI, functionName: 'totalPremiumReceived' as const },
      { address: v.position.address, abi: INSURANCE_VAULT_ABI, functionName: 'getVaultAccounting' as const },
      { address: v.position.address, abi: INSURANCE_VAULT_ABI, functionName: 'accumulatedFees' as const },
    ]),
    query: { enabled: vaults.length > 0, refetchInterval: 60_000 },
  });
  if (vaults.length === 0) return null;
  const books: VaultBooks[] = [];
  let unread = 0;
  vaults.forEach((v, i) => {
    const premium = reads.data?.[i * 3];
    const accounting = reads.data?.[i * 3 + 1];
    const fees = reads.data?.[i * 3 + 2];
    if (premium?.status !== 'success' || accounting?.status !== 'success' || fees?.status !== 'success' || v.totalSupply === 0n) {
      unread += 1;
      return;
    }
    const a = accounting.result as readonly bigint[];
    books.push({
      shares: v.position.shares,
      totalSupply: v.totalSupply,
      premiumReceived: premium.result as bigint,
      unearned: a[1]!,
      pendingClaims: a[2]!,
      feesOwed: fees.result as bigint,
    });
  });
  const s = booksShare(books);
  const row = (label: string, value: string) => (
    <div className="flex justify-between gap-3">
      <dt className="text-gray-500">{label}</dt>
      <dd className="font-mono">{value}</dd>
    </div>
  );
  return (
    <section className="glass p-5">
      <div className="flex items-start justify-between gap-2">
        <p className="section-label">Yield accrual</p>
        <OriginChip origin="COMPUTED" title="Each vault's books times your shares over the shares in issue" />
      </div>
      {reads.isLoading ? (
        <div className="mt-3 h-24 animate-pulse rounded-lg bg-gray-100" />
      ) : books.length === 0 ? (
        <p className="mt-2 text-sm text-gray-500">The vaults&apos; books could not be read.</p>
      ) : (
        <>
          <p className="mt-2 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 24 }}>
            {formatUSDC(s.premiumEarned)}
          </p>
          <p className="text-xs text-gray-500">Premium earned, your share</p>
          <dl className="mt-3 space-y-2 text-sm">
            {row('Premium still to earn (UPR)', formatUSDC(s.premiumToEarn))}
            {row('Reserved for open claims', formatUSDC(s.reservedForClaims))}
            {row('Management fees owed', formatUSDC(s.feesOwed))}
          </dl>
        </>
      )}
      <p className="mt-3 text-xs leading-relaxed text-gray-500">
        Your share today of the books of the vaults you hold directly, since each vault started: it is not your own profit,
        which is the gain at the top of this page. Strategies are not included here: their fees and results are in each
        strategy&apos;s price.{unread > 0 ? ` ${unread === 1 ? '1 vault was' : `${unread} vaults were`} not read and left out.` : ''}
      </p>
    </section>
  );
}

function QueueCard() {
  const queue = useRedemptionQueue(getRedemptionQueueAddress());
  const summary = usePortfolioSummary();
  if (!queue.available) return null;
  const claimable = queue.claimable && queue.claimable.settled && queue.claimable.hasRequest && !queue.claimable.alreadyClaimed;
  return (
    <section className="glass p-5">
      <div className="flex items-start justify-between gap-2">
        <p className="section-label">Redemption queue</p>
        <OriginChip origin="ON-CHAIN" />
      </div>
      <p className="mt-2 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 24 }}>
        {formatUSDC(summary.inQueueValue)}
      </p>
      <p className="mt-1 text-xs text-gray-500">
        {queue.openEpochRequested > 0n
          ? `Requested in the current epoch, which matures ${new Date(queue.currentEpochMaturesAt * 1000).toLocaleString()}.`
          : claimable
            ? 'A settled request is ready to collect.'
            : 'No open request.'}
      </p>
      <Link href="/app/portfolio?tab=redemptions" className="glass-btn glass-btn-secondary mt-4 w-full justify-center">
        View requests
      </Link>
    </section>
  );
}

function BorrowCard() {
  const b = useBorrowCapacity();
  if (!b.available) return null;
  const pct = (bps: bigint) => `${(Number(bps) / 100).toFixed(0)}%`;
  return (
    <section className="glass p-5">
      <div className="flex items-start justify-between gap-2">
        <p className="section-label">Borrow against {SHARE_SYMBOL}</p>
        <OriginChip origin={b.hf.kind === 'value' ? 'COMPUTED' : 'ON-CHAIN'} />
      </div>
      {b.hf.kind === 'unknown' && b.collateralShares > 0n ? (
        <div className="mt-3 h-16 animate-pulse rounded-lg bg-gray-100" />
      ) : b.hf.kind === 'noPrice' && b.collateralShares > 0n ? (
        <p className="mt-2 text-sm text-gray-600">Borrowing opens once the price is published.</p>
      ) : (
        <dl className="mt-3 space-y-2 text-sm">
          <div className="flex justify-between"><dt className="text-gray-500">Borrowed</dt><dd className="font-mono">{formatUSDC(b.borrowed)}</dd></div>
          <div className="flex justify-between"><dt className="text-gray-500">Max LTV / liquidation</dt><dd className="font-mono">{pct(b.lltvBps)} / {pct(b.liqLtvBps)}</dd></div>
          <div className="flex justify-between">
            <dt className="text-gray-500">Health factor</dt>
            <dd className="font-mono">{b.hf.kind === 'value' ? b.hf.hf.toFixed(2) : b.hf.kind === 'noDebt' ? 'No debt' : '—'}</dd>
          </div>
        </dl>
      )}
      <Link href="/app/borrow" className="glass-btn glass-btn-secondary mt-4 w-full justify-center">
        Open Borrow
      </Link>
    </section>
  );
}

/**
 * Strategies subscribed (nbST). Each is valued at its own price, which already contains the
 * vaults it holds: they are not added to the vault positions below, which are the vaults
 * held directly.
 */
function StrategyPositions() {
  const { address } = useAccount();
  const { holdings, total, loading } = useStrategyHoldings(address);
  if (!address || (!loading && holdings.length === 0)) return null;
  const columns: Column<StrategyHolding>[] = [
    {
      key: 'strategy',
      header: 'Strategy',
      render: (h) => (
        <div>
          <p className="text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 16 }}>
            {h.row.name ?? h.row.address}
          </p>
          <p className="text-xs text-gray-500">Strategy · {h.row.symbol ?? 'nbST'} · {h.row.heldVaults?.length ?? 0} vaults held</p>
        </div>
      ),
    },
    { key: 'shares', header: 'Shares', align: 'right', render: (h) => <span className="font-mono">{shares(h.shares, h.decimals)}</span> },
    { key: 'value', header: 'Value', align: 'right', render: (h) => <span className="font-mono font-semibold">{h.value === null ? '—' : formatUSDC(h.value)}</span> },
    {
      key: 'manage',
      header: '',
      align: 'right',
      render: (h) => (
        <Link href={`/app/strategy/${h.row.address}`} className="text-sm font-semibold" style={{ color: '#1B3A6B' }}>
          Manage
        </Link>
      ),
    },
  ];
  return (
    <section className="glass">
      <header className="flex items-start justify-between gap-3 px-5 pt-5">
        <div>
          <p className="section-label">Strategies subscribed · nbST</p>
          <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
            {holdings.length === 1 ? '1 strategy' : `${holdings.length} strategies`} · {formatUSDC(total)}
          </h2>
        </div>
        <OriginChip origin="ON-CHAIN" />
      </header>
      <div className="mt-4">
        <DataTable columns={columns} groups={[{ title: '', rows: holdings }]} rowKey={(h) => h.row.address} loading={loading} empty="No strategy held." />
      </div>
      <p className="px-5 pb-5 pt-3 text-xs text-gray-500">
        A strategy share is valued at the strategy&apos;s NAV: its cash plus the vaults it holds, each at its own price. Exits
        go through the strategy&apos;s buffer, then its exit queue.
      </p>
    </section>
  );
}

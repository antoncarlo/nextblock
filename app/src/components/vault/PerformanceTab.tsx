'use client';

import { LineChart } from '@/components/ui/LineChart';
import { OriginChip, type Origin } from '@/components/ui/OriginChip';
import { ReturnBreakdown } from '@/components/ui/ReturnBreakdown';
import { ModelPending } from '@/components/ui/ModelPending';
import { useVaultFigures } from '@/hooks/useVaultFigures';
import { useVaultPriceSeries } from '@/hooks/useVaultPriceSeries';
import { useVaultLines } from '@/hooks/useVaultLines';
import {
  lossRatio,
  maxDrawdown,
  navVolatility,
  returnSince,
  returnsByQuarter,
  underwritingRatios,
  VOL_MIN_DAYS,
  VOL_MIN_RETURNS,
  weightedExpectedLossBps,
} from '@/lib/vault/metrics';
import { useVaultPremiumAccounting } from '@/hooks/useVaultPremiumAccounting';
import { openingValue, vaultReturn } from '@/lib/returns';
import { formatUSDC } from '@/lib/formatting';
import { realizedReturn, sharePriceText } from '@/lib/vault/yield';
import { VaultYieldPanel } from '@/components/vault/VaultYieldPanel';

const pct = (v: number | null, digits = 2) => (v === null ? '—' : `${(v * 100).toFixed(digits)}%`);

/** I-4: how the vault has performed, from its share price, its books and the chain. */
export function PerformanceTab({ vault }: { vault: `0x${string}` }) {
  const f = useVaultFigures(vault);
  const unit = f.decimals > 0 ? 10n ** BigInt(f.decimals) : 0n;
  const series = useVaultPriceSeries(vault, f.price ?? 0n, unit);
  const book = useVaultLines(vault, { proposals: false });

  const points = series.points;
  const quarters = returnsByQuarter(points);
  const since = returnSince(points);
  const realized =
    series.state === 'ready' && points.length >= 2
      ? realizedReturn({ startPrice: points[0].v, startTime: points[0].t, priceNow: points[points.length - 1].v, now: points[points.length - 1].t })
      : null;
  const a = f.accounting;
  const lr = f.indexed ? lossRatio(f.indexed.claimsPaid, f.indexed.premiumsRecorded) : null;
  const used = a ? a.portfolioAllocated : null;
  const capacityUsed = a && a.portfolioAllocated + a.capacity > 0n ? Number((a.portfolioAllocated * 10_000n) / (a.portfolioAllocated + a.capacity)) / 10_000 : null;
  const premium = useVaultPremiumAccounting(book.isUnavailable ? [] : book.held.map((l) => l.portfolio.portfolioId));
  const ratios =
    premium && f.indexed
      ? underwritingRatios({
          gross: premium.gross,
          protocolFees: premium.protocolFees,
          underwritingFees: premium.underwritingFees,
          vaultFees: f.indexed.feesCollected,
          claimsPaid: f.indexed.claimsPaid,
        })
      : null;
  const vol = series.state === 'ready' ? navVolatility(points) : null;
  const dd = series.state === 'ready' ? maxDrawdown(points) : null;
  const el = weightedExpectedLossBps(book.held.map((l) => ({ line: l.line, expectedLossBps: l.portfolio.expectedLossBps })));

  const parts =
    a && f.indexed && f.totalAssets !== null && f.totalSupply !== null && f.decimals > 0
      ? vaultReturn(
          {
            totalAssets: f.totalAssets,
            premiumsRecorded: f.indexed.premiumsRecorded,
            unearnedPremiums: a.unearnedPremiums,
            claimsPaid: f.indexed.claimsPaid,
            pendingClaims: a.pendingClaims,
          },
          openingValue(f.totalSupply, f.decimals),
        )
      : null;

  const groups: { title: string; rows: { label: string; value: string; origin: Origin; note?: string }[] }[] = [
    {
      title: 'Performance',
      rows: [
        { label: 'Total value locked', value: f.totalAssets === null ? '—' : formatUSDC(f.totalAssets), origin: 'ON-CHAIN' },
        { label: 'Value per share', value: f.price === null ? '—' : sharePriceText(f.price), origin: 'ON-CHAIN' },
        { label: 'Return since first deposit', value: pct(since, 4), origin: 'COMPUTED', note: 'From the share-price series, net of fees' },
        {
          label: 'Return since first deposit, annualized',
          value: pct(realized?.annualized ?? null),
          origin: 'COMPUTED',
          note: 'The return since the first deposit, compounded to a year over the days it was measured on',
        },
        { label: 'Liquidity buffer target', value: f.bufferRatioBps === null ? '—' : `${(Number(f.bufferRatioBps) / 100).toFixed(2)}%`, origin: 'ON-CHAIN' },
      ],
    },
    {
      title: 'Underwriting',
      rows: [
        { label: 'Premiums recorded', value: f.indexed ? formatUSDC(f.indexed.premiumsRecorded) : '—', origin: 'INDEXED' },
        { label: 'Claims paid', value: f.indexed ? formatUSDC(f.indexed.claimsPaid) : '—', origin: 'INDEXED' },
        { label: 'Realised loss ratio', value: pct(lr, 1), origin: 'COMPUTED', note: 'Claims paid over the LP quota of premiums recorded' },
        { label: 'Gross premium received', value: premium ? formatUSDC(premium.gross) : '—', origin: 'ON-CHAIN', note: 'PremiumDistributor accounting of the portfolios this vault underwrites' },
        { label: 'Loss ratio, on gross premium', value: pct(ratios?.loss ?? null, 1), origin: 'COMPUTED', note: 'Claims paid over gross premium' },
        {
          label: 'Expense ratio',
          value: pct(ratios?.expense ?? null, 1),
          origin: 'COMPUTED',
          note: 'Protocol fee and syndicate fee taken from premium, plus the fees the vault collected, over gross premium',
        },
        { label: 'Combined ratio', value: pct(ratios?.combined ?? null, 1), origin: 'COMPUTED', note: 'Loss ratio plus expense ratio; under 100% the book made money' },
        { label: 'Unearned premium (UPR)', value: a ? formatUSDC(a.unearnedPremiums) : '—', origin: 'ON-CHAIN' },
        { label: 'Claim reserves', value: a ? formatUSDC(a.pendingClaims) : '—', origin: 'ON-CHAIN' },
        { label: 'Capital committed to lines', value: used === null ? '—' : formatUSDC(used), origin: 'ON-CHAIN' },
        { label: 'Capacity used', value: pct(capacityUsed, 1), origin: 'COMPUTED', note: 'Lines over lines plus remaining capacity' },
      ],
    },
    {
      title: 'Risk',
      rows: [
        {
          label: 'NAV volatility, annualized',
          value: vol === null ? (series.state === 'ready' ? `From ${VOL_MIN_RETURNS} moves over ${VOL_MIN_DAYS} days` : '—') : pct(vol),
          origin: 'COMPUTED',
          note: 'Standard deviation of the value-per-share moves actually observed, each weighed by its interval, scaled to a year',
        },
        { label: 'Largest fall from a peak', value: pct(dd), origin: 'COMPUTED', note: 'Of the value per share, over the observed series' },
        {
          label: 'Expected loss, set at approval',
          value: el === null ? '—' : `${(el / 100).toFixed(2)}% of lines`,
          origin: 'ON-CHAIN',
          note: 'Set by the Underwriting Curator when each portfolio was approved, weighted by line',
        },
      ],
    },
  ];

  return (
    <div className="space-y-6">
      <VaultYieldPanel vault={vault} withLines />

      <section className="glass p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="section-label">Value per share</p>
            <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
              {f.price === null ? '—' : sharePriceText(f.price)}
              {since !== null && <span className="ml-3 text-base text-gray-500">{since >= 0 ? '+' : ''}{pct(since, 4)} since first deposit</span>}
            </h2>
          </div>
          <OriginChip origin="COMPUTED" title="Assets over shares at each deposit and withdrawal, then today's price" />
        </div>
        <div className="mt-4">
          {series.state === 'unavailable' ? (
            <p className="py-8 text-center text-sm text-gray-400">The indexer is not answering: no history is drawn.</p>
          ) : series.state === 'loading' ? (
            <div className="h-40 animate-pulse rounded-lg bg-gray-100" />
          ) : (
            <LineChart series={[{ label: 'Value per share', points }]} ranges={['1M', '6M', '1Y', 'Max']} />
          )}
        </div>
        <p className="mt-3 text-xs text-gray-500">
          {f.attestations.length === 0
            ? 'No NAV attestation has been published for this vault yet.'
            : `${f.attestations.length} NAV attestation${f.attestations.length === 1 ? '' : 's'} published on-chain, the last on ${new Date(Math.max(...f.attestations) * 1000).toLocaleDateString()}.`}{' '}
          A benchmark (ILS index) is added once the data licence is in place.
        </p>
      </section>

      {parts && (
        <section className="glass p-5">
          <ReturnBreakdown parts={parts} />
        </section>
      )}

      <section className="glass p-5">
        <div className="flex items-start justify-between gap-2">
          <p className="section-label">Returns by quarter</p>
          <OriginChip origin="COMPUTED" title="From the share-price series, quarter end over the previous quarter end" />
        </div>
        <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
          Net of fees, after claims
        </h2>
        {quarters.length === 0 ? (
          <p className="py-6 text-sm text-gray-400">Not enough history yet: a quarter needs two price observations.</p>
        ) : (
          <ul className="mt-4 flex flex-wrap gap-3">
            {quarters.map((q) => (
              <li key={q.label} className="glass-tile min-w-[90px] p-3 text-center">
                <p className="text-xs text-gray-500">{q.label}</p>
                <p className="mt-1 font-mono text-sm" style={{ color: q.r >= 0 ? '#1B3A6B' : '#B91C1C' }}>
                  {q.r >= 0 ? '+' : ''}
                  {(q.r * 100).toFixed(2)}%
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="glass">
        <header className="flex items-start justify-between gap-3 px-5 pt-5">
          <div>
            <p className="section-label">Metrics</p>
            <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
              Performance, underwriting and risk
            </h2>
          </div>
        </header>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <tbody>
              {groups.map((g) => (
                <GroupRows key={g.title} title={g.title} rows={g.rows} />
              ))}
            </tbody>
          </table>
        </div>
        <div className="p-5">
          <ModelPending what="PML 1/100 and 1/250 · VaR and TVaR 99% · ratings 1–5" />
        </div>
      </section>
    </div>
  );
}

function GroupRows({ title, rows }: { title: string; rows: { label: string; value: string; origin: Origin; note?: string }[] }) {
  return (
    <>
      <tr>
        <td colSpan={3} className="px-5 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
          {title}
        </td>
      </tr>
      {rows.map((r) => (
        <tr key={r.label} style={{ borderTop: '1px solid rgba(15,18,24,0.06)' }}>
          <td className="px-5 py-3 text-gray-800" title={r.note}>
            {r.label}
          </td>
          <td className="px-5 py-3 text-right font-mono">{r.value}</td>
          <td className="px-5 py-3 text-right">
            <OriginChip origin={r.origin} title={r.note} />
          </td>
        </tr>
      ))}
    </>
  );
}

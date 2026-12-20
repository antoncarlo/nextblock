'use client';

import { OriginChip, type Origin } from '@/components/ui/OriginChip';
import { useVaultYield } from '@/hooks/useVaultYield';
import { formatUSDC } from '@/lib/formatting';
import { sharePriceText } from '@/lib/vault/yield';

const pct = (v: number | null | undefined, digits = 2) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(digits)}%`);
const signedPct = (v: number | null | undefined, digits = 2) =>
  v === null || v === undefined ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(digits)}%`;
const days = (d: number) => (d >= 1 ? `${Math.ceil(d)} day${Math.ceil(d) === 1 ? '' : 's'}` : 'less than a day');
const date = (t: number) => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

interface Figure {
  label: string;
  value: string;
  origin: Origin;
  /** one line: how the figure is computed */
  how: string;
}

/**
 * What the vault earns: the yield of the premium already received, the premium earned and still
 * to earn, the return the share price has shown and the share of the capital at work. Shown at
 * the top of the Overview and of the Performance tab.
 */
export function VaultYieldPanel({ vault, withLines = false }: { vault: `0x${string}`; withLines?: boolean }) {
  const v = useVaultYield(vault);
  const y = v.yield;
  const fee = v.managementFeeBps === null ? null : Number(v.managementFeeBps) / 10_000;
  const live = y ? y.lines.filter((l) => l.toEarn > 0n).sort((a, b) => b.annualizedContribution - a.annualizedContribution) : [];

  const headline: Figure[] = [
    {
      label: 'Expected yield, annualized',
      value: y ? pct(y.expectedAnnualized) : '—',
      origin: 'ESTIMATE',
      how:
        'Premium still to earn on each live line, over net assets, annualized over its own days of cover left and summed. ' +
        `Before the management fee${fee === null ? '' : ` of ${pct(fee)} a year`}, before the performance fee where the vault has one, and before any claim.`,
    },
    {
      label: y && y.horizonDays > 0 ? `Premium to earn in the next ${days(y.horizonDays)}` : 'Premium still to earn',
      value: y ? formatUSDC(y.premiumToEarn) : '—',
      origin: 'ON-CHAIN',
      how: 'Premium already paid into the vault and booked as unearned. It enters the share price day by day until the last cover ends.',
    },
    {
      label: 'Realized return, annualized',
      value: v.realized ? pct(v.realized.annualized) : '—',
      origin: 'COMPUTED',
      how: v.realized
        ? `Share price ${signedPct(v.realized.total, 4)} since the first deposit on ${date(v.realized.since)} (${days(v.realized.days)}), compounded to a year.` +
          (v.realized.days < 30 ? ' Over so short a period the annual figure moves widely.' : '')
        : v.indexerMissing
          ? 'Needs the date of the first deposit, from the protocol indexer, which is not answering.'
          : 'Measured once the vault has a first deposit and a day of history.',
    },
    {
      label: 'Capital at work',
      value: v.capitalAtWork ? pct(v.capitalAtWork.share, 1) : '—',
      origin: 'COMPUTED',
      how: v.capitalAtWork
        ? `${formatUSDC(v.capitalAtWork.committed)} committed to lines, ${formatUSDC(v.capitalAtWork.free)} free. Only capital on a line earns premium.`
        : 'Capital committed to lines over net assets.',
    },
  ];

  const detail: Figure[] = [
    {
      label: 'Premium received, LP quota',
      value: y ? formatUSDC(y.premiumReceived) : '—',
      origin: 'ON-CHAIN',
      how: 'Premium paid into the vault for its lines, after the protocol and underwriting fees: portfolioPremium, summed over portfolios.',
    },
    {
      label: 'Premium earned so far',
      value: y ? formatUSDC(y.premiumEarned) : '—',
      origin: 'COMPUTED',
      how: 'Premium received less premium still to earn. It is already in the share price.',
    },
    {
      label: 'Premium still to earn',
      value: y ? formatUSDC(y.premiumToEarn) : '—',
      origin: 'ON-CHAIN',
      how: 'Unearned premium reserve (UPR) of the vault, read from getVaultAccounting. Not in the share price yet.',
    },
    {
      label: 'Share price',
      value: v.price === null ? '—' : sharePriceText(v.price),
      origin: 'ON-CHAIN',
      how: 'Value of one share in USDC: convertToAssets of one share.',
    },
    {
      label: 'NAV per share',
      value: v.navPerShare === null ? '—' : sharePriceText(v.navPerShare),
      origin: 'COMPUTED',
      how: 'Net assets (totalAssets, after unearned premium, claim reserves and fees) over shares in issue.',
    },
  ];

  return (
    <section className="glass p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="section-label">Yield</p>
          <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
            What this vault earns
          </h2>
        </div>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {headline.map((h) => (
          <div key={h.label} className="glass-tile p-4">
            <div className="flex items-start justify-between gap-2">
              <p className="text-xs font-medium uppercase tracking-wider text-gray-500">{h.label}</p>
              <OriginChip origin={h.origin} />
            </div>
            <p className="font-mono-num mt-1 text-2xl font-semibold text-gray-900">{h.value}</p>
            <p className="mt-1 text-xs leading-relaxed text-gray-500">{h.how}</p>
          </div>
        ))}
      </div>

      <table className="mt-5 w-full text-sm">
        <tbody>
          {detail.map((d) => (
            <tr key={d.label} style={{ borderTop: '1px solid rgba(15,18,24,0.06)' }}>
              <td className="py-3 pr-3 align-top">
                <p className="text-gray-800">{d.label}</p>
                <p className="mt-0.5 text-xs text-gray-500">{d.how}</p>
              </td>
              <td className="py-3 pr-3 text-right align-top font-mono">{d.value}</td>
              <td className="py-3 text-right align-top">
                <OriginChip origin={d.origin} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {withLines && live.length > 0 && (
        <div className="mt-5 overflow-x-auto">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Premium still to earn, by line</p>
            <OriginChip
              origin="COMPUTED"
              title={
                y?.timingFromPayments
                  ? 'Split of the vault UPR by line, from the dates of each premium payment and the cover dates'
                  : 'Split of the vault UPR by line, from the cover dates; payment dates were not available from the indexer'
              }
            />
          </div>
          <table className="mt-2 w-full min-w-[520px] text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500">
                <th className="py-2 pr-3 font-medium">Portfolio</th>
                <th className="py-2 pr-3 text-right font-medium">Line</th>
                <th className="py-2 pr-3 text-right font-medium">To earn</th>
                <th className="py-2 pr-3 text-right font-medium">Cover left</th>
                <th className="py-2 text-right font-medium">Adds a year</th>
              </tr>
            </thead>
            <tbody>
              {live.map((l) => (
                <tr key={l.portfolioId.toString()} style={{ borderTop: '1px solid rgba(15,18,24,0.06)' }}>
                  <td className="py-2 pr-3 text-gray-800">{v.names.get(l.portfolioId) || `Portfolio #${l.portfolioId.toString()}`}</td>
                  <td className="py-2 pr-3 text-right font-mono">{formatUSDC(l.line)}</td>
                  <td className="py-2 pr-3 text-right font-mono">{formatUSDC(l.toEarn)}</td>
                  <td className="py-2 pr-3 text-right font-mono">{days(l.daysLeft)}</td>
                  <td className="py-2 text-right font-mono">{pct(l.annualizedContribution)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-4 text-xs leading-relaxed text-gray-500">
        Premium is booked as unearned when it is paid and enters the share price as it is earned, in a straight line to the end of
        each cover. A vault that has just been paid therefore shows a flat share price while it is earning. Expected yield assumes no
        claim: a claim paid on a line reduces the value of the shares.
        {y && !y.timingFromPayments && ' The split by line takes each premium as paid at the start of its cover, as the payment dates were not available.'}
      </p>
    </section>
  );
}

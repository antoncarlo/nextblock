'use client';

import { useMemo } from 'react';
import { LineChart } from '@/components/ui/LineChart';
import { OriginChip } from '@/components/ui/OriginChip';
import { ReturnBreakdown } from '@/components/ui/ReturnBreakdown';
import type { HeldPosition } from '@/hooks/useStrategies';
import { useStrategyHistory } from '@/hooks/useStrategyHistory';
import { useStrategyReturn } from '@/hooks/useStrategyReturn';
import { MIN_DAYS_FOR_APY, signedPct, trackRecord } from '@/lib/strategy/history';
import type { StrategyRow } from '@/lib/strategy/figures';
import { Facts, Panel } from './StrategyUi';

const day = (t: number) => new Date(t * 1000).toLocaleDateString();

/** What one nbST has been worth since the first subscription, and what follows from it. */
export function TrackRecordPanel({ row, positions }: { row: StrategyRow; positions: readonly HeldPosition[] }) {
  const rows = useMemo(() => [row], [row]);
  const { state, series } = useStrategyHistory(rows);
  const points = series.get(row.address.toLowerCase()) ?? [];
  const tr = trackRecord(points);
  const parts = useStrategyReturn(row, positions);
  return (
    <Panel
      label="Track record"
      title={tr ? `${signedPct(tr.sinceStart)} since ${day(tr.from)}` : 'Value of one share'}
      aside={<OriginChip origin="COMPUTED" title="Value of the strategy over the shares issued, read on chain every hour, then now" />}
    >
      {state === 'unavailable' ? (
        <p className="py-8 text-center text-sm text-gray-400">The record of readings is not answering, so no history is drawn.</p>
      ) : state === 'loading' ? (
        <div className="h-40 animate-pulse rounded-lg bg-gray-100" />
      ) : !tr ? (
        <p className="py-8 text-center text-sm text-gray-400">No history yet: it starts with the first subscription.</p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="min-w-0 lg:col-span-2">
            <LineChart series={[{ label: 'USDC per nbST', points }]} ranges={['1M', '6M', '1Y', 'Max']} format={(v) => `$${v.toFixed(4)}`} />
          </div>
          <Facts
            rows={[
              { label: 'Return since the start', value: signedPct(tr.sinceStart) },
              { label: 'Days of history', value: tr.days < 1 ? 'Less than one' : String(Math.floor(tr.days)) },
              { label: 'Realized APY', value: tr.apy === null ? `From day ${MIN_DAYS_FOR_APY}` : signedPct(tr.apy) },
              { label: 'Largest fall from a peak', value: signedPct(tr.maxDrawdown) },
            ]}
          />
        </div>
      )}
      {parts && (
        <div className="mt-6">
          <ReturnBreakdown parts={parts} />
        </div>
      )}
      <p className="mt-3 text-[13px] text-gray-500">
        Value of the strategy over the shares issued, after the claims its vaults have booked and the fees charged so far. A yearly rate is
        given only after {MIN_DAYS_FOR_APY} days: over fewer it would be an extrapolation. Past results say nothing certain about future ones.
      </p>
    </Panel>
  );
}

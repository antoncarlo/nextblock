import { OriginChip } from '@/components/ui/OriginChip';
import { ofBase, type ReturnParts } from '@/lib/returns';
import { signedPct } from '@/lib/strategy/history';
import { formatUSDC } from '@/lib/formatting';

const BLUE = '#1B3A6B';
const RED = '#B91C1C';

interface Step {
  label: string;
  note: string;
  amount: bigint;
  from: number;
  to: number;
  kind: 'part' | 'total' | 'ahead';
}

/** From premium and claims to the result of today, then to the end of the cover. */
export function ReturnBreakdown({ parts }: { parts: ReturnParts }) {
  const { base } = parts;
  const steps: Step[] = [];
  let at = 0;
  const part = (label: string, note: string, amount: bigint, kind: Step['kind'] = 'part') => {
    const to = at + ofBase(amount, base);
    steps.push({ label, note, amount, from: at, to, kind });
    at = to;
  };
  part('Premium earned', 'Earned day by day over the cover', parts.premiumEarned);
  part('Claims', 'Paid, or approved and reserved', -parts.claims);
  if (Math.abs(ofBase(parts.other, base)) >= 0.00005) part('Other', 'Payments that are not premium, less fees', parts.other);
  steps.push({ label: 'Return today', note: 'What one share has gained or lost', amount: parts.result, from: 0, to: ofBase(parts.result, base), kind: 'total' });
  at = ofBase(parts.result, base);
  part('Premium still to earn', 'Already collected, earned until the cover ends', parts.premiumToEarn, 'ahead');
  const end = parts.result + parts.premiumToEarn;

  const lo = Math.min(0, ...steps.flatMap((s) => [s.from, s.to]));
  const hi = Math.max(0, ...steps.flatMap((s) => [s.from, s.to]));
  const span = hi - lo || 1;
  const x = (v: number) => ((v - lo) / span) * 100;

  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <p className="section-label">What the return is made of</p>
        <OriginChip origin="COMPUTED" title="From the premium, the claims and the value recorded on-chain" />
      </div>
      <ul className="mt-3 space-y-3">
        {steps.map((s) => (
          <li key={s.label} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 text-sm sm:grid-cols-[210px_1fr_190px]">
            <span className={s.kind === 'total' ? 'font-semibold text-gray-900' : 'text-gray-800'}>
              {s.label}
              <span className="block text-xs font-normal text-gray-500">{s.note}</span>
            </span>
            <span className="relative order-last col-span-2 h-3 sm:order-none sm:col-span-1" aria-hidden="true">
              <span className="absolute inset-y-0 w-px" style={{ left: `${x(0)}%`, background: 'rgba(15,18,24,0.25)' }} />
              <span
                className="absolute inset-y-0 rounded-sm"
                style={{
                  left: `${x(Math.min(s.from, s.to))}%`,
                  width: `max(2px, ${(Math.abs(s.to - s.from) / span) * 100}%)`,
                  ...(s.kind === 'ahead'
                    ? { border: `1px dashed ${BLUE}` }
                    : { background: s.to < s.from ? RED : BLUE, opacity: s.kind === 'total' ? 1 : 0.6 }),
                }}
              />
            </span>
            <span className={`whitespace-nowrap text-right font-mono text-[13px] ${s.kind === 'total' ? 'font-semibold' : ''}`}>
              {signedPct(ofBase(s.amount, base))}
              <span className="block text-xs font-normal text-gray-500">{formatUSDC(s.amount < 0n ? -s.amount : s.amount)}</span>
            </span>
          </li>
        ))}
      </ul>
      {parts.premiumToEarn > 0n && (
        <p className="mt-4 text-sm text-gray-800">
          If no other claim is approved, the return when the cover ends would be <strong className="font-mono">{signedPct(ofBase(end, base))}</strong>, before
          fees. This is an estimate: a new claim lowers it, and whoever enters in the meantime shares the premium still to earn.
        </p>
      )}
    </div>
  );
}

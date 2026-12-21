'use client';

import { Check } from 'lucide-react';
import { deriveClaimTimeline, type ClaimLike } from '@/lib/claimsqueue';
import { formatDay } from '@/lib/nb/format';

/**
 * The steps of one claim, from what the chain says of it: a reached step is marked, the
 * others wait. Only the dates the chain keeps are shown.
 */
export function ClaimTimeline({ claim }: { claim: ClaimLike }) {
  const steps = deriveClaimTimeline(claim);
  return (
    <div className="nb-claim__part">
      <h4 className="nb-h4">Steps</h4>
      <ol className="nb-tx">
        {steps.map((s, i) => (
          <li key={s.key} data-state={s.reached ? 'done' : 'waiting'}>
            <span className="nb-tx__mark" aria-hidden="true">
              {s.reached ? <Check size={14} /> : i + 1}
            </span>
            <span className="nb-tx__text">
              <strong>{s.label}</strong>
              <span>{s.reached ? (s.timestamp && s.timestamp > 0n ? formatDay(s.timestamp) : 'Done') : 'Not yet'}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

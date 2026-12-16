import type { StrategyNews } from '@/hooks/useStrategyHistory';
import { NEW_DAYS, REPRICED_DAYS, signedPct } from '@/lib/strategy/history';

const STYLE = { fontSize: 10, fontWeight: 600, letterSpacing: '0.06em', padding: '2px 8px', borderRadius: 999, whiteSpace: 'nowrap' } as const;

/** NEW and RE-PRICED, from the indexed publication and the hourly reads. */
export function StrategyBadges({ news }: { news: StrategyNews | undefined }) {
  if (!news || (!news.isNew && !news.repriced)) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {news.isNew && (
        <span className="glass-pill" title={`Published less than ${NEW_DAYS} days ago`} style={{ ...STYLE, color: '#1B3A6B', background: 'rgba(255,255,255,0.85)' }}>
          NEW
        </span>
      )}
      {news.repriced && (
        <span
          className="glass-pill"
          title={`The value per nbST moved ${signedPct(news.repriced.change)} within an hour on ${new Date(news.repriced.t * 1000).toLocaleString()}. Shown for ${REPRICED_DAYS} days.`}
          style={{ ...STYLE, color: '#92400E', background: 'rgba(255,255,255,0.85)' }}
        >
          RE-PRICED {signedPct(news.repriced.change)}
        </span>
      )}
    </span>
  );
}

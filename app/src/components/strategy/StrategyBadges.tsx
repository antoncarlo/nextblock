import type { StrategyNews } from '@/hooks/useStrategyHistory';
import { NEW_DAYS, REPRICED_DAYS, signedPct } from '@/lib/strategy/history';

/** New and re-priced, from the publication date and the hourly readings. */
export function StrategyBadges({ news }: { news: StrategyNews | undefined }) {
  if (!news || (!news.isNew && !news.repriced)) return null;
  return (
    <span className="nb-badges">
      {news.isNew && (
        <span className="nb-source" title={`Published less than ${NEW_DAYS} days ago`}>
          New
        </span>
      )}
      {news.repriced && (
        <span
          className="nb-source"
          title={`The value of one share moved ${signedPct(news.repriced.change)} within an hour on ${new Date(news.repriced.t * 1000).toLocaleString('en-GB')}. Shown for ${REPRICED_DAYS} days.`}
        >
          Re-priced {signedPct(news.repriced.change)}
        </span>
      )}
    </span>
  );
}

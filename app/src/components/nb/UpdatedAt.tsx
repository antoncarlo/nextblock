'use client';

import { useNowSeconds } from '@/hooks/useNowSeconds';

/** "Updated 14:32", in the reader's own time; with the day when it is not today. */
export function UpdatedAt({ at }: { at: number }) {
  // Zero before the browser's clock is known: the server does not know the reader's time zone.
  const now = Number(useNowSeconds());
  if (now === 0) return <p className="nb-updated" />;
  const when = new Date(at * 1000);
  const time = when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const today = when.toDateString() === new Date(now * 1000).toDateString();
  return (
    <p className="nb-updated">
      Updated <time dateTime={when.toISOString()}>{today ? time : `${when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${time}`}</time>
    </p>
  );
}

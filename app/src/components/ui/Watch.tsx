'use client';

import { useWatchlist } from '@/hooks/useWatchlist';

function Star({ on, size }: { on: boolean; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={on ? '#b08838' : 'none'} stroke={on ? '#b08838' : 'currentColor'} strokeWidth="1.5" strokeLinejoin="round" aria-hidden>
      <path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z" />
    </svg>
  );
}

/** Star of one vault or strategy: pressed when it is on the watchlist. */
export function WatchButton({ address, name, size = 18, dark = false }: { address: string; name: string; size?: number; dark?: boolean }) {
  const { list, toggle } = useWatchlist();
  const on = list.includes(address.toLowerCase());
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`Watch ${name}`}
      title={on ? 'On your watchlist, kept in this browser' : 'Add to your watchlist, kept in this browser'}
      onClick={() => toggle(address)}
      className="inline-flex shrink-0 items-center justify-center rounded-full p-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1B3A6B]"
      style={{ color: dark ? 'rgba(255,255,255,0.7)' : '#6B7280', cursor: 'pointer' }}
    >
      <Star on={on} size={size} />
    </button>
  );
}

/** Shows only what is on the watchlist while pressed. */
export function WatchlistToggle({ count, on, onChange }: { count: number; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" className="nb-chip" aria-pressed={on} onClick={() => onChange(!on)}>
      <Star on={on} size={14} />
      Watchlist
      <span className="nb-chip__count">{count}</span>
    </button>
  );
}

export const WATCHLIST_EMPTY = 'Nothing here is on your watchlist. Press the star beside a name to add it: the list stays in this browser.';

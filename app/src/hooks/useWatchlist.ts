'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { WATCHLIST_KEY, parseWatchlist, toggleWatched } from '@/lib/watchlist';

const EMPTY: readonly string[] = [];
const listeners = new Set<() => void>();
let raw: string | null = null;
let list: readonly string[] = EMPTY;
/** Set once the browser refuses storage: the list then lasts as long as the page. */
let memoryOnly = false;

/** Same array while the stored text is the same, as useSyncExternalStore needs. */
function snapshot(): readonly string[] {
  if (memoryOnly) return list;
  let now: string | null;
  try {
    now = window.localStorage.getItem(WATCHLIST_KEY);
  } catch {
    memoryOnly = true;
    return list;
  }
  if (now !== raw) {
    raw = now;
    list = parseWatchlist(now);
  }
  return list;
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  // Fires for the other tabs of this browser.
  window.addEventListener('storage', onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** The starred vaults and strategies of this browser, the same in every component and tab. */
export function useWatchlist(): { list: readonly string[]; toggle: (address: string) => void } {
  const current = useSyncExternalStore(subscribe, snapshot, () => EMPTY);
  const toggle = useCallback((address: string) => {
    const next = toggleWatched(snapshot(), address);
    try {
      window.localStorage.setItem(WATCHLIST_KEY, JSON.stringify(next));
    } catch {
      memoryOnly = true;
      list = next;
    }
    listeners.forEach((l) => l());
  }, []);
  return { list: current, toggle };
}

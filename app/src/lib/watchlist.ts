/**
 * The watchlist: addresses of vaults and strategies a visitor starred. It is a preference of
 * this browser, kept here only: it is not sent anywhere and carries no protocol data. Pure;
 * run by app/scripts/watchlist-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */

export const WATCHLIST_KEY = 'nb-watchlist-v1';

/** More than anyone follows; it bounds what a page has to read back. */
export const WATCHLIST_MAX = 200;

const ADDRESS = /^0x[0-9a-f]{40}$/;

/** What was stored, as lower-case addresses without repeats; anything else is dropped. */
export function parseWatchlist(stored: string | null): string[] {
  if (!stored) return [];
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const addresses = value.filter((v): v is string => typeof v === 'string').map((v) => v.toLowerCase()).filter((v) => ADDRESS.test(v));
  return [...new Set(addresses)].slice(0, WATCHLIST_MAX);
}

/** The list with the address added, or removed when it was there. Full or not an address: unchanged. */
export function toggleWatched(list: readonly string[], address: string): string[] {
  const a = address.toLowerCase();
  if (list.includes(a)) return list.filter((x) => x !== a);
  if (!ADDRESS.test(a) || list.length >= WATCHLIST_MAX) return [...list];
  return [...list, a];
}

/** The rows whose address is on the list, in their own order. */
export function watchedRows<T extends { address: string }>(rows: readonly T[], list: readonly string[]): T[] {
  const set = new Set(list);
  return rows.filter((r) => set.has(r.address.toLowerCase()));
}

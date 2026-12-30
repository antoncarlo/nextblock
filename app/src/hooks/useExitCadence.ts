'use client';

import { useMarketSnapshot } from '@/hooks/useMarketSnapshot';
import { commonExitWindow } from '@/lib/market/snapshot';
import { queueCadence } from '@/lib/portfolio/sheets';

/**
 * How often the exit queue of these vaults pays ("weekly", "5-day"), as read from the queue
 * bound to each one. Null while it is not known, when a vault has no queue, and when the
 * vaults differ: the text then says only that there is a queue.
 */
export function useExitCadence(vaults: readonly `0x${string}`[] | undefined): string | null {
  const { vault } = useMarketSnapshot();
  const entries = (vaults ?? []).map(vault);
  if (entries.length === 0 || entries.some((e) => !e)) return null;
  const window = commonExitWindow(entries.flatMap((e) => e ?? []));
  return window === null ? null : queueCadence(window);
}

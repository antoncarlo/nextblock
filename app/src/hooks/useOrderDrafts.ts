'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { ORDER_DRAFTS_KEY, parseOrderDrafts, withOrderDraft, withoutOrderDraft, type OrderDraft, type OrderDrafts } from '@/lib/strategy/orderDraft';

const EMPTY: OrderDrafts = {};
const listeners = new Set<() => void>();
let raw: string | null = null;
let drafts: OrderDrafts = EMPTY;
/** Set once the browser refuses storage: the drafts then last as long as the page. */
let memoryOnly = false;

/** Same object while the stored text is the same, as useSyncExternalStore needs. */
function snapshot(): OrderDrafts {
  if (memoryOnly) return drafts;
  let now: string | null;
  try {
    now = window.localStorage.getItem(ORDER_DRAFTS_KEY);
  } catch {
    memoryOnly = true;
    return drafts;
  }
  if (now !== raw) {
    raw = now;
    drafts = parseOrderDrafts(now);
  }
  return drafts;
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener('storage', onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('storage', onChange);
  };
}

function store(next: OrderDrafts) {
  try {
    window.localStorage.setItem(ORDER_DRAFTS_KEY, JSON.stringify(next));
  } catch {
    memoryOnly = true;
    drafts = next;
  }
  listeners.forEach((l) => l());
}

/** Orders prepared and not sent, kept in this browser (S-3 "Save as draft order"). */
export function useOrderDrafts(): { drafts: OrderDrafts; save: (key: string, d: Omit<OrderDraft, 'savedAt'>) => void; discard: (key: string) => void } {
  const current = useSyncExternalStore(subscribe, snapshot, () => EMPTY);
  const save = useCallback((key: string, d: Omit<OrderDraft, 'savedAt'>) => store(withOrderDraft(snapshot(), key, { ...d, savedAt: Date.now() })), []);
  const discard = useCallback((key: string) => store(withoutOrderDraft(snapshot(), key)), []);
  return { drafts: current, save, discard };
}

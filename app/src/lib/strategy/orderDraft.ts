/**
 * An order the syndicate prepared and did not send: the ticket as it was left (side, amount
 * or shares, reason), one per strategy and vault. Kept in this browser, like the watchlist:
 * nothing is written on-chain until the order is sent. Pure, run by
 * app/scripts/order-draft-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */

export const ORDER_DRAFTS_KEY = 'nextblock.orderDrafts.v1';

export interface OrderDraft {
  side: 'increase' | 'reduce';
  /** USDC to subscribe, as typed. */
  amount: string;
  /** nbRV to redeem, as typed. */
  shares: string;
  reason: string;
  /** Milliseconds. */
  savedAt: number;
}

export type OrderDrafts = Readonly<Record<string, OrderDraft>>;

export function orderDraftKey(strategy: string, vault: string): string {
  return `${strategy.toLowerCase()}:${vault.toLowerCase()}`;
}

const NUMERIC = /^[0-9]*\.?[0-9]*$/;

/** The stored drafts; anything malformed is dropped rather than shown. */
export function parseOrderDrafts(text: string | null): OrderDrafts {
  if (!text) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, OrderDraft> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^0x[0-9a-f]{40}:0x[0-9a-f]{40}$/.test(k) || !v || typeof v !== 'object') continue;
    const d = v as Record<string, unknown>;
    if (d.side !== 'increase' && d.side !== 'reduce') continue;
    if (typeof d.amount !== 'string' || typeof d.shares !== 'string' || typeof d.reason !== 'string') continue;
    if (!NUMERIC.test(d.amount) || !NUMERIC.test(d.shares)) continue;
    if (typeof d.savedAt !== 'number' || !Number.isFinite(d.savedAt)) continue;
    out[k] = { side: d.side, amount: d.amount, shares: d.shares, reason: d.reason.slice(0, 500), savedAt: d.savedAt };
  }
  return out;
}

export function withOrderDraft(all: OrderDrafts, key: string, draft: OrderDraft): OrderDrafts {
  return { ...all, [key]: draft };
}

export function withoutOrderDraft(all: OrderDrafts, key: string): OrderDrafts {
  const { [key]: _dropped, ...rest } = all;
  void _dropped;
  return rest;
}

/** A ticket with nothing typed is not worth saving. */
export function isEmptyOrder(d: Pick<OrderDraft, 'side' | 'amount' | 'shares'>): boolean {
  const n = Number(d.side === 'increase' ? d.amount : d.shares);
  return !Number.isFinite(n) || n <= 0;
}

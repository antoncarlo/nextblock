'use client';

import { useEffect, useId, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ArrowDownUp, LayoutGrid, List, ListFilter, Search, Star } from 'lucide-react';
import {
  STATUS_ORDER,
  VERIFICATION_LABEL,
  YIELD_BANDS,
  type MarketFilter,
  type MarketSort,
  type MarketStatus,
  type MarketVerification,
  type YieldBand,
} from '@/lib/market/figures';

export const MARKET_VIEWS = [
  { id: 'all', label: 'All' },
  { id: 'vaults', label: 'Vaults' },
  { id: 'strategies', label: 'Strategies' },
  { id: 'leverage', label: 'Leverage' },
] as const;
export type MarketView = (typeof MARKET_VIEWS)[number]['id'];
export type MarketLayout = 'grid' | 'list';

const STATUS_WORD: Record<MarketStatus, string> = { live: 'Live', curation: 'No Syndicate yet', paused: 'Paused', unknown: 'Not read' };
const SORTS: ReadonlyArray<{ id: MarketSort; label: string }> = [
  { id: 'yield', label: 'Yield' },
  { id: 'tvl', label: 'TVL' },
  { id: 'buffer', label: 'Exit liquidity' },
  { id: 'name', label: 'Name' },
];

/** What the address says the visitor chose: ?view= and ?layout=. Both can be linked to. */
export function useMarketChoice(): { view: MarketView; layout: MarketLayout; set: (key: 'view' | 'layout', value: string) => void } {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const asked = params.get('view');
  const view = MARKET_VIEWS.some((v) => v.id === asked) ? (asked as MarketView) : 'all';
  const layout: MarketLayout = params.get('layout') === 'list' ? 'list' : 'grid';
  const set = (key: 'view' | 'layout', value: string) => {
    const next = new URLSearchParams(params.toString());
    next.set(key, value);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };
  return { view, layout, set };
}

function Field({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className="nb-field">
      <label className="nb-label" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="nb-input" value={value} onChange={(e) => onChange(e.target.value)} disabled={options.length === 0}>
        <option value="">Any</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * The command bar of the Market: what to show on the left, how to find it on the right.
 * The filters wait behind one button, so the bar stays one row.
 */
export function MarketBar({
  view,
  layout,
  onChoice,
  filter,
  onFilter,
  lines,
  jurisdictions,
  watched,
  watchedOnly,
  onWatchedOnly,
}: {
  view: MarketView;
  layout: MarketLayout;
  onChoice: (key: 'view' | 'layout', value: string) => void;
  filter: MarketFilter;
  onFilter: (f: MarketFilter) => void;
  lines: string[];
  jurisdictions: string[];
  watched: number;
  watchedOnly: boolean;
  onWatchedOnly: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const active = [filter.line, filter.jurisdiction, filter.status, filter.verification, filter.yield].filter(Boolean).length;
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="nb-mbar">
      <div className="nb-mbar__side">
        <div className="nb-seg" role="group" aria-label="Products">
          {MARKET_VIEWS.map((v) => (
            <button key={v.id} type="button" aria-pressed={v.id === view} onClick={() => onChoice('view', v.id)}>
              {v.label}
            </button>
          ))}
        </div>
        <button type="button" className="nb-control" aria-pressed={watchedOnly} onClick={() => onWatchedOnly(!watchedOnly)}>
          <Star size={16} aria-hidden="true" fill={watchedOnly ? 'currentColor' : 'none'} />
          Watchlist
          {watched > 0 && <span className="nb-muted nb-num">{watched}</span>}
        </button>
      </div>

      <div className="nb-mbar__side nb-mbar__side--end">
        <label className="nb-control nb-control--search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            value={filter.q ?? ''}
            onChange={(e) => onFilter({ ...filter, q: e.target.value || undefined })}
            placeholder="Search vaults or Syndicates"
            aria-label="Search vaults or Syndicates"
          />
        </label>
        <label className="nb-control">
          <ArrowDownUp size={16} aria-hidden="true" />
          <span>Sort:</span>
          <select
            aria-label="Sort"
            value={filter.sort ?? 'yield'}
            onChange={(e) => onFilter({ ...filter, sort: e.target.value as MarketSort })}
            // As wide as the chosen word, not as the longest one.
            style={{ width: `${(SORTS.find((s) => s.id === (filter.sort ?? 'yield'))?.label.length ?? 5) + 1}ch` }}
          >
            {SORTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <div className="nb-mbar__filters">
          <button type="button" className="nb-control" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)}>
            <ListFilter size={16} aria-hidden="true" />
            Filters
            {active > 0 && <span className="nb-muted nb-num">{active}</span>}
          </button>
          {open && (
            <>
              <div style={{ position: 'fixed', inset: 0, zIndex: 20 }} onClick={() => setOpen(false)} />
              <div id={panelId} className="nb-card nb-mbar__panel" role="group" aria-label="Filters">
                <Field label="Line of business" value={filter.line ?? ''} options={lines.map((l) => ({ value: l, label: l }))} onChange={(v) => onFilter({ ...filter, line: v || undefined })} />
                <Field label="Jurisdiction" value={filter.jurisdiction ?? ''} options={jurisdictions.map((j) => ({ value: j, label: j }))} onChange={(v) => onFilter({ ...filter, jurisdiction: v || undefined })} />
                <Field
                  label="How claims are decided"
                  value={filter.verification ?? ''}
                  options={(Object.keys(VERIFICATION_LABEL) as MarketVerification[]).map((v) => ({ value: v, label: VERIFICATION_LABEL[v] }))}
                  onChange={(v) => onFilter({ ...filter, verification: (v || undefined) as MarketVerification | undefined })}
                />
                <Field
                  label="Expected yield"
                  value={filter.yield ?? ''}
                  options={YIELD_BANDS.map((b) => ({ value: b.id, label: b.label.replace('–', ' to ') }))}
                  onChange={(v) => onFilter({ ...filter, yield: (v || undefined) as YieldBand | undefined })}
                />
                <Field
                  label="Status"
                  value={filter.status ?? ''}
                  options={STATUS_ORDER.filter((s) => s !== 'unknown').map((s) => ({ value: s, label: STATUS_WORD[s] }))}
                  onChange={(v) => onFilter({ ...filter, status: (v || undefined) as MarketStatus | undefined })}
                />
                {active > 0 && (
                  <button type="button" className="nb-link" onClick={() => onFilter({ q: filter.q, sort: filter.sort })}>
                    Clear filters
                  </button>
                )}
              </div>
            </>
          )}
        </div>
        <div className="nb-seg nb-seg--icons" role="group" aria-label="Layout">
          <button type="button" aria-pressed={layout === 'grid'} aria-label="Cards" onClick={() => onChoice('layout', 'grid')}>
            <LayoutGrid size={16} aria-hidden="true" />
          </button>
          <button type="button" aria-pressed={layout === 'list'} aria-label="List" onClick={() => onChoice('layout', 'list')}>
            <List size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useSelectedTab, type PageTab } from '@/components/ui/PageTabs';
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
import { STATUS_LABEL } from './MarketTable';

export const MARKET_VIEWS: readonly PageTab[] = [
  { id: 'all', label: 'All' },
  { id: 'vaults', label: 'Vaults' },
  { id: 'strategies', label: 'Strategies' },
];

/** All | Vaults | Strategies. The choice lives in the URL (?view=), so it can be linked to. */
export function MarketSegmented() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const selected = useSelectedTab(MARKET_VIEWS, 'view');
  const select = (id: string) => {
    const next = new URLSearchParams(params.toString());
    next.set('view', id);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };
  return (
    <div role="tablist" aria-label="Products" className="glass-tile inline-flex w-fit self-start gap-1 p-1" style={{ borderRadius: 999 }}>
      {MARKET_VIEWS.map((v) => (
        <button
          key={v.id}
          role="tab"
          type="button"
          aria-selected={v.id === selected}
          onClick={() => select(v.id)}
          className={`glass-btn glass-btn-sm ${v.id === selected ? 'glass-btn-primary' : 'glass-btn-secondary'}`}
        >
          {v.label}
        </button>
      ))}
    </div>
  );
}

function Select({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <label className="glass-pill inline-flex items-center gap-1 text-xs text-gray-600 focus-within:ring-2 focus-within:ring-[#1B3A6B]" style={{ padding: '4px 10px', borderRadius: 999 }}>
      <span>{label}:</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={options.length === 0}
        className="bg-transparent text-xs text-gray-900 focus:outline-none"
        aria-label={label}
      >
        <option value="">any</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Filters of the vault list: line of business, jurisdiction, how claims are decided, expected yield, status. */
export function MarketFilters({
  filter,
  onChange,
  lines,
  jurisdictions,
}: {
  filter: MarketFilter;
  onChange: (f: MarketFilter) => void;
  lines: string[];
  jurisdictions: string[];
}) {
  const active = Boolean(filter.line || filter.jurisdiction || filter.status || filter.verification || filter.yield || filter.q);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        type="search"
        value={filter.q ?? ''}
        onChange={(e) => onChange({ ...filter, q: e.target.value || undefined })}
        placeholder="Search vault, address or syndicate"
        aria-label="Search vaults"
        className="glass-pill text-xs text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#1B3A6B]"
        style={{ padding: '5px 12px', borderRadius: 999, minWidth: 240 }}
      />
      <label className="glass-pill inline-flex items-center gap-1 text-xs text-gray-600" style={{ padding: '4px 10px', borderRadius: 999 }}>
        <span>Sort:</span>
        <select
          value={filter.sort ?? 'tvl'}
          onChange={(e) => onChange({ ...filter, sort: e.target.value as MarketSort })}
          className="bg-transparent text-xs text-gray-900 focus:outline-none"
          aria-label="Sort vaults"
        >
          <option value="tvl">TVL</option>
          <option value="buffer">Free buffer</option>
          <option value="name">Name</option>
        </select>
      </label>
      <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Filter</span>
      <Select
        label="Line of business"
        value={filter.line ?? ''}
        options={lines.map((l) => ({ value: l, label: l }))}
        onChange={(v) => onChange({ ...filter, line: v || undefined })}
      />
      <Select
        label="Jurisdiction"
        value={filter.jurisdiction ?? ''}
        options={jurisdictions.map((j) => ({ value: j, label: j }))}
        onChange={(v) => onChange({ ...filter, jurisdiction: v || undefined })}
      />
      <Select
        label="Claims"
        value={filter.verification ?? ''}
        options={(Object.keys(VERIFICATION_LABEL) as MarketVerification[]).map((v) => ({ value: v, label: VERIFICATION_LABEL[v] }))}
        onChange={(v) => onChange({ ...filter, verification: (v || undefined) as MarketVerification | undefined })}
      />
      <Select
        label="Expected yield"
        value={filter.yield ?? ''}
        options={YIELD_BANDS.map((b) => ({ value: b.id, label: b.label }))}
        onChange={(v) => onChange({ ...filter, yield: (v || undefined) as YieldBand | undefined })}
      />
      <Select
        label="Status"
        value={filter.status ?? ''}
        options={STATUS_ORDER.filter((s) => s !== 'unknown').map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
        onChange={(v) => onChange({ ...filter, status: (v || undefined) as MarketStatus | undefined })}
      />
      {active && (
        <button type="button" onClick={() => onChange({})} className="text-xs text-gray-500 underline">
          Clear all
        </button>
      )}
    </div>
  );
}

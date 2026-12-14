'use client';

export interface FilterChip<K extends string> {
  id: K;
  label: string;
  count?: number;
}

/**
 * A row of mutually exclusive filters. The pressed chip is filled; each carries its count,
 * so an empty filter is visible before it is pressed.
 */
export function FilterChips<K extends string>({
  chips,
  value,
  onChange,
  label,
}: {
  chips: readonly FilterChip<K>[];
  value: K;
  onChange: (id: K) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {chips.map((c) => {
        const on = c.id === value;
        return (
          <button
            key={c.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(c.id)}
            className="glass-pill text-xs font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1B3A6B]"
            style={{
              padding: '5px 12px',
              borderRadius: 999,
              color: on ? '#FFFFFF' : '#374151',
              background: on ? '#1B3A6B' : undefined,
              cursor: 'pointer',
            }}
          >
            {c.label}
            {c.count !== undefined && <span style={{ marginLeft: 6, opacity: 0.7 }}>{c.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

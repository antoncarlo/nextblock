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
    <div role="group" aria-label={label} className="nb-chips nb-chips--flush">
      {chips.map((c) => (
        <button key={c.id} type="button" className="nb-chip" aria-pressed={c.id === value} onClick={() => onChange(c.id)}>
          {c.label}
          {c.count !== undefined && <span className="nb-chip__count">{c.count}</span>}
        </button>
      ))}
    </div>
  );
}

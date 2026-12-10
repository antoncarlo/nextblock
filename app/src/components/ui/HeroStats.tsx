'use client';

import type { ReactNode } from 'react';
import { OriginChip, type Origin } from './OriginChip';

export interface HeroStat {
  label: string;
  value: ReactNode;
  origin: Origin;
  note?: string;
}

/** The band of key figures under a page title, each with where it comes from. */
export function HeroStats({ items }: { items: readonly HeroStat[] }) {
  return (
    <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
      {items.map((s) => (
        <div key={s.label} className="glass-tile p-4">
          <dt className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
            <span>{s.label}</span>
            <OriginChip origin={s.origin} />
          </dt>
          <dd
            className="mt-2 text-[22px] text-gray-900"
            style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
          >
            {s.value}
          </dd>
          {s.note && <p className="mt-1 text-xs text-gray-500">{s.note}</p>}
        </div>
      ))}
    </dl>
  );
}

'use client';

import type { ReactNode } from 'react';

export interface Column<T> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  render: (row: T) => ReactNode;
}

export interface RowGroup<T> {
  title?: string;
  rows: readonly T[];
}

/**
 * Table with optional row groups and a selected row. On narrow screens it scrolls sideways,
 * with a fade at the edge so the hidden columns are visible as such.
 */
export function DataTable<T>({
  columns,
  groups,
  rowKey,
  selectedKey,
  onSelect,
  empty,
  loading,
}: {
  columns: readonly Column<T>[];
  groups: readonly RowGroup<T>[];
  rowKey: (row: T) => string;
  selectedKey?: string;
  onSelect?: (row: T) => void;
  empty: ReactNode;
  loading?: boolean;
}) {
  const count = groups.reduce((n, g) => n + g.rows.length, 0);

  if (loading) {
    return (
      <div className="space-y-2 p-5">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-10 animate-pulse rounded-lg bg-gray-100" />
        ))}
      </div>
    );
  }
  if (count === 0) return <div className="p-6 text-sm text-gray-500">{empty}</div>;

  return (
    <div className="relative">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c.key}
                  className="px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500"
                  style={{ textAlign: c.align ?? 'left' }}
                >
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g, gi) => (
              <GroupRows
                key={g.title ?? gi}
                group={g}
                columns={columns}
                rowKey={rowKey}
                selectedKey={selectedKey}
                onSelect={onSelect}
              />
            ))}
          </tbody>
        </table>
      </div>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 right-0 w-6 sm:hidden"
        style={{ background: 'linear-gradient(to left, rgba(250,250,248,0.9), transparent)' }}
      />
    </div>
  );
}

function GroupRows<T>({
  group,
  columns,
  rowKey,
  selectedKey,
  onSelect,
}: {
  group: RowGroup<T>;
  columns: readonly Column<T>[];
  rowKey: (row: T) => string;
  selectedKey?: string;
  onSelect?: (row: T) => void;
}) {
  return (
    <>
      {group.title && group.rows.length > 0 && (
        <tr>
          <td
            colSpan={columns.length}
            className="px-4 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-gray-500"
          >
            {group.title}
          </td>
        </tr>
      )}
      {group.rows.map((row) => {
        const key = rowKey(row);
        const selected = key === selectedKey;
        return (
          <tr
            key={key}
            onClick={onSelect ? () => onSelect(row) : undefined}
            className={onSelect ? 'cursor-pointer' : undefined}
            style={{
              borderTop: '1px solid rgba(15,18,24,0.06)',
              background: selected ? 'rgba(27,58,107,0.06)' : undefined,
            }}
            aria-selected={onSelect ? selected : undefined}
          >
            {columns.map((c) => (
              <td key={c.key} className="px-4 py-3 align-middle" style={{ textAlign: c.align ?? 'left' }}>
                {c.render(row)}
              </td>
            ))}
          </tr>
        );
      })}
    </>
  );
}

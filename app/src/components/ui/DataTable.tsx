'use client';

import type { ReactNode } from 'react';
import { TableSkeleton } from '@/components/nb/Table';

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

  if (loading) return <TableSkeleton rows={3} />;
  if (count === 0) return <div className="nb-empty">{typeof empty === 'string' ? <strong>{empty}</strong> : empty}</div>;

  return (
    <div className="nb-table-wrap nb-table-wrap--scroll">
      <table className="nb-table nb-table--wide">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={c.align === 'right' ? 'nb-right' : undefined}>
                {c.header || <span className="nb-sr">Select</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groups.map((g, gi) => (
            <GroupRows key={g.title ?? gi} group={g} columns={columns} rowKey={rowKey} selectedKey={selectedKey} onSelect={onSelect} />
          ))}
        </tbody>
      </table>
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
        <tr className="nb-table__group">
          <th colSpan={columns.length} scope="colgroup">
            {group.title}
          </th>
        </tr>
      )}
      {group.rows.map((row) => {
        const key = rowKey(row);
        const selected = key === selectedKey;
        return (
          <tr key={key} onClick={onSelect ? () => onSelect(row) : undefined} data-selectable={onSelect ? true : undefined} aria-selected={onSelect ? selected : undefined}>
            {columns.map((c) => (
              <td key={c.key} data-label={c.header} className={c.align === 'right' ? 'nb-right' : undefined}>
                {c.render(row)}
              </td>
            ))}
          </tr>
        );
      })}
    </>
  );
}

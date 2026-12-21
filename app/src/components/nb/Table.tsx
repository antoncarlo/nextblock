import type { ReactNode } from 'react';
import { cx } from './cx';

export interface NbColumn<Row> {
  key: string;
  label: string;
  align?: 'right';
  cell: (row: Row) => ReactNode;
}

/**
 * The one table: navy head, white and lavender rows, numbers to the right. Each cell
 * carries its column name, so on a phone the same markup reads as a list of labelled rows.
 */
export function NbTable<Row>({
  columns,
  rows,
  rowKey,
  caption,
}: {
  columns: ReadonlyArray<NbColumn<Row>>;
  rows: readonly Row[];
  rowKey: (row: Row, index: number) => string;
  caption: string;
}) {
  return (
    <div className="nb-table-wrap">
      <table className="nb-table">
        <caption className="nb-sr">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} scope="col" className={cx(column.align === 'right' && 'nb-right')}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={rowKey(row, index)}>
              {columns.map((column) => (
                <td key={column.key} data-label={column.label} className={cx(column.align === 'right' && 'nb-right')}>
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Grey rows of the same shape, while a table loads. */
export function TableSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div aria-hidden="true" style={{ display: 'grid', gap: 8 }}>
      <span className="nb-skel" style={{ height: 44, opacity: 1, background: 'var(--nb-navy)', animation: 'none' }} />
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} className="nb-skel" style={{ height: 40 }} />
      ))}
    </div>
  );
}

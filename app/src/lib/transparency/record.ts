/**
 * What the Transparency page lists: the vaults by size and the same rows as a file.
 * Pure, run by app/scripts/transparency-smoke.ts. The rows are the Market's own rows,
 * so the two pages cannot disagree.
 *
 * Author: Anton Carlo Santoro
 */
import type { MarketRow } from '../market/figures.ts';

/** Vaults that were read, largest first; a vault with no TVL read is not ranked. */
export function largestVaults(rows: readonly MarketRow[]): MarketRow[] {
  return rows
    .filter((r) => r.tvl !== null)
    .sort((a, b) => (a.tvl === b.tvl ? a.name.localeCompare(b.name) : (a.tvl as bigint) > (b.tvl as bigint) ? -1 : 1));
}

/** Free cash over capital, as a share of one; null when either was not read or there is no capital. */
export function freeCashShare(row: Pick<MarketRow, 'freeBuffer' | 'tvl'>): number | null {
  if (row.freeBuffer === null || row.tvl === null || row.tvl <= 0n) return null;
  return Number((row.freeBuffer * 10_000n) / row.tvl) / 10_000;
}

const plain = (amount: bigint | null) => (amount === null ? '' : (Number(amount) / 1e6).toFixed(2));
const quoted = (text: string) => '"' + text.replace(/"/g, '""') + '"';

/** The vault table as CSV: one line per vault, amounts in USDC with two decimals. */
export function vaultsCsv(rows: readonly MarketRow[]): string {
  const head = 'Vault,Address,TVL (USDC),Free cash (USDC),Free cash (%),Floor (%),Portfolios';
  const lines = rows.map((r) => {
    const free = freeCashShare(r);
    return [
      quoted(r.name || r.address),
      r.address,
      plain(r.tvl),
      plain(r.freeBuffer),
      free === null ? '' : (free * 100).toFixed(1),
      r.bufferBps === null ? '' : (Number(r.bufferBps) / 100).toFixed(0),
      r.portfolios === null ? '' : String(r.portfolios),
    ].join(',');
  });
  return [head, ...lines].join('\n') + '\n';
}

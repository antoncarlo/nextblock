'use client';

import { DataTable, type Column } from '@/components/ui/DataTable';
import { OriginChip } from '@/components/ui/OriginChip';
import { useVaultLines, type VaultLine } from '@/hooks/useVaultLines';
import { PortfolioStatus, PORTFOLIO_STATUS_LABEL, STRUCTURE_LABEL, formatDate } from '@/hooks/usePortfolioRegistry';
import { formatUSDC, formatUSDCCompact, shortenAddress } from '@/lib/formatting';

const ENDED = new Set<PortfolioStatus>([PortfolioStatus.EXPIRED, PortfolioStatus.REJECTED]);

/**
 * The portfolios this vault covers: those it holds a line on or has underwritten, as the
 * PortfolioRegistry and the vault record them. Cedant, line of business, jurisdiction, cover
 * limit and period come from the registry; the line is the USDC this vault is liable for.
 */
export function VaultPoliciesTab({ vault }: { vault: `0x${string}` }) {
  const book = useVaultLines(vault, { proposals: false });

  const columns: Column<VaultLine>[] = [
    {
      key: 'portfolio',
      header: 'Portfolio',
      render: (l) => (
        <div>
          <p className="text-gray-900">{l.portfolio.name || 'Unnamed portfolio'}</p>
          <p className="text-xs text-gray-500">
            #{l.portfolio.portfolioId.toString()} · {STRUCTURE_LABEL[l.portfolio.structureType] ?? 'Structure not read'}
          </p>
        </div>
      ),
    },
    {
      key: 'cedant',
      header: 'Cedant',
      render: (l) => (
        <span className="font-mono text-[13px]" title={l.portfolio.cedant}>
          {shortenAddress(l.portfolio.cedant)}
        </span>
      ),
    },
    { key: 'lob', header: 'Line of business', render: (l) => l.portfolio.lineOfBusiness || '—' },
    { key: 'jur', header: 'Jurisdiction', render: (l) => l.portfolio.jurisdiction || '—' },
    {
      key: 'limit',
      header: 'Cover limit',
      align: 'right',
      render: (l) => <span className="font-mono text-[13px]">{formatUSDCCompact(l.portfolio.coverageLimit)}</span>,
    },
    {
      key: 'line',
      header: 'This vault\'s line',
      align: 'right',
      render: (l) => <span className="font-mono text-[13px]">{formatUSDC(l.line)}</span>,
    },
    {
      key: 'period',
      header: 'Period',
      render: (l) => (
        <span className="whitespace-nowrap text-[13px]">
          {formatDate(l.portfolio.inceptionTime)} → {formatDate(l.portfolio.expiryTime)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      align: 'right',
      render: (l) => (
        <span className="glass-pill" style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999, color: '#374151' }}>
          {PORTFOLIO_STATUS_LABEL[l.portfolio.status] ?? 'Not read'}
        </span>
      ),
    },
  ];

  const inForce = book.held.filter((l) => !ENDED.has(l.portfolio.status));
  const ended = book.held.filter((l) => ENDED.has(l.portfolio.status));
  const limit = inForce.reduce((s, l) => s + l.line, 0n);

  return (
    <section className="glass">
      <header className="flex items-start justify-between gap-3 px-5 pt-5">
        <div>
          <p className="section-label">Policies</p>
          <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
            {book.isLoading || book.isUnavailable
              ? 'Portfolios covered'
              : inForce.length === 0
                ? 'No portfolio in force'
                : `${inForce.length === 1 ? '1 portfolio' : `${inForce.length} portfolios`} in force · ${formatUSDCCompact(limit)} of lines`}
          </h2>
        </div>
        <OriginChip origin="ON-CHAIN" />
      </header>
      {book.isUnavailable ? (
        <p className="p-6 text-sm text-amber-700">The portfolio registry could not be read now. This is not an empty book: try again shortly.</p>
      ) : (
        <DataTable
          columns={columns}
          groups={[
            { title: inForce.length > 0 && ended.length > 0 ? 'In force' : undefined, rows: inForce },
            ...(ended.length > 0 ? [{ title: 'Ended', rows: ended }] : []),
          ]}
          rowKey={(l) => l.portfolio.portfolioId.toString()}
          loading={book.isLoading}
          empty="This vault covers no portfolio yet."
        />
      )}
      <p className="px-5 pb-5 pt-3 text-xs leading-relaxed text-gray-500">
        Each row is a ceded portfolio this vault holds a line on or has underwritten. Cover limit is the limit of the whole portfolio;
        the line is the part this vault is liable for. The policies themselves stay with the cedant: only their portfolio is recorded
        on-chain, with its documents as a hash.
      </p>
    </section>
  );
}

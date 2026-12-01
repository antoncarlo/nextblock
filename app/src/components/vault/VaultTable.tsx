'use client';
import { VaultRow } from './VaultRow';
import { useOfferingTerms } from '@/hooks/useOfferingTerms';

interface VaultTableProps {
  vaultAddresses: readonly `0x${string}`[];
}

export function VaultTable({ vaultAddresses }: VaultTableProps) {
  // Curator-published offering terms, per row; one fetch for the whole table.
  // A vault whose curator has published nothing shows "Not published".
  const { terms } = useOfferingTerms();
  // The target-APY column exists only when some vault's curator has published one.
  const showApy = vaultAddresses.some((a) => terms.has(a.toLowerCase()));
  return (
    <div
      className="card-institutional overflow-x-auto"
      style={{ WebkitOverflowScrolling: 'touch' }}
    >
      {/* min-width keeps the row layout intact on phones: the card scrolls
          horizontally instead of clipping columns. */}
      <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse' }}>
        <thead>
          <tr
            style={{
              borderBottom: '1px solid rgba(27,58,107,0.1)',
              background: 'rgba(255,255,255,0.4)',
            }}
          >
            {[
              { label: 'Vault', align: 'left' },
              { label: 'TVL', align: 'left' },
              { label: 'Syndicate', align: 'left' },
              { label: 'Lines of business', align: 'left' },
              { label: 'Portfolios', align: 'center' },
              ...(showApy ? [{ label: 'Target APY', align: 'right' }] : []),
            ].map((col) => (
              <th
                key={col.label}
                style={{
                  padding: '12px 24px',
                  fontFamily: "'Inter', sans-serif",
                  fontSize: '11px',
                  fontWeight: 500,
                  letterSpacing: '0.1em',
                  textTransform: 'uppercase',
                  color: '#596072',
                  textAlign: col.align as 'left' | 'center' | 'right',
                }}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {vaultAddresses.map((address) => (
            <VaultRow
              key={address}
              vaultAddress={address}
              offeringTerms={terms.get(address.toLowerCase())}
              showApy={showApy}
            />
          ))}
        </tbody>
      </table>
      {showApy && (
        <p
          style={{
            padding: '10px 24px 12px',
            margin: 0,
            fontFamily: "'Inter', sans-serif",
            fontSize: '11px',
            color: '#596072',
            borderTop: '1px solid rgba(0,0,0,0.04)',
          }}
        >
          Target APY is the range the vault&apos;s curator has published, not measured
          performance and not a promise of yield. Returns depend on premiums earned
          and claims incurred; capital is at risk.
        </p>
      )}
    </div>
  );
}

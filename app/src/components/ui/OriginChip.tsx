'use client';

/**
 * Where a figure comes from. Every number on the investor screens carries one, so nobody
 * mistakes an estimate or a model output for a fact read from the chain.
 */
export type Origin = 'ON-CHAIN' | 'INDEXED' | 'COMPUTED' | 'ESTIMATE' | 'MODELLED';

const DEFAULT_TITLE: Record<Origin, string> = {
  'ON-CHAIN': 'Read from the contracts on Base Sepolia',
  INDEXED: 'From the protocol subgraph, which indexes on-chain events',
  COMPUTED: 'Calculated by NextBlock from on-chain and indexed data',
  ESTIMATE: 'An estimate from current on-chain state; it changes until settlement',
  MODELLED: 'Produced by the risk model; not an on-chain fact',
};

const TONE: Record<Origin, { color: string; background: string }> = {
  'ON-CHAIN': { color: '#047857', background: 'rgba(4,120,87,0.08)' },
  INDEXED: { color: '#1B3A6B', background: 'rgba(27,58,107,0.08)' },
  COMPUTED: { color: '#4B5563', background: 'rgba(75,85,99,0.08)' },
  ESTIMATE: { color: '#B45309', background: 'rgba(180,83,9,0.08)' },
  MODELLED: { color: '#6D28D9', background: 'rgba(109,40,217,0.08)' },
};

export function OriginChip({ origin, title }: { origin: Origin; title?: string }) {
  return (
    <span
      className="glass-chip"
      title={title ?? DEFAULT_TITLE[origin]}
      style={{
        fontSize: 10,
        fontWeight: 600,
        letterSpacing: '0.06em',
        padding: '2px 8px',
        borderRadius: 999,
        whiteSpace: 'nowrap',
        ...TONE[origin],
      }}
    >
      {origin}
    </span>
  );
}

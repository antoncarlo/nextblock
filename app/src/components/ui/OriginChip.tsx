'use client';

/**
 * Where a figure comes from. Every number on the investor screens carries one, so nobody
 * mistakes an estimate or a model output for a fact read from the chain.
 */
export type Origin = 'ON-CHAIN' | 'INDEXED' | 'COMPUTED' | 'ESTIMATE' | 'MODELLED';

const DEFAULT_TITLE: Record<Origin, string> = {
  'ON-CHAIN': 'Read from the contracts on Base Sepolia',
  INDEXED: 'From the record of on-chain events kept by NextBlock',
  COMPUTED: 'Calculated by NextBlock from on-chain data',
  ESTIMATE: 'An estimate from the current on-chain state; it changes until settlement',
  MODELLED: 'Produced by the risk model; not an on-chain fact',
};

const WORD: Record<Origin, string> = {
  'ON-CHAIN': 'ON CHAIN',
  INDEXED: 'INDEXED',
  COMPUTED: 'COMPUTED',
  ESTIMATE: 'ESTIMATE',
  MODELLED: 'MODELLED',
};

export function OriginChip({ origin, title }: { origin: Origin; title?: string }) {
  return (
    <span className="nb-source" title={title ?? DEFAULT_TITLE[origin]}>
      {WORD[origin]}
    </span>
  );
}

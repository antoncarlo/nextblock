'use client';

import { OriginChip } from './OriginChip';

/**
 * Stands where a figure from the risk model will appear. It shows no number: until the model
 * is connected there is nothing true to show, and an invented placeholder would be read as one.
 */
export function ModelPending({ what }: { what: string }) {
  return (
    <div className="nb-notice">
      <span>
        <strong>{what}</strong>
        <br />
        <span className="nb-hint">Arrives with the risk model.</span>
      </span>
      <OriginChip origin="MODELLED" />
    </div>
  );
}

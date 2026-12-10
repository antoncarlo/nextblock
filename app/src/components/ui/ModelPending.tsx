'use client';

import { OriginChip } from './OriginChip';

/**
 * Stands where a figure from the risk model will appear. It shows no number: until the model
 * is connected there is nothing true to show, and an invented placeholder would be read as one.
 */
export function ModelPending({ what }: { what: string }) {
  return (
    <div className="glass-note glass-note-info flex items-start justify-between gap-3 p-4">
      <div>
        <p className="text-sm font-semibold text-gray-800">{what}</p>
        <p className="mt-1 text-xs text-gray-500">Arrives with the risk model.</p>
      </div>
      <OriginChip origin="MODELLED" />
    </div>
  );
}

'use client';

import { useVaultDedication } from '@/hooks/useVaultDedication';
import { DEDICATED_EXPOSURE_NOTICE, SHARED_VAULT_NOTE } from '@/lib/vault/dedication';
import { shortAddress } from '@/lib/nb/format';

/**
 * Says on the page of a vault whether it is dedicated to one company or shared.
 *
 * Read from the vault itself. On a dedicated vault the notice is part of what an
 * investor decides on: every line the vault writes is on the same company, and
 * the percentage limits that spread a shared vault do not apply.
 */
export function VaultDedicationNotice({ vaultAddress }: { vaultAddress: `0x${string}` }) {
  const dedication = useVaultDedication(vaultAddress);
  if (dedication.kind === 'unknown') return null;

  const isDedicated = dedication.kind === 'dedicated';
  return (
    <section className="nb-card" data-vault-dedication={dedication.kind}>
      <div className="nb-card__head">
        <h2 className="nb-h2">{isDedicated ? 'Dedicated to one Reinsurer' : 'Shared between Reinsurers'}</h2>
        {isDedicated && (
          <span className="nb-muted nb-num" style={{ fontSize: 14 }} title={dedication.company}>
            Reinsurer {shortAddress(dedication.company)}
          </span>
        )}
      </div>
      <p className="nb-muted" style={{ margin: 0, maxWidth: '70ch', fontSize: 14, lineHeight: 1.55 }} role={isDedicated ? 'note' : undefined}>
        {isDedicated ? DEDICATED_EXPOSURE_NOTICE : SHARED_VAULT_NOTE}
      </p>
    </section>
  );
}

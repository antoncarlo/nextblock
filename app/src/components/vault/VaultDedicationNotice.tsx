'use client';

import { useVaultDedication } from '@/hooks/useVaultDedication';
import { DEDICATED_EXPOSURE_NOTICE, SHARED_VAULT_NOTE } from '@/lib/vault/dedication';
import { shortenAddress } from '@/lib/formatting';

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
    <div className="card-institutional" style={{ padding: '24px 28px' }} data-vault-dedication={dedication.kind}>
      <p className="section-label" style={{ marginBottom: '4px' }}>
        Vault type
      </p>
      <p style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: '18px', fontWeight: 400, color: '#0F1218' }}>
        {isDedicated ? 'Dedicated to one company' : 'Shared between companies'}
      </p>
      {isDedicated && (
        <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#9A9A9A', marginTop: '2px' }}>
          Company: <span className="font-mono" title={dedication.company}>{shortenAddress(dedication.company)}</span>
        </p>
      )}
      <p
        className={isDedicated ? 'mt-3 p-3 text-xs leading-5 glass-note glass-note-warn' : 'mt-3 text-xs leading-5 text-gray-500'}
        role={isDedicated ? 'note' : undefined}
      >
        {isDedicated ? DEDICATED_EXPOSURE_NOTICE : SHARED_VAULT_NOTE}
      </p>
    </div>
  );
}

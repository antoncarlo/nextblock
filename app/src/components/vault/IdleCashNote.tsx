'use client';

import { useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { formatUSDC } from '@/lib/formatting';

const ZERO = '0x0000000000000000000000000000000000000000';

/**
 * How much of the vault's free cash is lent in the lending market, earning the interest
 * borrowers pay. Only free cash goes: what backs lines, claim reserves and unearned
 * premium stays in the vault. Shown only for a vault that has a venue.
 */
export function IdleCashNote({ vault }: { vault: `0x${string}` }) {
  const { data } = useReadContracts({
    contracts: [
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'idleVenue' },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'idleInvested' },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'idleMaxBps' },
    ],
  });
  const venue = data?.[0]?.status === 'success' ? (data[0].result as string) : undefined;
  const lent = data?.[1]?.status === 'success' ? (data[1].result as bigint) : undefined;
  const maxBps = data?.[2]?.status === 'success' ? (data[2].result as bigint) : undefined;
  if (!venue || venue === ZERO || lent === undefined) return null;
  return (
    <div className="px-4 py-3 text-xs text-gray-600 glass" data-track-section="vault_idle_cash">
      <p className="font-semibold text-gray-900">Free cash at work: {formatUSDC(lent)} USDC lent</p>
      <p className="mt-1">
        Up to {maxBps === undefined ? '-' : `${Number(maxBps) / 100}%`} of the vault&apos;s free capital is lent in the
        lending market and earns the interest borrowers pay. Capital that backs a cover, claim reserves and premium not
        yet earned always stay in the vault as USDC, and the vault brings cash back by itself when it needs it.
      </p>
    </div>
  );
}

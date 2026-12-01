'use client';

import { useEffect, useRef, useState } from 'react';
import { useAccount, useReadContract, useWaitForTransactionReceipt, useWriteContract } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { useTreasury } from '@/hooks/useTreasury';
import { heldFeesLabel, managementFeeNote } from '@/lib/fees/destinations';
import { formatUSDC, shortenAddress } from '@/lib/formatting';

/**
 * The management fee of a vault: where it goes, and what of it is still here.
 *
 * The fee belongs to the protocol. The vault sends it to the protocol treasury
 * by itself, at every operation, out of cash that is neither reserved nor
 * committed to a line. So the figure on this panel is not a balance waiting to
 * be collected: it is what has not left yet, because no operation has happened
 * since it accrued, because the vault had no free cash, because it is paused,
 * or because the treasury could not receive.
 *
 * Collecting by hand (`claimFees`, OWNER_ROLE) stays for exactly that part, and
 * is the only way on a deployment that has no treasury. Two things are stated
 * rather than smoothed over:
 *
 *  - `accumulatedFees` is what has been booked. Accrual since the vault's last
 *    operation is not in that number and lands there on the next one;
 *  - a transaction that the contract refused is reported as refused. The
 *    receipt's status is read: a mined transaction is not a successful one.
 */
export function VaultFeesPanel({
  vaultAddress,
  managementFeeBps,
  isOwner,
}: {
  vaultAddress: `0x${string}`;
  managementFeeBps: bigint;
  isOwner: boolean;
}) {
  const { address } = useAccount();
  const [recipient, setRecipient] = useState('');
  const notified = useRef<string | null>(null);
  const treasury = useTreasury();

  const { data: bookedRaw, refetch } = useReadContract({
    address: vaultAddress,
    abi: INSURANCE_VAULT_ABI,
    functionName: 'accumulatedFees',
  });
  const booked = typeof bookedRaw === 'bigint' ? bookedRaw : 0n;

  const { writeContract, data: hash, isPending, error } = useWriteContract();
  const { data: receipt } = useWaitForTransactionReceipt({ hash });
  const collected = receipt?.status === 'success';
  const refused = receipt?.status === 'reverted';

  useEffect(() => {
    if (!receipt || !hash || notified.current === hash) return;
    notified.current = hash;
    void refetch();
  }, [receipt, hash, refetch]);

  // Defaults to the treasury when one is named, else to the connected wallet,
  // so the common case needs no typing. It stays editable: what is collected by
  // hand is what could not reach the treasury, and may have to go elsewhere.
  const fallback = treasury.kind === 'named' ? treasury.address : address;
  const effectiveRecipient = (recipient || fallback || '') as `0x${string}`;
  const validRecipient = /^0x[0-9a-fA-F]{40}$/.test(effectiveRecipient);
  const feePct = (Number(managementFeeBps) / 100).toFixed(2);

  return (
    <div className="p-5 glass">
      <h3 className="text-sm font-semibold text-gray-900">Management fee</h3>
      <p className="mt-0.5 text-xs text-gray-500">
        {feePct}% a year on the assets of the vault, accrued continuously.
      </p>

      <p className="mt-3 text-xs leading-5 text-gray-600">{managementFeeNote(treasury)}</p>
      {treasury.kind === 'named' && (
        <p className="mt-1 text-xs text-gray-500">
          Treasury: <span className="font-mono">{shortenAddress(treasury.address)}</span>
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-baseline gap-2">
        <span className="font-mono-num text-2xl font-semibold text-gray-900">
          {formatUSDC(booked)}
        </span>
        <span className="text-xs text-gray-500">{heldFeesLabel(treasury)}</span>
      </div>
      <p className="mt-1 text-xs text-gray-400">
        Fees accrued since the vault&apos;s last operation are not counted here yet; they are booked
        on the next one.
      </p>

      {managementFeeBps === 0n && (
        <p className="mt-3 p-2 text-xs text-gray-600 glass-tile">
          This vault charges no management fee, so nothing will ever accrue.
        </p>
      )}

      {!isOwner ? (
        <p className="mt-3 p-3 text-xs leading-5 glass-note glass-note-warn">
          Collecting what is held here is governance&apos;s task (<code>OWNER_ROLE</code>): this
          wallet cannot. The fee belongs to the protocol, not to the Syndicate of the vault.
        </p>
      ) : (
        <div className="mt-4 space-y-3">
          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-gray-500">
              Collect to
            </label>
            <input
              value={recipient || fallback || ''}
              onChange={(e) => setRecipient(e.target.value)}
              placeholder="0x…"
              className="w-full rounded-lg border border-gray-200 px-3 py-2 font-mono text-xs focus:border-gray-400 focus:outline-none"
            />
            <p className="mt-1 text-xs text-gray-400">
              {treasury.kind === 'named'
                ? 'Defaults to the treasury.'
                : 'Defaults to the connected wallet.'}{' '}
              Only cash that backs no claim, no unearned premium and no line can be collected; the
              rest stays owed.
            </p>
          </div>

          {error && (
            <p className="p-2 text-xs glass-note glass-note-error">
              {error.message.slice(0, 180)}
            </p>
          )}

          <button
            type="button"
            disabled={isPending || booked === 0n || !validRecipient}
            onClick={() =>
              writeContract({
                address: vaultAddress,
                abi: INSURANCE_VAULT_ABI,
                functionName: 'claimFees',
                args: [effectiveRecipient],
              })
            }
            className="rounded-full px-5 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40"
            style={{ background: '#1B3A6B' }}
          >
            {isPending ? 'Confirm in wallet…' : booked === 0n ? 'Nothing to collect' : 'Collect what is held'}
          </button>

          {collected && <p className="text-xs font-medium text-emerald-700">Fees collected.</p>}
          {refused && (
            <p className="p-2 text-xs glass-note glass-note-error">
              The contract refused the transaction: nothing was collected. The vault may have no free
              cash, or be paused.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

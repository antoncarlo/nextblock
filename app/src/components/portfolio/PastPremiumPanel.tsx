'use client';

import { useEffect } from 'react';
import { useAccount, useReadContract, useReadContracts, useWriteContract } from 'wagmi';
import { PAST_PREMIUM_POOL_ABI } from '@/config/contracts';
import { usePastPremiumPool } from '@/hooks/usePremiumStanding';
import { useTxOutcome } from '@/hooks/useTxOutcome';
import { firstIdToRead, owedSetAsides } from '@/lib/premium/owed';
import { formatUSDC } from '@/lib/formatting';

/**
 * Premium for days already covered, owed to this wallet.
 *
 * When a cedant pays late, the part of the premium for days of cover already
 * gone is set aside in the PastPremiumPool for who held the vault's shares on
 * those days, whether or not they still hold them. It is paid in USDC straight
 * to the holder. A keeper starts the payments; this panel shows what is still
 * waiting and lets the holder start its own. What is owed is read from the
 * pool, never computed here.
 *
 * Renders nothing where the deployment has no pool, and nothing when nothing
 * is owed: an investor with no late premium has no use for an empty box.
 */
export function PastPremiumPanel() {
  const { address } = useAccount();
  const pool = usePastPremiumPool();

  const { data: countRaw, refetch: refetchCount } = useReadContract({
    address: pool,
    abi: PAST_PREMIUM_POOL_ABI,
    functionName: 'setAsideCount',
    query: { enabled: Boolean(pool) },
  });
  const count = typeof countRaw === 'bigint' ? countRaw : 0n;
  const first = firstIdToRead(count);
  const ids: bigint[] = [];
  for (let id = first; id < count; id++) ids.push(id);

  const { data: reads, refetch } = useReadContracts({
    contracts: ids.flatMap((id) => [
      { address: pool, abi: PAST_PREMIUM_POOL_ABI, functionName: 'getSetAside', args: [id] } as const,
      { address: pool, abi: PAST_PREMIUM_POOL_ABI, functionName: 'owedTo', args: [id, address] } as const,
    ]),
    allowFailure: true,
    query: { enabled: Boolean(pool) && Boolean(address) && ids.length > 0 },
  });
  const owed = owedSetAsides(
    first,
    reads?.map((r) => (r.status === 'success' ? r.result : undefined)),
  );

  const { writeContract, data: hash, isPending, error } = useWriteContract();
  const outcome = useTxOutcome(hash);

  useEffect(() => {
    if (!outcome.confirmed) return;
    void refetch();
    void refetchCount();
  }, [outcome.confirmed, refetch, refetchCount]);

  if (!pool || !address) return null;
  if (owed.length === 0 && !outcome.confirmed && !outcome.reverted) return null;

  const total = owed.reduce((sum, s) => sum + s.owed, 0n);
  const busy = isPending || outcome.pending;

  return (
    <section className="p-5 glass" aria-label="Premium for days already covered">
      <h3 className="text-sm font-semibold text-gray-900">Premium for days already covered</h3>
      <p className="mt-0.5 max-w-2xl text-xs leading-5 text-gray-500">
        A premium paid late belongs to who held the shares on the days it pays for. Your part is
        paid in USDC to this wallet. Payments are started automatically; you can also start yours
        here.
      </p>

      {owed.length > 0 && (
        <>
          <p className="mt-3 text-xs text-gray-600">
            Waiting for you: <strong className="font-mono-num text-gray-900">{formatUSDC(total)}</strong>
          </p>
          <ul className="mt-2 space-y-2">
            {owed.map((s) => (
              <li key={s.id.toString()} className="flex items-center justify-between gap-3 p-3 text-xs glass-tile">
                <span className="text-gray-600">
                  Portfolio #{s.portfolioId.toString()} · cover from {formatDay(s.from)} to {formatDay(s.to)}
                </span>
                <span className="flex items-center gap-3">
                  <strong className="font-mono-num text-gray-900">{formatUSDC(s.owed)}</strong>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      writeContract({
                        address: pool,
                        abi: PAST_PREMIUM_POOL_ABI,
                        functionName: 'pay',
                        args: [s.id, address],
                      })
                    }
                    className="glass-btn glass-btn-secondary glass-btn-sm disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {busy ? 'Paying…' : 'Receive'}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {outcome.confirmed && (
        <p className="mt-3 text-xs font-medium text-emerald-700" role="status">
          Paid to your wallet.
        </p>
      )}
      {outcome.reverted && (
        <p className="mt-3 p-2 text-xs glass-note glass-note-error" role="status">
          The contract refused the transaction: nothing was paid.
        </p>
      )}
      {error && <p className="mt-3 p-2 text-xs glass-note glass-note-error">{error.message.slice(0, 180)}</p>}
    </section>
  );
}

function formatDay(seconds: bigint): string {
  return new Date(Number(seconds) * 1000).toISOString().slice(0, 10);
}

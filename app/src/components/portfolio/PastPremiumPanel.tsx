'use client';

import { useEffect } from 'react';
import { useAccount, useReadContract, useReadContracts, useWriteContract } from 'wagmi';
import { PAST_PREMIUM_POOL_ABI } from '@/config/contracts';
import { usePastPremiumPool } from '@/hooks/usePremiumStanding';
import { useTxOutcome } from '@/hooks/useTxOutcome';
import { firstIdToRead, owedSetAsides } from '@/lib/premium/owed';
import { formatUSDC } from '@/lib/formatting';
import { formatDay } from '@/lib/nb/format';
import { plainTxError } from '@/lib/nb/tx';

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
    <section className="nb-card" aria-labelledby="late-premium">
      <h2 id="late-premium" className="nb-h2 nb-h2--side">
        Late premium owed to you
      </h2>
      <p className="nb-sheet__note" style={{ marginTop: 8 }}>
        A premium paid late belongs to whoever held the shares on the days it covers. Your part is paid in USDC to this wallet.
      </p>

      {owed.length > 0 && (
        <ul className="nb-exits" style={{ marginTop: 16 }}>
          {owed.map((s) => (
            <li key={s.id.toString()}>
              <div>
                <strong className="nb-num">{s.owed < 10_000n ? 'Less than $0.01' : formatUSDC(s.owed)}</strong>
                <p className="nb-hint nb-num">
                  Cover from {formatDay(s.from)} to {formatDay(s.to)}
                </p>
              </div>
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
                className="nb-btn nb-btn--secondary nb-btn--sm"
              >
                {busy ? 'Paying' : 'Receive'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {owed.length > 1 && (
        <p className="nb-hint nb-num" style={{ marginTop: 12 }}>
          Waiting for you in total: {formatUSDC(total)}
        </p>
      )}

      {outcome.confirmed && (
        <p className="nb-notice" role="status" style={{ marginTop: 16 }}>
          Paid to your wallet.
        </p>
      )}
      {outcome.reverted && (
        <p className="nb-notice nb-notice--danger" role="status" style={{ marginTop: 16 }}>
          The payment was refused on chain. Nothing was paid.
        </p>
      )}
      {error && (
        <p className="nb-notice nb-notice--danger" role="alert" style={{ marginTop: 16 }}>
          {plainTxError(error.message, 'Nothing was paid.')}
        </p>
      )}
    </section>
  );
}

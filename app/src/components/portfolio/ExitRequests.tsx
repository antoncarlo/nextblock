'use client';

import Link from 'next/link';
import { useAccount, useChainId } from 'wagmi';
import { encodeFunctionData, type Abi } from 'viem';
import { Empty, LoadError, Status } from '@/components/nb/ui';
import { SequenceProgress } from '@/components/portfolio/SheetParts';
import { getRedemptionQueueAddress, REDEMPTION_CHAIN_ID, REDEMPTION_QUEUE_ABI } from '@/config/redemption';
import { useExitQueues, type ExitQueueRow } from '@/hooks/useExitQueues';
import { useRedemptionQueue } from '@/hooks/useRedemptionQueue';
import { useTxSequence } from '@/hooks/useTxSequence';
import { formatDay, formatDollars } from '@/lib/nb/format';

const ERROR_ABIS: readonly Abi[] = [REDEMPTION_QUEUE_ABI as Abi];

const REASONS: Readonly<Record<string, string>> = {
  RQ__AlreadyClaimed: 'This exit was collected already.',
  RQ__NothingToClaim: 'There is nothing to collect here.',
  RQ__Blocked: 'This wallet cannot collect for now. What is owed stays in the queue.',
};

const productHref = (r: ExitQueueRow) => (r.kind === 'strategy' ? '/app/strategy/' + r.product : '/app/vault/' + r.product);

/**
 * The wallet's exits that wait for a settlement or for collection, across every vault and
 * strategy. A settled exit is collected here.
 */
export function ExitRequests({ hideWhenEmpty, onCollected }: { hideWhenEmpty?: boolean; onCollected?: () => void }) {
  const { address } = useAccount();
  const chainId = useChainId();
  const { rows, isLoading, failed } = useExitQueues(address);
  const main = useRedemptionQueue(getRedemptionQueueAddress());
  const seq = useTxSequence(REDEMPTION_CHAIN_ID, ERROR_ABIS);

  const queued = rows.filter((r) => r.state === 'queued' && r.maturesAt > 0);
  const next = queued.length > 0 ? Math.min(...queued.map((r) => r.maturesAt)) : main.available && main.currentEpochMaturesAt > 0 ? main.currentEpochMaturesAt : null;

  if (hideWhenEmpty && !failed && rows.length === 0) return null;

  const collect = async (r: ExitQueueRow) => {
    if (r.epochId === null) return;
    const done = await seq.run([{ label: 'Collect', to: r.queue, data: encodeFunctionData({ abi: REDEMPTION_QUEUE_ABI, functionName: 'claim', args: [r.epochId] }) }]);
    if (done) onCollected?.();
  };

  return (
    <section className="nb-card" aria-labelledby="exit-requests">
      <div className="nb-card__head nb-card__head--wrap">
        <h2 id="exit-requests" className="nb-h2">
          Exit requests
        </h2>
        {next !== null && <span className="nb-hint nb-num">Next settlement {formatDay(next)}</span>}
      </div>

      {failed ? (
        <LoadError />
      ) : isLoading ? (
        <span className="nb-skel" style={{ height: 56 }} aria-hidden="true" />
      ) : rows.length === 0 ? (
        <Empty title="No open request" />
      ) : (
        <ul className="nb-exits">
          {rows.map((r) => (
            <li key={r.queue}>
              <div>
                <Link href={productHref(r)} className="nb-exits__name">
                  {r.name ?? (r.kind === 'strategy' ? 'Strategy' : 'Vault')}
                </Link>
                <p className="nb-hint nb-num">
                  {r.state === 'claimable'
                    ? r.returnedShares > 0n
                      ? 'Settled in part. The rest comes back as shares.'
                      : 'Settled'
                    : r.paused
                      ? 'The queue is paused'
                      : r.maturesAt > 0
                        ? 'Settles ' + formatDay(r.maturesAt)
                        : 'Waiting for settlement'}
                </p>
              </div>
              <div className="nb-exits__end">
                <strong className="nb-num">{r.state === 'claimable' ? formatDollars(r.claimableAssets) : r.value === null ? 'Not read' : formatDollars(r.value)}</strong>
                {r.state === 'claimable' ? (
                  <button type="button" className="nb-btn nb-btn--primary nb-btn--sm" disabled={seq.status === 'running' || chainId !== REDEMPTION_CHAIN_ID} onClick={() => void collect(r)}>
                    Collect
                  </button>
                ) : (
                  <Status tone="neutral">Queued</Status>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <SequenceProgress seq={seq} chainId={chainId} reasons={REASONS} nothing="Nothing was collected." />
    </section>
  );
}

'use client';

import { Panel, TxNote } from '@/components/strategy/StrategyUi';
import { STRATEGY_VAULT_ABI } from '@/config/contracts';
import { TREATY_DESK, useTreaties } from '@/hooks/useTreaties';
import { useStrategyWrite, type HeldPosition } from '@/hooks/useStrategies';
import { formatUSDC, shortenAddress } from '@/lib/formatting';
import { formatDay } from '@/lib/nb/format';
import { TREATY_STATUS_LABEL } from '@/lib/treaty/figures';

type Addr = `0x${string}`;

/** The treaties the strategy backs and what the Syndicate can do on each. */
export function StrategyTreaties({ strategy, positions, isSyndicate, onDone }: { strategy: Addr; positions: HeldPosition[]; isSyndicate: boolean; onDone: () => void }) {
  const { rows, refetch } = useTreaties(undefined, strategy);
  const act = useStrategyWrite();
  if (!TREATY_DESK) return null;
  const held = new Map(positions.map((p) => [p.vault.toLowerCase(), p]));
  // One row per vault held: the raise when there is one, else its latest treaty.
  const mine = rows.filter((r) => held.has(r.vault.toLowerCase()));
  const latest = mine.filter((r, i) => mine.findIndex((x) => x.vault === r.vault) === i);
  const owed = mine.filter((r) => r.leftOut > 0n || (r.status === 'failed' && r.committed > 0n));
  if (latest.length === 0) return null;
  const busy = act.isPending || act.pending;
  const done = () => {
    refetch();
    onDone();
  };
  return (
    <Panel title="Treaties the strategy backs">
      <div className="nb-stack nb-stack--tight">
        {latest.map((r) => {
          const p = held.get(r.vault.toLowerCase())!;
          const shares = p.shares ?? 0n;
          return (
            <div key={r.vault} className="nb-divided">
              <p className="text-sm">
                <strong>{p.name ?? shortenAddress(r.vault)}</strong>, {TREATY_STATUS_LABEL[r.status].toLowerCase()}, cover {formatDay(r.inception)} to {formatDay(r.expiry)}
              </p>
              {r.status === 'raising' && r.previous > 0n && shares > r.staying && (
                <button
                  type="button"
                  className="nb-btn nb-btn--secondary nb-btn--sm mt-2"
                  disabled={!isSyndicate || busy}
                  onClick={() => act.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: 'stayInTreaty', args: [r.vault, shares] }, { onSuccess: done })}
                >
                  Stay for the new year
                </button>
              )}
              {r.status === 'closed' && shares > 0n && !p.requestOpen && (
                <button
                  type="button"
                  className="nb-btn nb-btn--secondary nb-btn--sm mt-2"
                  disabled={busy}
                  onClick={() => act.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: 'recallTreaty', args: [r.vault] }, { onSuccess: done })}
                >
                  Bring the capital back
                </button>
              )}
            </div>
          );
        })}
        {owed.map((r) => (
          <div key={`owed-${r.id.toString()}`} className="nb-divided">
            <p className="text-sm">
              {formatUSDC(r.committed + r.leftOut)} waits to come back from a raise that did not take it.
            </p>
            <button
              type="button"
              className="nb-btn nb-btn--secondary nb-btn--sm mt-2"
              disabled={busy}
              onClick={() => act.writeContract({ address: strategy, abi: STRATEGY_VAULT_ABI, functionName: 'claimTreatyRefund', args: [r.id] }, { onSuccess: done })}
            >
              Return it to the strategy
            </button>
          </div>
        ))}
      </div>
      <TxNote pending={act.pending} confirmed={act.confirmed} reverted={act.reverted} error={act.error ?? null} done="Done, and recorded on chain." />
    </Panel>
  );
}

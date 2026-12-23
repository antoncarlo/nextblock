'use client';

import { useState } from 'react';
import { erc20Abi } from 'viem';
import { AmountInput } from '@/components/deposit/AmountInput';
import { Bar, Status } from '@/components/nb/ui';
import { Facts, TxNote } from '@/components/strategy/StrategyUi';
import { INSURANCE_VAULT_ABI, TREATY_DESK_ABI } from '@/config/contracts';
import { NEXTBLOCK_ADDRESSES } from '@/config/generated/addressBook';
import { TREATY_DESK, useTreatyWallet, type TreatyRow } from '@/hooks/useTreaties';
import { useStrategyWrite } from '@/hooks/useStrategies';
import { useReadContract } from 'wagmi';
import { formatUSDC, formatUSDCCompact, parseUSDC } from '@/lib/formatting';
import { formatDay } from '@/lib/nb/format';
import { TREATY_STATUS_LABEL, lastRenewalRequest, raisedBps, smallestCommitment } from '@/lib/treaty/figures';

type Addr = `0x${string}`;

/**
 * The treaties of a vault: the capital being collected, the cover that runs, the renewal.
 * Shown only where the desk is deployed and the vault has a treaty.
 */
export function TreatyPanel({ vault, user, now, rows, refetch }: { vault: Addr; user: Addr | undefined; now: number; rows: TreatyRow[]; refetch: () => void }) {
  const wallet = useTreatyWallet(vault, user);
  const act = useStrategyWrite();
  const approve = useStrategyWrite();
  const [amount, setAmount] = useState('');
  const done = () => {
    refetch();
    wallet.refetch();
  };
  const raising = rows.find((r) => r.status === 'raising');
  const running = rows.find((r) => r.status === 'active');
  const shown = raising ?? running;
  // What may be taken back: a raise that did not reach its amount, or a place given up.
  const refunds = rows.filter((r) => r.leftOut > 0n || (r.status === 'failed' && r.committed > 0n));
  if (!TREATY_DESK || (!shown && refunds.length === 0)) return null;
  const desk = TREATY_DESK;

  const assets = amount ? parseUSDC(amount) : 0n;
  const required = raising?.required ?? null;
  const missing = raising?.missing ?? null;
  const least = required !== null && missing !== null ? smallestCommitment(required, missing) : 0n;
  const most = missing !== null && missing < wallet.usdc ? missing : wallet.usdc;
  const needsApproval = wallet.allowance < assets;
  const lastDay = running && wallet.notice !== null ? lastRenewalRequest(running.expiry, wallet.notice) : null;
  const busy = act.isPending || act.pending || approve.isPending || approve.pending;

  return (
    <section className="nb-card" aria-labelledby="treaty-title">
      <div className="nb-card__head nb-card__head--wrap">
        <h2 id="treaty-title" className="nb-h2">
          {raising ? (raising.previous > 0n ? 'Capital for the new year' : 'Capital for the treaty') : 'The treaty'}
        </h2>
        {shown && <Status tone={shown.status === 'active' ? 'positive' : 'neutral'}>{TREATY_STATUS_LABEL[shown.status]}</Status>}
      </div>

      {raising && (
        <>
          {required !== null && missing !== null && (
            <>
              <Bar value={raisedBps(required, missing) / 100} />
              <p className="mt-2 text-sm">
                <strong>{formatUSDCCompact(required - missing)}</strong> of {formatUSDCCompact(required)} collected
              </p>
            </>
          )}
          <Facts
            rows={[
              { label: 'Collected until', value: formatDay(raising.deadline) },
              { label: 'Cover', value: `${formatDay(raising.inception)} to ${formatDay(raising.expiry)}` },
              ...(raising.committed > 0n ? [{ label: 'You put in', value: formatUSDC(raising.committed) }] : []),
            ]}
          />
          <p className="mt-3 text-[13px] text-gray-600">
            The cover starts only when the whole amount is there. If it is not reached by the date, everyone takes back what they put
            in. Once the cover starts, the capital stays until the treaty is closed and its claims are settled.
          </p>
          {user && missing !== null && missing > 0n && (
            <>
              <div className="mt-4">
                <AmountInput value={amount} onChange={setAmount} maxAmount={most} maxLabel={`From ${formatUSDC(least)}`} />
              </div>
              <button
                type="button"
                className="nb-btn nb-btn--primary nb-btn--block mt-3"
                disabled={assets < least || assets === 0n || assets > most || busy}
                onClick={() =>
                  needsApproval
                    ? approve.writeContract({ address: NEXTBLOCK_ADDRESSES.usdc as Addr, abi: erc20Abi, functionName: 'approve', args: [desk, assets] }, { onSuccess: done })
                    : act.writeContract({ address: desk, abi: TREATY_DESK_ABI, functionName: 'commit', args: [vault, assets] }, { onSuccess: done })
                }
              >
                {needsApproval && assets > 0n ? 'Approve USDC' : 'Take part'}
              </button>
              <TxNote pending={approve.pending} confirmed={approve.confirmed && !act.hash} reverted={approve.reverted} error={approve.error ?? null} done="USDC approved. Now take part." />
            </>
          )}
          {user && raising.previous > 0n && wallet.shares > 0n && (
            <Stay vault={vault} desk={desk} shares={wallet.shares} staying={raising.staying} busy={busy} write={act.writeContract} onDone={done} />
          )}
        </>
      )}

      {!raising && running && (
        <Facts
          rows={[
            { label: 'Cover', value: `${formatDay(running.inception)} to ${formatDay(running.expiry)}` },
            { label: 'Line of the vault', value: formatUSDCCompact(running.target) },
            { label: 'Renewal', value: running.renewalAsked ? 'Asked by the Reinsurer' : 'Not asked' },
          ]}
        />
      )}

      {running && wallet.isCompany && !running.renewalAsked && lastDay !== null && (
        <div className="nb-divided">
          {now > 0 && BigInt(now) <= lastDay ? (
            <>
              <p className="text-[13px] text-gray-600">Ask by {formatDay(lastDay)} to renew this cover for another year.</p>
              <button
                type="button"
                className="nb-btn nb-btn--secondary nb-btn--sm mt-2"
                disabled={busy}
                onClick={() => act.writeContract({ address: desk, abi: TREATY_DESK_ABI, functionName: 'requestRenewal', args: [vault] }, { onSuccess: done })}
              >
                Ask to renew
              </button>
            </>
          ) : (
            <p className="text-[13px] text-gray-600">The date to ask for a renewal was {formatDay(lastDay)}.</p>
          )}
        </div>
      )}

      {refunds.map((r) => (
        <div key={r.id.toString()} className="nb-divided">
          <p className="text-sm">
            {r.status === 'failed'
              ? `The amount was not reached. ${formatUSDC(r.committed + r.leftOut)} is yours to take back.`
              : `Your wallet can no longer hold these shares. ${formatUSDC(r.leftOut)} is yours to take back.`}
          </p>
          <button
            type="button"
            className="nb-btn nb-btn--primary nb-btn--sm mt-2"
            disabled={busy}
            onClick={() => act.writeContract({ address: desk, abi: TREATY_DESK_ABI, functionName: 'refund', args: [r.id] }, { onSuccess: done })}
          >
            Take back my USDC
          </button>
        </div>
      ))}
      <TxNote pending={act.pending} confirmed={act.confirmed} reverted={act.reverted} error={act.error ?? null} done="Done, and recorded on chain." />
    </section>
  );
}

function Stay({
  vault,
  desk,
  shares,
  staying,
  busy,
  write,
  onDone,
}: {
  vault: Addr;
  desk: Addr;
  shares: bigint;
  staying: bigint;
  busy: boolean;
  write: ReturnType<typeof useStrategyWrite>['writeContract'];
  onDone: () => void;
}) {
  const worth = useReadContract({ address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'convertToAssets', args: [staying > 0n ? staying : shares] });
  const value = worth.data === undefined ? 'Your position' : formatUSDC(worth.data as bigint);
  return (
    <div className="nb-divided">
      <p className="text-sm">
        {staying > 0n
          ? `${value} of yours stays for the new year.`
          : `${value} is yours in this vault. Confirm to stay for the new year. If you do nothing it is freed once the treaty is closed.`}
      </p>
      {staying < shares && (
        <button
          type="button"
          className="nb-btn nb-btn--secondary nb-btn--sm mt-2"
          disabled={busy}
          onClick={() => write({ address: desk, abi: TREATY_DESK_ABI, functionName: 'stay', args: [vault, shares] }, { onSuccess: onDone })}
        >
          Stay with the whole position
        </button>
      )}
    </div>
  );
}

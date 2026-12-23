'use client';

import { useState } from 'react';
import { erc20Abi } from 'viem';
import { AmountInput } from '@/components/deposit/AmountInput';
import { Facts, Panel, TxNote } from '@/components/strategy/StrategyUi';
import { OriginChip } from '@/components/ui/OriginChip';
import { CAPITAL_TERMS_ABI } from '@/config/contracts';
import { NEXTBLOCK_ADDRESSES } from '@/config/generated/addressBook';
import { useCapitalTerms, type TermsPosition } from '@/hooks/useTreaties';
import { useStrategyWrite } from '@/hooks/useStrategies';
import { formatUSDC, parseUSDC } from '@/lib/formatting';
import { formatDay } from '@/lib/nb/format';
import { COVER_TERM, positionState, termName, weightText } from '@/lib/treaty/figures';

type Addr = `0x${string}`;

/** Enter a strategy on a term, and what the wallet has on its terms. */
export function TermsPanel({ strategy, terms, user }: { strategy: Addr; terms: Addr; user: Addr }) {
  const t = useCapitalTerms(strategy, terms, user);
  const [term, setTerm] = useState(0);
  const [amount, setAmount] = useState('');
  const approve = useStrategyWrite();
  const deposit = useStrategyWrite();
  const assets = amount ? parseUSDC(amount) : 0n;
  const most = t.room < t.usdc ? t.room : t.usdc;
  const needsApproval = t.allowance < assets;
  const chosen = t.options[term];
  const waitDays = t.maxWait === null ? null : Math.round(Number(t.maxWait) / 86_400);

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Panel title="Choose how long your capital stays" aside={<OriginChip origin="ON-CHAIN" />}>
        <fieldset className="nb-terms">
          <legend className="nb-sr">Term</legend>
          {t.options.map((o) => (
            <label key={o.term} className="nb-term">
              <input type="radio" name="term" value={o.term} checked={term === o.term} onChange={() => setTerm(o.term)} />
              <span>{o.duration === null ? 'Not read' : termName(o.duration)}</span>
              <span className="nb-term__weight">{o.weight === null ? 'Not read' : `Weight ${weightText(o.weight)}`}</span>
            </label>
          ))}
        </fieldset>
        <p className="mt-3 text-[13px] text-gray-600">
          The premium that comes in is divided by amount and by weight, so a longer term takes a larger part of it. A weight is
          not a yield and nothing is promised. A loss is shared by amount, whatever the term.
        </p>
        <div className="mt-4">
          <AmountInput value={amount} onChange={setAmount} maxAmount={most} maxLabel="Open to you" />
        </div>
        <p className="mt-2 text-[13px] text-gray-600">
          {term === 0
            ? 'You can leave at any time, out of the cash the strategy has.'
            : term === COVER_TERM
              ? `Your term starts with the cover, not with the deposit. Until then your capital waits at the lowest weight${waitDays === null ? '.' : `, and after ${waitDays} days without a cover you can take it back.`}`
              : `Your capital stays ${chosen?.duration == null ? 'for the term' : termName(chosen.duration)} from today.`}{' '}
          While a claim awaits a decision nobody leaves.
        </p>
        <button
          type="button"
          className="nb-btn nb-btn--primary nb-btn--block mt-3"
          disabled={assets === 0n || assets > most || approve.isPending || approve.pending || deposit.isPending || deposit.pending}
          onClick={() =>
            needsApproval
              ? approve.writeContract({ address: NEXTBLOCK_ADDRESSES.usdc as Addr, abi: erc20Abi, functionName: 'approve', args: [terms, assets] }, { onSuccess: t.refetch })
              : deposit.writeContract({ address: terms, abi: CAPITAL_TERMS_ABI, functionName: 'deposit', args: [assets, term] }, { onSuccess: t.refetch })
          }
        >
          {needsApproval && assets > 0n ? 'Approve USDC' : 'Deposit'}
        </button>
        {!t.isLoading && t.room === 0n && <p className="mt-2 text-[13px] text-gray-600">The strategy takes no deposit now.</p>}
        <TxNote pending={approve.pending} confirmed={approve.confirmed && needsApproval === false && !deposit.hash} reverted={approve.reverted} error={approve.error ?? null} done="USDC approved. Now deposit." />
        <TxNote pending={deposit.pending} confirmed={deposit.confirmed} reverted={deposit.reverted} error={deposit.error ?? null} done="Deposited. Your position is in the list." />
      </Panel>

      <Panel title="Your positions" aside={<OriginChip origin="ON-CHAIN" />}>
        {t.isLoading ? (
          <span className="nb-skel" style={{ height: 80 }} aria-hidden="true" />
        ) : (
          <>
            {t.positions.length === 0 && t.unread === 0 && <p className="text-sm text-gray-600">You have no position in this strategy.</p>}
            {t.unread > 0 && (
              <p className="nb-notice" role="status">
                {t.unread === 1 ? 'One position could not be read.' : `${t.unread} positions could not be read.`} Try again in a moment.
              </p>
            )}
            <div className="nb-stack nb-stack--tight">
              {t.positions.map((p) => (
                <Position key={p.id.toString()} p={p} terms={terms} cash={t.cash} options={t.options} onDone={t.refetch} />
              ))}
            </div>
          </>
        )}
      </Panel>
    </div>
  );
}

function Position({
  p,
  terms,
  cash,
  options,
  onDone,
}: {
  p: TermsPosition;
  terms: Addr;
  cash: bigint;
  options: { term: number; duration: bigint | null; weight: bigint | null }[];
  onDone: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [next, setNext] = useState(1);
  const act = useStrategyWrite();
  const state = positionState(p.unlock, p.waiting);
  const assets = amount ? parseUSDC(amount) : 0n;
  const most = p.worth < cash ? p.worth : cash;
  const busy = act.isPending || act.pending;
  return (
    <section className="nb-divided" aria-label={`Position ${p.id.toString()}`}>
      <Facts
        rows={[
          { label: 'Worth now', value: formatUSDC(p.worth) },
          {
            label: state === 'waiting' ? 'Waits for its cover, free from' : 'Can leave from',
            value: state === 'open' ? 'Now' : formatDay(p.unlock),
          },
          ...(state === 'open' ? [] : [{ label: 'At the end of the term', value: p.renew ? 'Goes on for another one' : 'Becomes free' }]),
        ]}
      />
      {state === 'open' ? (
        <>
          <div className="mt-3">
            <AmountInput value={amount} onChange={setAmount} maxAmount={most} maxLabel="Can leave now" />
          </div>
          <button
            type="button"
            className="nb-btn nb-btn--secondary nb-btn--sm mt-2"
            disabled={assets === 0n || assets > most || busy}
            onClick={() => act.writeContract({ address: terms, abi: CAPITAL_TERMS_ABI, functionName: 'withdraw', args: [p.id, assets] }, { onSuccess: onDone })}
          >
            Withdraw
          </button>
          <div className="mt-4 flex flex-wrap items-end gap-2">
            <label className="text-sm">
              <span className="nb-label mb-1 block">New term</span>
              <select className="nb-input" value={next} onChange={(ev) => setNext(Number(ev.target.value))}>
                {options.slice(1).map((o) => (
                  <option key={o.term} value={o.term}>
                    {o.duration === null ? 'Not read' : termName(o.duration)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="nb-btn nb-btn--secondary nb-btn--sm"
              disabled={busy}
              onClick={() => act.writeContract({ address: terms, abi: CAPITAL_TERMS_ABI, functionName: 'relock', args: [p.id, next] }, { onSuccess: onDone })}
            >
              Give it this term
            </button>
          </div>
        </>
      ) : (
        <button
          type="button"
          className="nb-btn nb-btn--secondary nb-btn--sm mt-3"
          disabled={busy}
          onClick={() => act.writeContract({ address: terms, abi: CAPITAL_TERMS_ABI, functionName: 'setRenewal', args: [p.id, !p.renew] }, { onSuccess: onDone })}
        >
          {p.renew ? 'Leave at the end of the term' : 'Go on for another term'}
        </button>
      )}
      <TxNote pending={act.pending} confirmed={act.confirmed} reverted={act.reverted} error={act.error ?? null} done="Done, and recorded on chain." />
    </section>
  );
}

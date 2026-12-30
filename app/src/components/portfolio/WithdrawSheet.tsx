'use client';

import { useId, useState } from 'react';
import { useAccount, useChainId, useReadContract, useReadContracts } from 'wagmi';
import { encodeFunctionData, erc20Abi, type Abi } from 'viem';
import { NbDialog } from '@/components/nb/Dialog';
import { Bar } from '@/components/nb/ui';
import { useExitHold } from '@/components/deposit/ExitHoldNotice';
import { AmountField, SequenceProgress, SheetHead, usdcText } from '@/components/portfolio/SheetParts';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { REDEMPTION_CHAIN_ID, REDEMPTION_QUEUE_ABI } from '@/config/redemption';
import { useRedemptionQueue } from '@/hooks/useRedemptionQueue';
import { useTxSequence, type SequenceCall } from '@/hooks/useTxSequence';
import type { LpPosition } from '@/hooks/useLpPositions';
import { exitPlan, partValue, queueCadence } from '@/lib/portfolio/sheets';
import { formatDay, formatDollars, formatShare } from '@/lib/nb/format';
import { parseUSDC } from '@/lib/formatting';

const ERROR_ABIS: readonly Abi[] = [REDEMPTION_QUEUE_ABI as Abi, INSURANCE_VAULT_ABI as Abi];

const REASONS: Readonly<Record<string, string>> = {
  RQ__ClaimFirst: 'Collect your settled exit first. One request is open at a time.',
  RQ__QueuePaused: 'The exit queue is paused. Nothing was queued.',
  RQ__NotBound: 'The exit queue of this vault is not open yet. Nothing was queued.',
  RQ__Blocked: 'This wallet cannot use the exit queue for now. Nothing was queued.',
  ERC4626ExceededMaxRedeem: 'The vault cannot pay that much now. Nothing was withdrawn.',
};

export interface WithdrawTarget {
  position: LpPosition;
  /** the vault's free cash and capital, when the Market read them */
  free: bigint | null;
  tvl: bigint | null;
}

/**
 * Withdraw from one position. What the vault's free cash allows is paid at once; the rest
 * joins the exit queue of that vault. The split is said before anything is signed.
 */
export function WithdrawSheet({ target, onClose, onDone }: { target: WithdrawTarget | null; onClose: () => void; onDone: () => void }) {
  const titleId = useId();
  return (
    <NbDialog open={target !== null} onClose={onClose} variant="sheet" labelledBy={titleId}>
      {target && <WithdrawBody key={target.position.address} titleId={titleId} target={target} onClose={onClose} onDone={onDone} />}
    </NbDialog>
  );
}

function WithdrawBody({ titleId, target, onClose, onDone }: { titleId: string; target: WithdrawTarget; onClose: () => void; onDone: () => void }) {
  const { position, free, tvl } = target;
  const vault = position.address;
  const { address } = useAccount();
  const chainId = useChainId();
  const [text, setText] = useState('');
  const [all, setAll] = useState(false);

  const hold = useExitHold(vault);
  const queueAddress = hold.servedFirst;
  const q = useRedemptionQueue(queueAddress);
  const queueIsThisVault = Boolean(queueAddress) && q.available && q.vault?.toLowerCase() === vault.toLowerCase();
  const hasQueue = queueIsThisVault && !q.paused;

  // What the wallet holds here and what the vault pays at once, read from the vault when the
  // sheet opens and again before anything is signed. Until then, what the page had.
  const live = useReadContracts({
    allowFailure: false,
    contracts: [
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'balanceOf', args: [address ?? vault] },
      { address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'maxRedeem', args: [address ?? vault] },
    ],
    query: { enabled: Boolean(address), staleTime: 0 },
  });
  const held = live.data?.[0] ?? position.shares;
  const payable = live.data?.[1] ?? position.instantRedeemable;
  const [checking, setChecking] = useState(false);
  const [changed, setChanged] = useState<string | null>(null);

  const amount = parseUSDC(text);
  const converted = useReadContract({
    address: vault,
    abi: INSURANCE_VAULT_ABI,
    functionName: 'convertToShares',
    args: [amount],
    query: { enabled: amount > 0n && !all },
  });
  const overValue = !all && amount > position.valueUsdc;
  const asked = all ? held : overValue ? 0n : typeof converted.data === 'bigint' ? (converted.data > held ? held : converted.data) : 0n;
  const plan = exitPlan(asked, held, payable, hasQueue);
  // What is said in dollars follows the amount typed; the split follows the shares.
  const total = all ? position.valueUsdc : overValue ? 0n : amount;
  const nowValue = partValue(plan.now, asked, total);
  const queuedValue = plan.queued > 0n ? total - nowValue : 0n;

  const allowanceRead = useReadContract({
    address: vault,
    abi: INSURANCE_VAULT_ABI,
    functionName: 'allowance',
    args: address && queueAddress ? [address, queueAddress] : undefined,
    query: { enabled: Boolean(address && queueAddress) },
  });
  const allowance = typeof allowanceRead.data === 'bigint' ? allowanceRead.data : 0n;

  const seq = useTxSequence(REDEMPTION_CHAIN_ID, ERROR_ABIS);
  const started = seq.status !== 'idle';
  const wrongChain = chainId !== REDEMPTION_CHAIN_ID;
  const collectFirst = plan.queued > 0n && q.mustClaimFirst;
  const blocked = hold.held || wrongChain || collectFirst || plan.stranded > 0n || overValue;
  const reading = amount > 0n && !all && !overValue && converted.isLoading;

  const start = async () => {
    if (!address || asked <= 0n || blocked || checking) return;
    setChecking(true);
    setChanged(null);
    const now = await live.refetch().finally(() => setChecking(false));
    if (now.isError || !now.data) {
      setChanged('The vault did not answer. Nothing was sent. Try again in a moment.');
      return;
    }
    // What is signed is the split of this moment. The free cash moves by a hair at every block;
    // when it moved by more, the new split is shown before it is signed.
    const again = exitPlan(asked, now.data[0], now.data[1], hasQueue);
    const moved = again.now > plan.now ? again.now - plan.now : plan.now - again.now;
    if (again.over || again.stranded > 0n || moved * 200n > asked) {
      setChanged('The free cash of the vault has changed. Check the amounts, then confirm again.');
      return;
    }
    const calls: SequenceCall[] = [];
    if (again.now > 0n) {
      calls.push({
        label: 'Withdraw from free cash',
        to: vault,
        data: encodeFunctionData({ abi: INSURANCE_VAULT_ABI, functionName: 'redeem', args: [again.now, address, address] }),
      });
    }
    if (again.queued > 0n && queueAddress) {
      if (allowance < again.queued) {
        calls.push({
          label: 'Allow the queue to hold your shares',
          to: vault,
          data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [queueAddress, again.queued] }),
        });
      }
      calls.push({
        label: 'Join the exit queue',
        to: queueAddress,
        data: encodeFunctionData({ abi: REDEMPTION_QUEUE_ABI, functionName: 'requestRedemption', args: [again.queued] }),
      });
    }
    await seq.run(calls);
    onDone();
  };

  const freeShare = free !== null && tvl !== null && tvl > 0n ? Number((free * 10_000n) / tvl) / 10_000 : null;
  const cadence = queueCadence(q.epochDurationSec);
  const shownAmount = total;

  return (
    <>
      <SheetHead titleId={titleId} title={seq.status === 'done' ? 'Withdrawal sent' : 'Withdraw'} vault={position.name} onClose={onClose} />

      {!started ? (
        <>
          <AmountField
            label="Amount"
            hint={'Your position: ' + formatDollars(position.valueUsdc)}
            value={text}
            onChange={(next) => {
              setAll(false);
              setText(next);
            }}
            onMax={() => {
              setAll(true);
              setText((Number(position.valueUsdc) / 1e6).toString());
            }}
            error={overValue ? 'More than your position.' : null}
          />

          <dl className="nb-rows nb-sheet__rows">
            <div>
              <dt>Paid now, from free cash</dt>
              <dd>{formatDollars(nowValue)}</dd>
            </div>
            {queueIsThisVault && (
              <>
                <div>
                  <dt>Joins the {cadence} queue</dt>
                  <dd>{formatDollars(queuedValue)}</dd>
                </div>
                {q.currentEpochMaturesAt > 0 && (
                  <div>
                    <dt>Next settlement</dt>
                    <dd>{formatDay(q.currentEpochMaturesAt)}</dd>
                  </div>
                )}
              </>
            )}
            <div>
              <dt>Position after</dt>
              <dd>{formatDollars(position.valueUsdc - total)}</dd>
            </div>
          </dl>

          {freeShare !== null && (
            <div className="nb-sheet__meter">
              <p>
                <span>Vault exit liquidity</span>
                <strong>{formatShare(freeShare)} free</strong>
              </p>
              <Bar value={freeShare * 100} thin />
            </div>
          )}

          {hold.held ? (
            <p className="nb-notice nb-sheet__gap" role="status">
              {hold.paused
                ? 'This vault is paused. Nothing moves in or out for now.'
                : 'Exits are paused while a claim is open' + (hold.holdUntil > 0n ? ', until ' + formatDay(hold.holdUntil) + ' at the latest.' : '.')}
            </p>
          ) : wrongChain ? (
            <p className="nb-notice nb-sheet__gap" role="status">
              Your wallet is on another network. Switch to Base Sepolia to withdraw.
            </p>
          ) : plan.stranded > 0n ? (
            <p className="nb-notice nb-sheet__gap" role="status">
              {queueIsThisVault
                ? 'The exit queue is paused. Only ' + formatDollars(nowValue) + ' can be paid now.'
                : 'This vault has no exit queue yet. Only ' + formatDollars(nowValue) + ' can be paid now.'}
            </p>
          ) : collectFirst ? (
            <p className="nb-notice nb-sheet__gap" role="status">
              Collect your settled exit first. One request is open at a time.
            </p>
          ) : (
            queueIsThisVault && <p className="nb-sheet__note">Queued exits are paid together at settlement, each in the same proportion. What cannot be paid comes back to you as shares.</p>
          )}
        </>
      ) : (
        <>
          <div className="nb-tile nb-dsheet__sum">
            <strong>{usdcText(shownAmount)} USDC</strong>
            <span>
              {plan.queued > 0n ? formatDollars(nowValue) + ' now, ' + formatDollars(queuedValue) + ' in the ' + cadence + ' queue' : 'paid now, from free cash'}
            </span>
          </div>
          <SequenceProgress seq={seq} chainId={chainId} reasons={REASONS} nothing="Nothing was withdrawn." />
          {seq.status === 'done' && <p className="nb-muted">{plan.queued > 0n ? 'The queued part is under Exit requests in your Portfolio.' : 'The USDC is in your wallet.'}</p>}
        </>
      )}

      {changed && !started && (
        <p className="nb-notice nb-sheet__gap" role="status">
          {changed}
        </p>
      )}

      <div className="nb-sheet__foot">
        {seq.status === 'done' || seq.status === 'failed' ? (
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" onClick={onClose}>
            {seq.status === 'done' ? 'Done' : 'Close'}
          </button>
        ) : (
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" disabled={asked <= 0n || blocked || started || reading || checking} onClick={() => void start()}>
            {started ? 'Withdrawing' : checking ? 'Reading the vault' : shownAmount > 0n ? 'Withdraw ' + usdcText(shownAmount) + ' USDC' : 'Withdraw'}
          </button>
        )}
      </div>
    </>
  );
}

'use client';

import { useId, useState } from 'react';
import { useAccount, useChainId, useReadContracts } from 'wagmi';
import { encodeFunctionData, erc20Abi, type Abi } from 'viem';
import { NbDialog } from '@/components/nb/Dialog';
import { AmountField, SequenceProgress, SheetHead, usdcText } from '@/components/portfolio/SheetParts';
import { getMultiplyAddress, MULTIPLY_ABI, MULTIPLY_CHAIN_ID } from '@/config/multiply';
import { useTxSequence, type SequenceCall } from '@/hooks/useTxSequence';
import type { LpPosition } from '@/hooks/useLpPositions';
import { leverageLabel, multiplyFigures } from '@/lib/portfolio/sheets';
import { formatDollars } from '@/lib/nb/format';
import { parseUSDC } from '@/lib/formatting';

const ZERO = '0x0000000000000000000000000000000000000000' as const;
const ERROR_ABIS: readonly Abi[] = [MULTIPLY_ABI as Abi];

const REASONS: Readonly<Record<string, string>> = {
  MultiplyVault__NotEligible: 'This wallet is not approved for Multiply.',
  MultiplyVault__Paused: 'Multiply is paused. Nothing enters or leaves for now.',
  MultiplyVault__NoPrice: 'There is no current price for the vault under the position. Nothing was deposited.',
  ERC4626ExceededMaxDeposit: 'Entries are closed for now, or the amount is above what the position takes.',
};

const percent = (bps: bigint) => (Number(bps) / 100).toFixed(0) + '%';

/**
 * Open a leveraged position on one vault. The deposit buys shares of the vault, USDC is
 * borrowed against them and buys more, up to the target read from the position itself.
 */
export function MultiplySheet({ position, onClose, onDone }: { position: LpPosition | null; onClose: () => void; onDone: () => void }) {
  const titleId = useId();
  return (
    <NbDialog open={position !== null} onClose={onClose} variant="sheet" labelledBy={titleId}>
      {position && <MultiplyBody key={position.address} titleId={titleId} position={position} onClose={onClose} onDone={onDone} />}
    </NbDialog>
  );
}

function MultiplyBody({ titleId, position, onClose, onDone }: { titleId: string; position: LpPosition; onClose: () => void; onDone: () => void }) {
  const { address } = useAccount();
  const chainId = useChainId();
  const multiply = getMultiplyAddress();
  const [text, setText] = useState('');
  const [accepted, setAccepted] = useState(false);

  const mv = multiply ?? ZERO;
  const user = address ?? ZERO;
  const terms = useReadContracts({
    contracts: [
      { address: mv, abi: MULTIPLY_ABI, functionName: 'targetLtvBps' },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'maxLtvBps' },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'asset' },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'maxDeposit', args: [user] },
    ],
    query: { enabled: Boolean(multiply) },
  });
  const big = (i: number) => (terms.data?.[i]?.status === 'success' ? (terms.data[i].result as bigint) : undefined);
  const target = big(0);
  const max = big(1);
  const usdc = terms.data?.[2]?.status === 'success' ? (terms.data[2].result as `0x${string}`) : undefined;
  const maxIn = big(3);

  const wallet = useReadContracts({
    contracts: [
      { address: usdc ?? ZERO, abi: erc20Abi, functionName: 'balanceOf', args: [user] },
      { address: usdc ?? ZERO, abi: erc20Abi, functionName: 'allowance', args: [user, mv] },
    ],
    query: { enabled: Boolean(multiply && address && usdc) },
  });
  const balance = wallet.data?.[0]?.status === 'success' ? (wallet.data[0].result as bigint) : undefined;
  const allowance = wallet.data?.[1]?.status === 'success' ? (wallet.data[1].result as bigint) : 0n;

  const amount = parseUSDC(text);
  const figures = target === undefined ? null : multiplyFigures(amount, target);
  const times = figures ? leverageLabel(figures.leverage) : null;
  const lossExample = figures ? Math.round(20 * figures.leverage) : null;

  const seq = useTxSequence(MULTIPLY_CHAIN_ID, ERROR_ABIS);
  const started = seq.status !== 'idle';
  const wrongChain = chainId !== MULTIPLY_CHAIN_ID;
  const entriesClosed = maxIn === 0n;
  const closed = !multiply || figures === null || entriesClosed || wrongChain;
  const limit = balance !== undefined && maxIn !== undefined ? (balance < maxIn ? balance : maxIn) : balance;
  const over = balance !== undefined && amount > balance ? 'More than the USDC in your wallet.' : maxIn !== undefined && maxIn > 0n && amount > maxIn ? 'More than the position takes now.' : null;

  const start = async () => {
    if (!address || !multiply || !usdc || amount <= 0n || over || closed || !accepted) return;
    const calls: SequenceCall[] = [];
    if (allowance < amount) {
      calls.push({ label: 'Approve USDC', to: usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [multiply, amount] }) });
    }
    calls.push({ label: 'Open the position', to: multiply, data: encodeFunctionData({ abi: MULTIPLY_ABI, functionName: 'deposit', args: [amount, address] }) });
    await seq.run(calls);
    onDone();
  };

  const title = times ? 'Multiply ' + times : 'Multiply';

  return (
    <>
      <SheetHead titleId={titleId} title={seq.status === 'done' ? 'Position opened' : title} vault={position.name} onClose={onClose} />

      {!started ? (
        <>
          <AmountField
            label="Amount to deposit"
            hint={balance === undefined ? undefined : 'Wallet: ' + usdcText(balance) + ' USDC'}
            value={text}
            onChange={setText}
            onMax={limit === undefined ? undefined : () => setText((Number(limit) / 1e6).toString())}
            disabled={closed}
            error={amount > 0n && !closed ? over : null}
          />

          <dl className="nb-rows nb-sheet__rows">
            <div>
              <dt>Position opened</dt>
              <dd>{figures ? 'About ' + formatDollars(figures.position) : 'Not read'}</dd>
            </div>
            <div>
              <dt>Borrowed for you</dt>
              <dd>{figures ? 'About ' + formatDollars(figures.borrowed) : 'Not read'}</dd>
            </div>
            <div>
              <dt>Loan to value</dt>
              <dd>{target === undefined ? 'Not read' : percent(target)}</dd>
            </div>
            <div>
              <dt>Brought back to target above</dt>
              <dd>{max === undefined ? 'Not read' : percent(max)}</dd>
            </div>
          </dl>

          {!multiply ? (
            <p className="nb-notice nb-sheet__gap" role="status">
              Multiply is not open on this network yet.
            </p>
          ) : wrongChain ? (
            <p className="nb-notice nb-sheet__gap" role="status">
              Your wallet is on another network. Switch to Base Sepolia to continue.
            </p>
          ) : entriesClosed ? (
            <p className="nb-notice nb-sheet__gap" role="status">
              Entries are closed for this wallet for now.
            </p>
          ) : (
            times &&
            lossExample !== null && (
              <div className="nb-tile nb-sheet__means">
                <strong>What {times} means</strong>
                <span>
                  You earn the vault&apos;s return on the whole position, less the interest on what is borrowed. Losses grow the same way: a 20% fall of the vault is
                  about a {lossExample}% fall of your deposit.
                </span>
              </div>
            )
          )}

          <label className="nb-check nb-check--boxed nb-sheet__gap">
            <input type="checkbox" checked={accepted} disabled={closed} onChange={(e) => setAccepted(e.target.checked)} />
            <span>I understand leverage multiplies losses as well as returns.</span>
          </label>
        </>
      ) : (
        <>
          <div className="nb-tile nb-dsheet__sum">
            <strong>{usdcText(amount)} USDC</strong>
            <span>{times ? 'into a ' + times + ' position on ' + position.name : 'into ' + position.name}</span>
          </div>
          <SequenceProgress seq={seq} chainId={chainId} reasons={REASONS} nothing="Nothing was deposited." />
          {seq.status === 'done' && <p className="nb-muted">The position is in your Portfolio.</p>}
        </>
      )}

      <div className="nb-sheet__foot">
        {seq.status === 'done' || seq.status === 'failed' ? (
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" onClick={onClose}>
            {seq.status === 'done' ? 'Done' : 'Close'}
          </button>
        ) : (
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" disabled={amount <= 0n || Boolean(over) || closed || !accepted || started} onClick={() => void start()}>
            {started ? 'Opening' : times ? 'Open ' + times + ' position' : 'Open position'}
          </button>
        )}
      </div>
    </>
  );
}

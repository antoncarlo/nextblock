'use client';

import { useState } from 'react';
import { useAccount, useChainId, usePublicClient, useReadContracts, useWriteContract } from 'wagmi';
import { decodeErrorResult, erc20Abi, formatUnits, type Hex } from 'viem';
import { useMarketRefresh } from '@/hooks/useMarketRefresh';
import { MULTIPLY_ABI, MULTIPLY_CHAIN_ID, MULTIPLY_SHARE_DECIMALS } from '@/config/multiply';
import { formatUSDC } from '@/lib/formatting';
import { TxSteps, type TxStep } from '@/components/nb/TxSteps';
import { Bar, Empty } from '@/components/nb/ui';
import { useSignIn } from '@/components/nb/SignIn';
import { explorerTx } from '@/lib/nb/tx';
import { RECEIPT_TIMEOUT_MS, classifyFailure, failureMessage, parseAmount } from '@/lib/lending/flow';

type Hash = `0x${string}`;

type Step =
  | { phase: 'idle' }
  | { phase: 'approve-sign' }
  | { phase: 'approve-wait'; hash: Hash }
  | { phase: 'check' }
  | { phase: 'action-sign' }
  | { phase: 'action-wait'; hash: Hash }
  | { phase: 'done'; hash: Hash }
  | { phase: 'failed'; message: string; hash?: Hash; at: 'approval' | 'action' };

type Mode = 'deposit' | 'withdraw';

const ZERO = '0x0000000000000000000000000000000000000000' as const;
const ONE_SHARE = 10n ** BigInt(MULTIPLY_SHARE_DECIMALS);
const PARTS = [25, 50, 100] as const;

/** The custom error a refused call carries, named so the message can say why. */
function withRevertName(err: unknown): unknown {
  let e: unknown = err;
  for (let depth = 0; depth < 10 && e && typeof e === 'object'; depth++) {
    const raw = (e as { data?: unknown }).data;
    const hex = typeof raw === 'string' ? raw : (raw as { data?: unknown } | undefined)?.data;
    if (typeof hex === 'string' && /^0x[0-9a-fA-F]{8}/.test(hex)) {
      try {
        const { errorName } = decodeErrorResult({ abi: MULTIPLY_ABI, data: hex as Hex });
        return { name: 'ContractRevert', data: { errorName }, cause: err };
      } catch {
        return err;
      }
    }
    e = (e as { cause?: unknown }).cause;
  }
  return err;
}

const REFUSALS: Record<string, string> = {
  MultiplyVault__NotEligible: 'This wallet is not verified, or its verification has expired.',
  MultiplyVault__Paused: 'Governance has paused Multiply: nothing enters or leaves until it is resumed.',
  MultiplyVault__NoPrice: 'There is no current NAV for the vault under the position: nothing enters or leaves until one is published.',
  MultiplyVault__ExitNotAvailable: 'The vault under the position cannot pay out that much now. Try a smaller part, or later.',
  ERC4626ExceededMaxDeposit: 'Entries are closed for this wallet now, or the amount is above what the vault takes.',
  ERC4626ExceededMaxRedeem: 'That is more than can be taken out now.',
};

function message(err: unknown): string {
  const named = (err as { data?: { errorName?: string } })?.data?.errorName;
  if (named && REFUSALS[named]) return REFUSALS[named]!;
  return failureMessage(classifyFailure(err));
}

/**
 * Multiply: a leveraged position on one insurance vault, held for its investors. Shows
 * the position as the chain reports it (value, leverage, loan-to-value against its
 * target and maximum, share price) and lets an eligible wallet enter with USDC or take
 * a part out. Every action is simulated before signing and ends in a confirmed receipt
 * or a message saying what failed.
 */
export function MultiplyPanel({ address: multiply }: { address?: `0x${string}` }) {
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const client = usePublicClient({ chainId: MULTIPLY_CHAIN_ID });
  const { writeContractAsync } = useWriteContract();
  const [mode, setMode] = useState<Mode>('deposit');
  const [amount, setAmount] = useState('');
  const [part, setPart] = useState<(typeof PARTS)[number]>(100);
  const [step, setStep] = useState<Step>({ phase: 'idle' });
  // Whether this run started with an approval: the allowance changes once it is confirmed.
  const [withApproval, setWithApproval] = useState(false);
  const { openSignIn } = useSignIn();

  const mv = multiply ?? ZERO;
  const user = address ?? ZERO;
  const { data: pos, refetch } = useReadContracts({
    contracts: [
      { address: mv, abi: MULTIPLY_ABI, functionName: 'totalAssets' },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'leverageBps' },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'ltvBps' },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'targetLtvBps' },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'maxLtvBps' },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'convertToAssets', args: [ONE_SHARE] },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'asset' },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'balanceOf', args: [user] },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'maxDeposit', args: [user] },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'maxRedeem', args: [user] },
    ],
    query: { enabled: !!multiply },
  });
  const big = (i: number) => (pos?.[i]?.status === 'success' ? (pos[i].result as bigint) : undefined);
  const value = big(0);
  const leverage = big(1);
  const ltv = big(2);
  const target = big(3);
  const max = big(4);
  const price = big(5);
  const usdc = pos?.[6]?.status === 'success' ? (pos[6].result as `0x${string}`) : undefined;
  const shares = big(7) ?? 0n;
  const maxIn = big(8);
  const maxOut = big(9) ?? 0n;

  const { data: wallet, refetch: refetchWallet } = useReadContracts({
    contracts: [
      { address: usdc ?? ZERO, abi: erc20Abi, functionName: 'balanceOf', args: [user] },
      { address: usdc ?? ZERO, abi: erc20Abi, functionName: 'allowance', args: [user, mv] },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'previewRedeem', args: [shares] },
    ],
    query: { enabled: !!multiply && !!address && !!usdc },
  });
  const usdcBalance = wallet?.[0]?.status === 'success' ? wallet[0].result : undefined;
  const allowance = wallet?.[1]?.status === 'success' ? wallet[1].result : undefined;
  const mine = wallet?.[2]?.status === 'success' ? (wallet[2].result as bigint) : undefined;

  const parsed = parseAmount(amount, 6);
  const outShares = (maxOut * BigInt(part)) / 100n;
  const busy = ['approve-sign', 'approve-wait', 'check', 'action-sign', 'action-wait'].includes(step.phase);
  const wrongChain = chainId !== MULTIPLY_CHAIN_ID;
  const closed = maxIn === 0n;
  const willApprove = mode === 'deposit' && parsed > 0n && (allowance === undefined || allowance < parsed);

  const refreshMarket = useMarketRefresh();

  async function run() {
    if (!multiply || !address || !client || busy) return;
    let last: Hash | undefined;
    let at: 'approval' | 'action' = mode === 'deposit' && willApprove ? 'approval' : 'action';
    setWithApproval(at === 'approval');
    try {
      if (mode === 'deposit') {
        if (parsed <= 0n || !usdc) return;
        if (willApprove) {
          setStep({ phase: 'approve-sign' });
          const h = await writeContractAsync({ chainId: MULTIPLY_CHAIN_ID, address: usdc, abi: erc20Abi, functionName: 'approve', args: [multiply, parsed] });
          last = h;
          setStep({ phase: 'approve-wait', hash: h });
          const r = await client.waitForTransactionReceipt({ hash: h, timeout: RECEIPT_TIMEOUT_MS });
          if (r.status !== 'success') {
            setStep({ phase: 'failed', message: 'The approval was refused on chain. Nothing was deposited.', hash: h, at: 'approval' });
            return;
          }
        }
        at = 'action';
        setStep({ phase: 'check' });
        try {
          await client.simulateContract({ account: address, address: multiply, abi: MULTIPLY_ABI, functionName: 'deposit', args: [parsed, address] });
        } catch (e) {
          throw withRevertName(e);
        }
        setStep({ phase: 'action-sign' });
        const h = await writeContractAsync({ chainId: MULTIPLY_CHAIN_ID, address: multiply, abi: MULTIPLY_ABI, functionName: 'deposit', args: [parsed, address] });
        last = h;
        setStep({ phase: 'action-wait', hash: h });
        const r = await client.waitForTransactionReceipt({ hash: h, timeout: RECEIPT_TIMEOUT_MS });
        if (r.status !== 'success') {
          setStep({ phase: 'failed', message: 'The deposit was refused on chain. Nothing was deposited.', hash: h, at: 'action' });
          return;
        }
        refreshMarket(r);
        setStep({ phase: 'done', hash: h });
        setAmount('');
      } else {
        if (outShares <= 0n) return;
        setStep({ phase: 'check' });
        try {
          await client.simulateContract({ account: address, address: multiply, abi: MULTIPLY_ABI, functionName: 'redeem', args: [outShares, address, address] });
        } catch (e) {
          throw withRevertName(e);
        }
        setStep({ phase: 'action-sign' });
        const h = await writeContractAsync({ chainId: MULTIPLY_CHAIN_ID, address: multiply, abi: MULTIPLY_ABI, functionName: 'redeem', args: [outShares, address, address] });
        last = h;
        setStep({ phase: 'action-wait', hash: h });
        const r = await client.waitForTransactionReceipt({ hash: h, timeout: RECEIPT_TIMEOUT_MS });
        if (r.status !== 'success') {
          setStep({ phase: 'failed', message: 'The withdrawal was refused on chain. Nothing was taken out.', hash: h, at: 'action' });
          return;
        }
        refreshMarket(r);
        setStep({ phase: 'done', hash: h });
      }
    } catch (err) {
      setStep({ phase: 'failed', message: message(err), hash: last, at });
    } finally {
      void refetch();
      void refetchWallet();
    }
  }

  if (!multiply) {
    return (
      <section className="nb-card nb-narrow">
        <Empty title="Multiply is not open on this network yet" />
      </section>
    );
  }

  const pct = (bps?: bigint) => (bps === undefined ? 'Not read' : `${(Number(bps) / 100).toFixed(1)}%`);
  const lev = leverage === undefined || leverage === 0n ? 'Not read' : `${(Number(leverage) / 10_000).toFixed(2)}x`;
  const blocked = wrongChain || busy || (mode === 'deposit' ? parsed <= 0n || closed : outShares <= 0n);
  const label = mode === 'deposit' ? 'Deposit' : 'Withdraw';

  return (
    <div className="nb-cols">
      <div className="nb-stack">
        <section className="nb-card" aria-labelledby="mult-position">
          <div className="nb-card__head">
            <h2 id="mult-position" className="nb-h2">
              The position
            </h2>
          </div>
          {ltv !== undefined && max !== undefined && max > 0n && (
            <div className="nb-meter">
              <p>
                <span>Borrowed against the shares</span>
                <strong>
                  {pct(ltv)}, target {pct(target)}, brought back above {pct(max)}
                </strong>
              </p>
              <Bar
                value={(Number(ltv) / Number(max)) * 100}
                tone="gold"
                mark={target === undefined ? undefined : (Number(target) / Number(max)) * 100}
                grow
              />
            </div>
          )}
          <dl className="nb-rows nb-rows--split">
            <div>
              <dt>Value</dt>
              <dd>{value === undefined ? 'Not read' : formatUSDC(value)}</dd>
            </div>
            <div>
              <dt>Leverage</dt>
              <dd>{lev}</dd>
            </div>
            <div>
              <dt>Price of one share</dt>
              <dd>{price === undefined ? 'Not read' : `${(Number(price) / 1e6).toFixed(6)} USDC`}</dd>
            </div>
            {isConnected && (
              <div>
                <dt>Yours is worth now</dt>
                <dd>{mine === undefined ? 'Not read' : formatUSDC(mine)}</dd>
              </div>
            )}
          </dl>
        </section>

      </div>

      <section className="nb-card nb-side nb-dpanel" aria-labelledby="mult-act">
        <h2 id="mult-act" className="nb-sr">
          Enter or leave
        </h2>
        <div className="nb-seg nb-seg--block" role="group" aria-label="Deposit or withdraw">
          {(['deposit', 'withdraw'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={m === mode}
              disabled={busy}
              onClick={() => {
                setMode(m);
                setStep({ phase: 'idle' });
              }}
            >
              {m === 'deposit' ? 'Deposit' : 'Withdraw'}
            </button>
          ))}
        </div>

        {mode === 'deposit' ? (
          <div className="nb-field">
            <div className="nb-dpanel__label">
              <label className="nb-label" htmlFor="mult-amount">
                Amount
              </label>
              {isConnected && usdcBalance !== undefined && <span className="nb-hint nb-num">In wallet {formatUSDC(usdcBalance)}</span>}
            </div>
            <div className="nb-amount">
              <input
                id="mult-amount"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                value={amount}
                disabled={busy || !isConnected}
                onChange={(e) => {
                  setAmount(e.target.value.replace(/[^0-9.]/g, ''));
                  if (!busy) setStep({ phase: 'idle' });
                }}
              />
              <span className="nb-amount__unit">USDC</span>
              {isConnected && usdcBalance !== undefined && usdcBalance > 0n && (
                <button type="button" className="nb-max" disabled={busy} onClick={() => setAmount(formatUnits(usdcBalance, 6))}>
                  Max
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="nb-field">
            <span className="nb-label" id="mult-part">
              Part to take out
            </span>
            <div className="nb-chips nb-chips--flush" role="group" aria-labelledby="mult-part">
              {PARTS.map((p) => (
                <button key={p} type="button" className="nb-chip" aria-pressed={p === part} disabled={busy} onClick={() => setPart(p)}>
                  {p === 100 ? 'All available' : `${p}%`}
                </button>
              ))}
            </div>
          </div>
        )}

        {isConnected && wrongChain && (
          <p className="nb-notice" role="status">
            Switch your wallet to Base Sepolia to go on.
          </p>
        )}
        {isConnected && mode === 'deposit' && closed && (
          <p className="nb-notice" role="status">
            Entries are closed for this wallet now: it is not verified, the vault under the position has no current
            value published, or Multiply is paused.
          </p>
        )}
        {isConnected && mode === 'withdraw' && shares > 0n && maxOut === 0n && (
          <p className="nb-notice" role="status">
            Nothing can be taken out now: the vault under the position cannot pay out, or has no current value published.
          </p>
        )}
        {isConnected && mode === 'withdraw' && shares === 0n && (
          <p className="nb-notice" role="status">
            This wallet holds no part of the position.
          </p>
        )}

        <Progress step={step} twoSteps={withApproval} label={label} chainId={MULTIPLY_CHAIN_ID} />

        {!isConnected ? (
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" onClick={openSignIn}>
            Sign in
          </button>
        ) : (
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" onClick={() => void run()} disabled={blocked}>
            {busy ? 'In progress' : step.phase === 'failed' ? 'Try again' : mode === 'deposit' && willApprove ? 'Approve and deposit' : label}
          </button>
        )}
      </section>
      <div className="nb-fineprint">
        <p>
          Leverage works both ways: at 2x, a 20% loss of the vault under the position is a 40% loss of yours. The
          position borrows USDC in the lending market against the vault&apos;s shares and pays its interest.
        </p>
        <p>
          Anyone can bring it back to its target when the borrowed part goes above the maximum, well before the
          market would liquidate it. Exits depend on what the vault under it can pay out at the time. Test dollars on
          Base Sepolia.
        </p>
      </div>
    </div>
  );
}

/** The steps of one action as they go, and what went wrong in plain words. */
function Progress({ step, twoSteps, label, chainId }: { step: Step; twoSteps: boolean; label: string; chainId: number }) {
  if (step.phase === 'idle') return null;
  const hash = 'hash' in step ? step.hash : undefined;
  const approving = step.phase === 'approve-sign' || step.phase === 'approve-wait';
  const failedAtApproval = step.phase === 'failed' && step.at === 'approval';
  const steps: TxStep[] = [];
  if (twoSteps) {
    steps.push({
      label: 'Approve',
      state: approving ? 'active' : failedAtApproval ? 'failed' : 'done',
      note: step.phase === 'approve-wait' ? 'Waiting for confirmation' : 'Confirm in your wallet',
      href: (approving || failedAtApproval) && hash ? explorerTx(chainId, hash) : null,
    });
  }
  steps.push({
    label,
    state: step.phase === 'done' ? 'done' : step.phase === 'failed' ? (failedAtApproval ? 'waiting' : 'failed') : approving ? 'waiting' : 'active',
    note: step.phase === 'check' ? 'Checking with Multiply' : step.phase === 'action-wait' ? 'Waiting for confirmation' : 'Confirm in your wallet',
    href: !approving && !failedAtApproval && hash ? explorerTx(chainId, hash) : null,
  });
  return (
    <div className="nb-dsheet__progress">
      <TxSteps steps={steps} />
      {step.phase === 'failed' && (
        <p className="nb-notice nb-notice--danger" role="alert">
          {step.message}
        </p>
      )}
    </div>
  );
}

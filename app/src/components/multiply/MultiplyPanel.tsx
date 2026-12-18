'use client';

import { useState } from 'react';
import { useAccount, useChainId, usePublicClient, useReadContracts, useWriteContract } from 'wagmi';
import { decodeErrorResult, erc20Abi, type Hex } from 'viem';
import { MULTIPLY_ABI, MULTIPLY_CHAIN_ID, MULTIPLY_SHARE_DECIMALS } from '@/config/multiply';
import { formatUSDC } from '@/lib/formatting';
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
  | { phase: 'failed'; message: string; hash?: Hash };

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
  MultiplyVault__NotEligible: 'This wallet is not eligible in the compliance registry (whitelist and valid KYC).',
  MultiplyVault__Paused: 'The Sentinel has paused Multiply: nothing enters or leaves until it is resumed.',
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

  async function run() {
    if (!multiply || !address || !client || busy) return;
    let last: Hash | undefined;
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
            setStep({ phase: 'failed', message: 'The approval was reverted on-chain.', hash: h });
            return;
          }
        }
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
          setStep({ phase: 'failed', message: 'The deposit was reverted on-chain.', hash: h });
          return;
        }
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
          setStep({ phase: 'failed', message: 'The withdrawal was reverted on-chain.', hash: h });
          return;
        }
        setStep({ phase: 'done', hash: h });
      }
    } catch (err) {
      setStep({ phase: 'failed', message: message(err), hash: last });
    } finally {
      void refetch();
      void refetchWallet();
    }
  }

  if (!multiply) {
    return (
      <div className="glass px-4 py-8 text-center">
        <p className="text-sm text-gray-500">Multiply is not deployed on the generation this site reads.</p>
      </div>
    );
  }

  const pct = (bps?: bigint) => (bps === undefined ? '-' : `${(Number(bps) / 100).toFixed(1)}%`);
  const lev = leverage === undefined || leverage === 0n ? '-' : `${(Number(leverage) / 10_000).toFixed(2)}x`;

  return (
    <div className="glass">
      <div className="border-b border-gray-200 px-4 py-3">
        <h3 className="text-sm font-semibold text-gray-900">Multiply 2x</h3>
      </div>
      <div className="space-y-4 p-4">
        <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
          <Metric label="Value" value={value === undefined ? '-' : `${formatUSDC(value)} USDC`} />
          <Metric label="Leverage" value={lev} />
          <Metric label="Share price" value={price === undefined ? '-' : (Number(price) / 1e6).toFixed(6)} />
          <Metric label="Loan-to-value" value={pct(ltv)} />
          <Metric label="Target" value={pct(target)} />
          <Metric label="Brought back above" value={pct(max)} />
        </div>

        {isConnected && (
          <div className="rounded-lg border border-gray-100 px-3 py-2 text-xs text-gray-700">
            <p className="mb-1 text-gray-500">Your position</p>
            <div className="grid grid-cols-2 gap-1">
              <span>Worth now: {mine === undefined ? '-' : `${formatUSDC(mine)} USDC`}</span>
              <span>In wallet: {usdcBalance === undefined ? '-' : `${formatUSDC(usdcBalance)} USDC`}</span>
            </div>
          </div>
        )}

        {!isConnected ? (
          <p className="py-2 text-center text-sm text-gray-500">Connect your wallet to enter or leave.</p>
        ) : (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-1" role="tablist" aria-label="Multiply action">
              {(['deposit', 'withdraw'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={m === mode}
                  disabled={busy}
                  onClick={() => {
                    setMode(m);
                    setStep({ phase: 'idle' });
                  }}
                  className={`rounded-lg px-2 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed ${
                    m === mode ? 'glass-btn-primary' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {m === 'deposit' ? 'Deposit' : 'Withdraw'}
                </button>
              ))}
            </div>

            {mode === 'deposit' ? (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  inputMode="decimal"
                  value={amount}
                  disabled={busy}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    if (!busy) setStep({ phase: 'idle' });
                  }}
                  placeholder="Amount (USDC)"
                  aria-label="Deposit amount"
                  className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-gray-400 focus:outline-none"
                />
                <span className="shrink-0 text-xs text-gray-500">USDC</span>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Part to withdraw">
                {PARTS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={p === part}
                    disabled={busy}
                    onClick={() => setPart(p)}
                    className={`rounded-lg px-2 py-1.5 text-xs font-medium ${p === part ? 'glass-btn-primary' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
                  >
                    {p === 100 ? 'All available' : `${p}%`}
                  </button>
                ))}
              </div>
            )}

            {wrongChain && (
              <div className="p-2 text-xs font-medium glass-note glass-note-warn">Switch to Base Sepolia (chain {MULTIPLY_CHAIN_ID}) to transact.</div>
            )}
            {mode === 'deposit' && closed && (
              <div className="p-2 text-xs glass-note glass-note-warn" role="status">
                Entries are closed for this wallet now: it is not eligible in the compliance registry, the vault under the
                position has no current NAV, or Multiply is paused.
              </div>
            )}
            {mode === 'withdraw' && shares > 0n && maxOut === 0n && (
              <div className="p-2 text-xs glass-note glass-note-warn" role="status">
                Nothing can be taken out now: the vault under the position cannot pay out, or has no current NAV.
              </div>
            )}

            <button
              type="button"
              onClick={() => void run()}
              disabled={wrongChain || busy || (mode === 'deposit' ? parsed <= 0n || closed : outShares <= 0n)}
              className="w-full rounded-lg px-3 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-400 glass-btn-primary"
            >
              {busy ? 'In progress' : mode === 'deposit' ? (willApprove ? 'Approve and deposit' : 'Deposit') : 'Withdraw'}
            </button>
            <Status step={step} />
          </div>
        )}
      </div>
      <div className="border-t border-gray-200 px-4 py-3 text-[11px] leading-relaxed text-gray-500">
        Leverage works both ways: at 2x, a 20% loss of the vault under the position is a 40% loss of yours. The position
        borrows USDC in the lending market against the vault&apos;s shares and pays its interest. Anyone can bring it
        back to its target when its loan-to-value goes above the maximum, well before the market&apos;s liquidation
        threshold. Exits depend on what the vault under it can pay out at the time. Test dollars on Base Sepolia.
      </div>
    </div>
  );
}

function Status({ step }: { step: Step }) {
  const text: Partial<Record<Step['phase'], string>> = {
    'approve-sign': 'Confirm the approval in your wallet.',
    'approve-wait': 'Waiting for the approval to be confirmed on-chain.',
    check: 'Checking the request with Multiply.',
    'action-sign': 'Confirm in your wallet.',
    'action-wait': 'Waiting for the confirmation on-chain.',
  };
  if (step.phase === 'idle') return null;
  if (step.phase === 'done') {
    return (
      <p className="text-center text-xs font-medium text-emerald-600" role="status">
        Confirmed on-chain. <TxLink hash={step.hash} />
      </p>
    );
  }
  if (step.phase === 'failed') {
    return (
      <p className="p-2 text-xs glass-note glass-note-error" role="alert">
        {step.message} {step.hash && <TxLink hash={step.hash} />}
      </p>
    );
  }
  return (
    <p className="text-center text-xs text-gray-500" role="status">
      {text[step.phase]} {'hash' in step && <TxLink hash={step.hash} />}
    </p>
  );
}

function TxLink({ hash }: { hash: Hash }) {
  return (
    <a href={`https://sepolia.basescan.org/tx/${hash}`} target="_blank" rel="noopener noreferrer" className="underline">
      View transaction
    </a>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-2 py-1.5 glass-tile">
      <p className="text-gray-400">{label}</p>
      <p className="font-semibold text-gray-900">{value}</p>
    </div>
  );
}

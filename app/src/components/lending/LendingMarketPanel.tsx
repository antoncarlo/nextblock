'use client';

import { useState } from 'react';
import { useAccount, useChainId, usePublicClient, useReadContracts, useSendTransaction, useWriteContract } from 'wagmi';
import { decodeErrorResult, encodeFunctionData, erc20Abi, type Hex } from 'viem';
import { useLendingMarket } from '@/hooks/useLendingMarket';
import {
  COMPLIANCE_CAN_RECEIVE_ABI,
  LENDING_CHAIN_ID,
  LENDING_MARKET_ABI,
  NAV_SHARE_ORACLE_ABI,
} from '@/config/lending';
import { formatUSDC } from '@/lib/formatting';
import { SHARE_SYMBOL, SHARE_DISCLAIMER } from '@/lib/disclosure';
import {
  LENDING_ACTIONS,
  RECEIPT_TIMEOUT_MS,
  classifyFailure,
  failureMessage,
  needsApproval,
  parseAmount,
  type FailureKind,
  type LendingAction,
} from '@/lib/lending/flow';

interface LendingMarketPanelProps {
  /** Deployed LendingMarket address, or undefined when not yet deployed. */
  marketAddress?: `0x${string}`;
}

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

const ZERO_ADDR = '0x0000000000000000000000000000000000000000' as const;
const ONE_SHARE = 10n ** 18n;
const ACTION_ORDER: LendingAction[] = ['depositCollateral', 'borrow', 'repay', 'withdrawCollateral', 'supply', 'withdraw'];

function formatShares(raw: bigint): string {
  return (Number(raw) / 1e18).toLocaleString('en-US', { maximumFractionDigits: 4 });
}

/** Calldata of the market call for an action. */
function marketCalldata(action: LendingAction, amount: bigint, to: `0x${string}`): Hex {
  const abi = LENDING_MARKET_ABI;
  switch (action) {
    case 'supply':
      return encodeFunctionData({ abi, functionName: 'supply', args: [amount] });
    case 'withdraw':
      return encodeFunctionData({ abi, functionName: 'withdraw', args: [amount, to] });
    case 'depositCollateral':
      return encodeFunctionData({ abi, functionName: 'depositCollateral', args: [amount] });
    case 'withdrawCollateral':
      return encodeFunctionData({ abi, functionName: 'withdrawCollateral', args: [amount, to] });
    case 'borrow':
      return encodeFunctionData({ abi, functionName: 'borrow', args: [amount, to] });
    case 'repay':
      return encodeFunctionData({ abi, functionName: 'repay', args: [amount] });
  }
}

/**
 * Names the custom error in a refused eth_call, from the revert data the RPC returned.
 * The result has the shape `classifyFailure` reads, so the message names the reason.
 */
function withRevertName(err: unknown): unknown {
  let e: unknown = err;
  for (let depth = 0; depth < 10 && e && typeof e === 'object'; depth++) {
    const raw = (e as { data?: unknown }).data;
    const hex = typeof raw === 'string' ? raw : (raw as { data?: unknown } | undefined)?.data;
    if (typeof hex === 'string' && /^0x[0-9a-fA-F]{8}/.test(hex)) {
      try {
        const { errorName } = decodeErrorResult({ abi: LENDING_MARKET_ABI, data: hex as Hex });
        return { name: 'ContractRevert', data: { errorName }, cause: err };
      } catch {
        return err;
      }
    }
    e = (e as { cause?: unknown }).cause;
  }
  return err;
}

/**
 * Borrower/lender panel for a permissioned LendingMarket: post restricted vault shares
 * as collateral, borrow USDC against them, repay, and supply USDC as a lender.
 *
 * Every action runs as one sequence: approval when the market must pull tokens, wait
 * for that receipt and check its status, simulate the action (eth_call) so a refusal is named
 * before anything is signed, send it, wait for its receipt and check its status. Each
 * step ends in a confirmed receipt or a message saying what failed; none waits
 * without limit.
 */
export function LendingMarketPanel({ marketAddress }: LendingMarketPanelProps) {
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const client = usePublicClient({ chainId: LENDING_CHAIN_ID });
  const market = useLendingMarket(marketAddress);
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();

  const [action, setAction] = useState<LendingAction>('depositCollateral');
  const [amount, setAmount] = useState('');
  const [step, setStep] = useState<Step>({ phase: 'idle' });

  const spec = LENDING_ACTIONS[action];
  const parsed = parseAmount(amount, spec.decimals);
  const wrongChain = chainId !== LENDING_CHAIN_ID;
  const mkAddr = marketAddress ?? ZERO_ADDR;
  const user = address ?? ZERO_ADDR;

  // What the market itself points at: the compliance registry, the loan token, the price feed.
  const { data: wiring } = useReadContracts({
    contracts: [
      { address: mkAddr, abi: LENDING_MARKET_ABI, functionName: 'compliance' },
      { address: mkAddr, abi: LENDING_MARKET_ABI, functionName: 'loanToken' },
      { address: mkAddr, abi: LENDING_MARKET_ABI, functionName: 'oracle' },
    ],
    query: { enabled: !!marketAddress },
  });
  const complianceAddr = wiring?.[0]?.status === 'success' ? wiring[0].result : undefined;
  const loanToken = wiring?.[1]?.status === 'success' ? wiring[1].result : undefined;
  const oracleAddr = wiring?.[2]?.status === 'success' ? wiring[2].result : undefined;
  const collateralToken = market.collateralToken;

  const { data: wallet, refetch: refetchWallet } = useReadContracts({
    contracts: [
      { address: complianceAddr ?? ZERO_ADDR, abi: COMPLIANCE_CAN_RECEIVE_ABI, functionName: 'canReceive', args: [user] },
      { address: loanToken ?? ZERO_ADDR, abi: erc20Abi, functionName: 'allowance', args: [user, mkAddr] },
      { address: loanToken ?? ZERO_ADDR, abi: erc20Abi, functionName: 'balanceOf', args: [user] },
      { address: collateralToken ?? ZERO_ADDR, abi: erc20Abi, functionName: 'allowance', args: [user, mkAddr] },
      { address: collateralToken ?? ZERO_ADDR, abi: erc20Abi, functionName: 'balanceOf', args: [user] },
      { address: oracleAddr ?? ZERO_ADDR, abi: NAV_SHARE_ORACLE_ABI, functionName: 'tryPriceCollateralUSDC', args: [ONE_SHARE] },
    ],
    query: { enabled: !!marketAddress && !!address && !!complianceAddr && !!loanToken && !!collateralToken && !!oracleAddr },
  });
  const canReceive = wallet?.[0]?.status === 'success' ? wallet[0].result : undefined;
  const loanAllowance = wallet?.[1]?.status === 'success' ? wallet[1].result : undefined;
  const loanBalance = wallet?.[2]?.status === 'success' ? wallet[2].result : undefined;
  const collAllowance = wallet?.[3]?.status === 'success' ? wallet[3].result : undefined;
  const collBalance = wallet?.[4]?.status === 'success' ? wallet[4].result : undefined;
  const price = wallet?.[5]?.status === 'success' ? wallet[5].result : undefined;
  const priced = price ? price[0] : undefined;

  const busy = ['approve-sign', 'approve-wait', 'check', 'action-sign', 'action-wait'].includes(step.phase);
  const ineligible = spec.needsEligibility && canReceive === false;
  const unpriced = action === 'borrow' && priced === false;
  const allowance = spec.pulls === 'loan' ? loanAllowance : spec.pulls === 'collateral' ? collAllowance : undefined;
  const willApprove = needsApproval(action, allowance, parsed);

  function fail(f: FailureKind, hash?: Hash) {
    setStep({ phase: 'failed', message: failureMessage(f), hash });
  }

  async function run() {
    if (!marketAddress || !address || !client || parsed <= 0n || busy) return;
    let lastHash: Hash | undefined;
    try {
      if (willApprove) {
        const token = spec.pulls === 'loan' ? loanToken : collateralToken;
        if (!token) {
          setStep({ phase: 'failed', message: 'The token address of the market could not be read. Reload the page and try again.' });
          return;
        }
        setStep({ phase: 'approve-sign' });
        const approveHash = await writeContractAsync({
          chainId: LENDING_CHAIN_ID,
          address: token,
          abi: erc20Abi,
          functionName: 'approve',
          args: [marketAddress, parsed],
        });
        lastHash = approveHash;
        setStep({ phase: 'approve-wait', hash: approveHash });
        const approval = await client.waitForTransactionReceipt({ hash: approveHash, timeout: RECEIPT_TIMEOUT_MS });
        if (approval.status !== 'success') {
          fail({ kind: 'reverted', step: 'approval' }, approveHash);
          return;
        }
        await refetchWallet();
      }

      // Simulate first: a refusal is named here, before the wallet is asked to sign.
      setStep({ phase: 'check' });
      const data = marketCalldata(action, parsed, address);
      try {
        await client.call({ account: address, to: marketAddress, data });
      } catch (simErr) {
        throw withRevertName(simErr);
      }

      setStep({ phase: 'action-sign' });
      const hash = await sendTransactionAsync({ chainId: LENDING_CHAIN_ID, to: marketAddress, data });
      lastHash = hash;
      setStep({ phase: 'action-wait', hash });
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (receipt.status !== 'success') {
        fail({ kind: 'reverted', step: 'action' }, hash);
        return;
      }
      setStep({ phase: 'done', hash });
      setAmount('');
    } catch (err) {
      fail(classifyFailure(err), lastHash);
    } finally {
      market.refetch();
      void refetchWallet();
    }
  }

  // --- Not deployed yet ---
  if (!marketAddress || !market.available) {
    return (
      <div className="glass">
        <div className="border-b border-gray-200 px-4 py-3">
          <h3 className="text-sm font-semibold text-gray-900">Borrow against {SHARE_SYMBOL}</h3>
        </div>
        <div className="px-4 py-8 text-center">
          <p className="text-sm text-gray-500">
            The permissioned lending market is not yet deployed on this network.
          </p>
          <p className="mt-1 text-xs text-gray-400">
            Once a market is live, you will be able to post {SHARE_SYMBOL} as collateral and borrow USDC here.
          </p>
        </div>
        <PledgedSharesNote />
        <Disclaimer />
      </div>
    );
  }

  const pct = (bps: bigint | number) => `${(Number(bps) / 100).toFixed(0)}%`;

  return (
    <div className="glass">
      <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3">
        <h3 className="text-sm font-semibold text-gray-900">Borrow against {SHARE_SYMBOL}</h3>
        {market.paused && (
          <span className="px-2 py-0.5 text-xs font-medium text-amber-700 glass-pill">paused</span>
        )}
      </div>

      <div className="space-y-4 p-4">
        {/* Market metrics */}
        <div className="grid grid-cols-2 gap-2 text-xs">
          <Metric label="Max LTV" value={pct(market.lltvBps)} />
          <Metric label="Liquidation LTV" value={pct(market.liqLtvBps)} />
          <Metric label="Supplied" value={`${formatUSDC(market.totalSupplyAssets)} USDC`} />
          <Metric label="Borrowed" value={`${formatUSDC(market.totalBorrowAssets)} USDC`} />
          <Metric label="Utilization" value={pct(market.utilizationBps)} />
          <Metric label="Available" value={`${formatUSDC(market.totalSupplyAssets - market.totalBorrowAssets)} USDC`} />
        </div>

        {/* Connected position */}
        {isConnected && (
          <div className="rounded-lg border border-gray-100 px-3 py-2">
            <p className="mb-1 text-xs text-gray-500">Your position</p>
            <div className="grid grid-cols-2 gap-1 text-xs text-gray-700">
              <span>Collateral posted: {formatShares(market.userCollateral)} {SHARE_SYMBOL}</span>
              <span>Debt: {formatUSDC(market.userDebt)} USDC</span>
              <span>In wallet: {collBalance === undefined ? '-' : formatShares(collBalance)} {SHARE_SYMBOL}</span>
              <span>In wallet: {loanBalance === undefined ? '-' : formatUSDC(loanBalance)} USDC</span>
              <span>Supply shares: {market.userSupplyShares.toString()}</span>
              <span>
                Health:{' '}
                <span className={market.userHealthy ? 'font-medium text-emerald-700' : 'font-medium text-red-700'}>
                  {market.userHealthy ? 'healthy' : 'at risk'}
                </span>
              </span>
            </div>
          </div>
        )}

        {/* Actions */}
        {!isConnected ? (
          <p className="py-2 text-center text-sm text-gray-500">Connect your wallet to interact.</p>
        ) : (
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-1" role="tablist" aria-label="Lending action">
              {ACTION_ORDER.map((a) => (
                <button
                  key={a}
                  type="button"
                  role="tab"
                  aria-selected={a === action}
                  disabled={busy}
                  onClick={() => {
                    setAction(a);
                    setAmount('');
                    setStep({ phase: 'idle' });
                  }}
                  className={`rounded-lg px-2 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed ${
                    a === action ? 'glass-btn-primary' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {LENDING_ACTIONS[a].label}
                </button>
              ))}
            </div>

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
                placeholder={`Amount (${spec.unit === 'USDC' ? 'USDC' : SHARE_SYMBOL})`}
                aria-label={`${spec.label} amount`}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-gray-400 focus:outline-none"
              />
              <span className="shrink-0 text-xs text-gray-500">{spec.unit === 'USDC' ? 'USDC' : SHARE_SYMBOL}</span>
            </div>

            {wrongChain && (
              <div className="p-2 text-xs font-medium glass-note glass-note-warn">
                Switch to Base Sepolia (chain {LENDING_CHAIN_ID}) to transact.
              </div>
            )}
            {ineligible && (
              <div className="p-2 text-xs glass-note glass-note-warn" role="status">
                This wallet is not eligible in the compliance registry (whitelist and valid KYC). The market refuses
                collateral, supply and borrowing from it until verification is complete.
              </div>
            )}
            {unpriced && (
              <div className="p-2 text-xs glass-note glass-note-warn" role="status">
                Borrowing is closed until a current NAV is published for the collateral vault.
              </div>
            )}

            <button
              type="button"
              onClick={() => void run()}
              disabled={wrongChain || parsed <= 0n || busy || ineligible || unpriced || market.paused && spec.needsEligibility}
              className="w-full rounded-lg px-3 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-400 glass-btn-primary"
            >
              {busy ? 'In progress' : willApprove && parsed > 0n ? `Approve and ${spec.label.toLowerCase()}` : spec.label}
            </button>
            {willApprove && parsed > 0n && !busy && (
              <p className="text-[11px] text-gray-500">
                Two signatures: the approval that lets the market move this amount, then the {spec.label.toLowerCase()}{' '}
                itself, sent as soon as the approval is confirmed.
              </p>
            )}

            <StepStatus step={step} twoSteps={willApprove} label={spec.label} />
          </div>
        )}
      </div>

      <PledgedSharesNote />
      <Disclaimer />
    </div>
  );
}

function StepStatus({ step, twoSteps, label }: { step: Step; twoSteps: boolean; label: string }) {
  const lower = label.toLowerCase();
  const text: Partial<Record<Step['phase'], string>> = {
    'approve-sign': 'Step 1 of 2: confirm the approval in your wallet.',
    'approve-wait': 'Step 1 of 2: waiting for the approval to be confirmed on-chain.',
    check: 'Checking the request with the market.',
    'action-sign': `${twoSteps ? 'Step 2 of 2: c' : 'C'}onfirm the ${lower} in your wallet.`,
    'action-wait': `Waiting for the ${lower} to be confirmed on-chain.`,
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

function TxLink({ hash }: { hash: `0x${string}` }) {
  return (
    <a
      href={`https://sepolia.basescan.org/tx/${hash}`}
      target="_blank"
      rel="noopener noreferrer"
      className="underline"
    >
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

/** What posting shares as collateral costs: said before anybody posts them. */
function PledgedSharesNote() {
  return (
    <div className="border-t border-gray-100 px-4 py-3">
      <p className="text-xs leading-snug text-gray-600">
        While {SHARE_SYMBOL} is posted here as collateral it does not count for the premium paid for days of cover
        already gone: that part goes to the other holders of the vault. Shares in the redemption queue keep counting
        for you.
      </p>
    </div>
  );
}

function Disclaimer() {
  return (
    <div className="border-t border-gray-100 px-4 py-3">
      <p className="text-[11px] leading-snug text-gray-400">{SHARE_DISCLAIMER}</p>
    </div>
  );
}

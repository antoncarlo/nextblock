'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useAccount, useChainId, usePublicClient, useReadContracts, useSendTransaction, useWriteContract } from 'wagmi';
import { decodeErrorResult, encodeFunctionData, erc20Abi, formatUnits, type Hex } from 'viem';
import { useMarketRefresh } from '@/hooks/useMarketRefresh';
import { useLendingMarket } from '@/hooks/useLendingMarket';
import {
  COMPLIANCE_CAN_RECEIVE_ABI,
  LENDING_CHAIN_ID,
  LENDING_MARKET_ABI,
  NAV_SHARE_ORACLE_ABI,
} from '@/config/lending';
import { formatUSDC } from '@/lib/formatting';
import { loanFigures } from '@/lib/portfolio/sheets';
import { TxSteps, type TxStep } from '@/components/nb/TxSteps';
import { Bar, Empty, Status } from '@/components/nb/ui';
import { useSignIn } from '@/components/nb/SignIn';
import { explorerTx } from '@/lib/nb/tx';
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
  /** Name of the vault whose shares are the collateral. */
  vaultName?: string | null;
  /** The tab that is open: who lends, or who borrows. */
  side: MarketSide;
  /** True while an action is under way, so the page keeps this market in place. */
  onBusyChange?: (busy: boolean) => void;
}

export type MarketSide = 'lend' | 'borrow';

const FIRST_ACTION: Record<MarketSide, LendingAction> = { lend: 'supply', borrow: 'depositCollateral' };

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
export function LendingMarketPanel({ marketAddress, vaultName, side: asked, onBusyChange }: LendingMarketPanelProps) {
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const client = usePublicClient({ chainId: LENDING_CHAIN_ID });
  const refreshMarket = useMarketRefresh();
  const market = useLendingMarket(marketAddress);
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();

  const [action, setAction] = useState<LendingAction>(FIRST_ACTION[asked]);
  const [amount, setAmount] = useState('');
  const [step, setStep] = useState<Step>({ phase: 'idle' });
  const [side, setSide] = useState<MarketSide>(asked);
  const [accepted, setAccepted] = useState(false);
  // Whether this run started with an approval: the allowance changes once it is confirmed.
  const [withApproval, setWithApproval] = useState(false);
  const { openSignIn } = useSignIn();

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
      { address: oracleAddr ?? ZERO_ADDR, abi: NAV_SHARE_ORACLE_ABI, functionName: 'tryPriceCollateralUSDC', args: [market.userCollateral > 0n ? market.userCollateral : ONE_SHARE] },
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
  const collateralValue = market.userCollateral === 0n ? 0n : price && price[0] ? price[1] : null;

  const busy = ['approve-sign', 'approve-wait', 'check', 'action-sign', 'action-wait'].includes(step.phase);
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);

  // The tab of the page decides the side. An action under way keeps its own until it ends.
  if (asked !== side && !busy) {
    setSide(asked);
    choose(FIRST_ACTION[asked]);
  }
  const ineligible = spec.needsEligibility && canReceive === false;
  const unpriced = action === 'borrow' && priced === false;
  const allowance = spec.pulls === 'loan' ? loanAllowance : spec.pulls === 'collateral' ? collAllowance : undefined;
  const willApprove = needsApproval(action, allowance, parsed);

  function fail(f: FailureKind, hash: Hash | undefined, at: 'approval' | 'action') {
    setStep({ phase: 'failed', message: failureMessage(f), hash, at });
  }

  async function run() {
    if (!marketAddress || !address || !client || parsed <= 0n || busy) return;
    let lastHash: Hash | undefined;
    let at: 'approval' | 'action' = willApprove ? 'approval' : 'action';
    setWithApproval(willApprove);
    try {
      if (willApprove) {
        const token = spec.pulls === 'loan' ? loanToken : collateralToken;
        if (!token) {
          setStep({ phase: 'failed', message: 'The token address of the market could not be read. Reload the page and try again.', at });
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
          fail({ kind: 'reverted', step: 'approval' }, approveHash, 'approval');
          return;
        }
        await refetchWallet();
      }
      at = 'action';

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
        fail({ kind: 'reverted', step: 'action' }, hash, 'action');
        return;
      }
      refreshMarket(receipt);
      setStep({ phase: 'done', hash });
      setAmount('');
    } catch (err) {
      fail(classifyFailure(err), lastHash, at);
    } finally {
      market.refetch();
      void refetchWallet();
    }
  }

  // What the loan would be with the amount written, against the shares already posted.
  const loan = loanFigures({
    collateralValue: collateralValue ?? 0n,
    debt: market.userDebt,
    amount: action === 'borrow' ? parsed : 0n,
    lltvBps: market.lltvBps,
    liqLtvBps: market.liqLtvBps,
    cash: market.cash,
  });

  const unit = spec.unit === 'USDC' ? 'USDC' : SHARE_SYMBOL;
  const fmt = (raw: bigint) => (spec.unit === 'USDC' ? formatUSDC(raw) : formatShares(raw));
  /** The most this action can take from what the wallet or the position holds, when that is known here. */
  const ceiling: bigint | undefined =
    action === 'depositCollateral'
      ? collBalance
      : action === 'withdrawCollateral'
        ? market.userCollateral
        : action === 'supply'
          ? loanBalance
          : action === 'withdraw'
            ? market.userSupplied < market.cash
              ? market.userSupplied
              : market.cash
          : action === 'borrow'
            ? collateralValue === null
              ? undefined
              : loan.maxBorrow
          : action === 'repay'
            ? loanBalance === undefined
              ? undefined
              : loanBalance < market.userDebt
                ? loanBalance
                : market.userDebt
            : undefined;
  const ceilingLabel =
    action === 'depositCollateral' || action === 'supply'
      ? 'In wallet'
      : action === 'withdrawCollateral'
        ? 'Posted'
        : action === 'repay'
          ? 'You can repay'
          : action === 'withdraw'
            ? 'You can withdraw'
            : 'Up to';

  function choose(next: LendingAction) {
    setAction(next);
    setAmount('');
    setAccepted(false);
    setStep({ phase: 'idle' });
  }

  // --- Not deployed yet ---
  if (!marketAddress || !market.available) {
    return (
      <section className="nb-card nb-narrow">
        <Empty title="We could not read this market">
          <p className="nb-hint">Its figures come from the contract on Base. Reload the page to ask again.</p>
        </Empty>
        <Notes />
      </section>
    );
  }

  const pct = (bps: bigint | number) => `${(Number(bps) / 100).toFixed(0)}%`;
  const used = Number(market.utilizationBps) / 100;
  const overLoan = action === 'borrow' && parsed > 0n && collateralValue !== null && loan.over;
  const blocked =
    wrongChain || parsed <= 0n || busy || ineligible || unpriced || overLoan || (action === 'borrow' && !accepted) || (market.paused && spec.needsEligibility);

  return (
    <div className="nb-cols">
      <div className="nb-stack">
        <section className="nb-card" id="market-details" aria-labelledby="lend-market">
          <div className="nb-card__head">
            <h2 id="lend-market" className="nb-h2">
              {vaultName ?? 'The market'}
            </h2>
            {market.paused && <Status tone="danger">Paused</Status>}
          </div>
          <div className="nb-meter">
            <p>
              <span>Utilization</span>
              <strong>
                {pct(market.utilizationBps)} of {formatUSDC(market.totalSupplyAssets)}
              </strong>
            </p>
            <Bar value={used} tone="gold" grow />
          </div>
          <dl className="nb-rows nb-rows--split">
            <div>
              <dt>Supplied</dt>
              <dd className="nb-num">{formatUSDC(market.totalSupplyAssets)}</dd>
            </div>
            <div>
              <dt>Borrowed</dt>
              <dd className="nb-num">{formatUSDC(market.totalBorrowAssets)}</dd>
            </div>
            {market.bondAssets !== undefined && (
              <div>
                <dt>In government bonds</dt>
                <dd className="nb-num">{formatUSDC(market.bondAssets)}</dd>
              </div>
            )}
            <div>
              <dt>Available to borrow</dt>
              <dd className="nb-num">{formatUSDC(market.cash)}</dd>
            </div>
            <div>
              <dt>Most you can borrow</dt>
              <dd className="nb-num">{pct(market.lltvBps)} of the collateral value</dd>
            </div>
            <div>
              <dt>Liquidation from</dt>
              <dd className="nb-num">{pct(market.liqLtvBps)} of the collateral value</dd>
            </div>
          </dl>
        </section>

        {isConnected && (
          <section className="nb-card" aria-labelledby="lend-position">
            <div className="nb-card__head">
              <h2 id="lend-position" className="nb-h2">
                Your position
              </h2>
              {market.userDebt > 0n && <Status tone={market.userHealthy ? 'positive' : 'danger'}>{market.userHealthy ? 'Healthy' : 'At risk'}</Status>}
            </div>
            <dl className="nb-rows nb-rows--split">
              <div>
                <dt>Supplied by you</dt>
                <dd className="nb-num">{formatUSDC(market.userSupplied)}</dd>
              </div>
              <div>
                <dt>Collateral posted</dt>
                <dd className="nb-num">
                  {formatShares(market.userCollateral)} {SHARE_SYMBOL}
                </dd>
              </div>
              <div>
                <dt>Debt</dt>
                <dd className="nb-num">{formatUSDC(market.userDebt)}</dd>
              </div>
              <div>
                <dt>{SHARE_SYMBOL} in wallet</dt>
                <dd className="nb-num">{collBalance === undefined ? 'Not read' : formatShares(collBalance)}</dd>
              </div>
              <div>
                <dt>USDC in wallet</dt>
                <dd className="nb-num">{loanBalance === undefined ? 'Not read' : formatUSDC(loanBalance)}</dd>
              </div>            </dl>
          </section>
        )}

      </div>

      <section className="nb-card nb-side nb-dpanel" aria-labelledby="lend-act">
        <h2 id="lend-act" className="nb-h3">
          {side === 'lend' ? 'Lend USDC' : 'Borrow USDC'}
        </h2>
        {busy && asked !== side && (
          <p className="nb-hint" role="status">
            This action finishes first, then the other tab opens.
          </p>
        )}

        <div className="nb-chips nb-chips--flush" role="group" aria-label="Action">
          {ACTION_ORDER.filter((a) => (side === 'lend') === (a === 'supply' || a === 'withdraw')).map((a) => (
            <button key={a} type="button" className="nb-chip" aria-pressed={a === action} disabled={busy} onClick={() => choose(a)}>
              {ACTION_SHORT[a]}
            </button>
          ))}
        </div>

        <div className="nb-field">
          <div className="nb-dpanel__label">
            <label className="nb-label" htmlFor="lend-amount">
              {ACTION_SHORT[action]}
            </label>
            {isConnected && ceilingLabel && ceiling !== undefined && (
              <span className="nb-hint nb-num">
                {ceilingLabel} {fmt(ceiling)}
              </span>
            )}
          </div>
          <div className="nb-amount">
            <input
              id="lend-amount"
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
            <span className="nb-amount__unit">{unit}</span>
            {isConnected && ceiling !== undefined && ceiling > 0n && (
              <button type="button" className="nb-max" disabled={busy} onClick={() => setAmount(formatUnits(ceiling, spec.decimals))}>
                Max
              </button>
            )}
          </div>
        </div>

        {isConnected && wrongChain && (
          <p className="nb-notice" role="status">
            Switch your wallet to Base Sepolia to go on.
          </p>
        )}
        {isConnected && ineligible && (
          <p className="nb-notice" role="status">
            This wallet is not verified, or its verification has expired. The market takes no collateral, supply or
            borrowing from it until verification is complete.
          </p>
        )}
        {isConnected && unpriced && (
          <p className="nb-notice" role="status">
            Borrowing is closed until a current value is published for the vault behind the collateral.
          </p>
        )}
        {isConnected && action === 'borrow' && !unpriced && market.userCollateral === 0n && (
          <p className="nb-notice" role="status">
            Post shares of the vault as collateral first. What you can borrow depends on their value.
          </p>
        )}
        {isConnected && action === 'borrow' && market.userCollateral > 0n && collateralValue !== null && (
          <div className="nb-sheet__meter">
            <p>
              <span>Loan to value</span>
              <strong>{loan.ltvBps === null ? 'Not read' : pct(loan.ltvBps)}</strong>
            </p>
            <Bar value={loan.ltvBps === null ? 0 : loan.ltvBps / 100} mark={[Number(market.lltvBps) / 100, Number(market.liqLtvBps) / 100]} />
            <p className="nb-sheet__marks">
              <span>Limit {pct(market.lltvBps)}</span>
              <span>Liquidation {pct(market.liqLtvBps)}</span>
            </p>
          </div>
        )}
        {isConnected && overLoan && market.userCollateral > 0n && (
          <p className="nb-notice nb-notice--danger" role="alert">
            This is more than can be borrowed against your collateral now.
          </p>
        )}
        {isConnected && action === 'borrow' && market.userCollateral > 0n && (
          <label className="nb-check nb-check--boxed">
            <input type="checkbox" checked={accepted} disabled={busy} onChange={(e) => setAccepted(e.target.checked)} />
            <span>I understand my shares can be sold if the loan to value reaches {pct(market.liqLtvBps)}.</span>
          </label>
        )}

        <StepStatus step={step} twoSteps={withApproval} label={ACTION_SHORT[action]}
          chainId={LENDING_CHAIN_ID}
          next={
            step.phase === 'done' && action === 'depositCollateral' ? (
              <button type="button" className="nb-btn nb-btn--secondary nb-btn--block" onClick={() => choose('borrow')}>
                Go on to borrow
              </button>
            ) : null
          }
        />

        {!isConnected ? (
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" onClick={openSignIn}>
            Sign in
          </button>
        ) : (
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" onClick={() => void run()} disabled={blocked}>
            {busy ? 'In progress' : step.phase === 'failed' ? 'Try again' : willApprove && parsed > 0n ? `Approve and ${ACTION_SHORT[action].toLowerCase()}` : ACTION_SHORT[action]}
          </button>
        )}
        {isConnected && willApprove && parsed > 0n && !busy && (
          <p className="nb-hint">
            Two signatures: the approval that lets the market move this amount, then the action itself.
          </p>
        )}
      </section>
      <Notes />
    </div>
  );
}

const ACTION_SHORT: Record<LendingAction, string> = {
  depositCollateral: 'Post collateral',
  borrow: 'Borrow',
  repay: 'Repay',
  withdrawCollateral: 'Take collateral back',
  supply: 'Supply',
  withdraw: 'Withdraw',
};

/** The steps of one action as they go, and what went wrong in plain words. */
function StepStatus({ step, twoSteps, label, chainId, next }: { step: Step; twoSteps: boolean; label: string; chainId: number; next?: ReactNode }) {
  if (step.phase === 'idle') return null;
  const hash = 'hash' in step ? step.hash : undefined;
  const approving = step.phase === 'approve-sign' || step.phase === 'approve-wait';
  const failedAtApproval = step.phase === 'failed' && step.at === 'approval';
  const actionState: TxStep['state'] =
    step.phase === 'done' ? 'done' : step.phase === 'failed' ? (failedAtApproval ? 'waiting' : 'failed') : approving ? 'waiting' : 'active';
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
    state: actionState,
    note: step.phase === 'check' ? 'Checking with the market' : step.phase === 'action-wait' ? 'Waiting for confirmation' : 'Confirm in your wallet',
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
      {next}
    </div>
  );
}

/** What posting shares as collateral costs, said before anybody posts them, and what the share is. */
function Notes() {
  return (
    <div className="nb-fineprint">
      <p>
        While {SHARE_SYMBOL} is posted here as collateral it does not count for the premium paid for days of cover
        already gone: that part goes to the other holders of the vault. Shares in the redemption queue keep counting
        for you.
      </p>
      <p>{SHARE_DISCLAIMER}</p>
    </div>
  );
}

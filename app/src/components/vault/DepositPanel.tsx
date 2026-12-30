'use client';

import Link from 'next/link';
import { useId, useState } from 'react';
import { useAccount, useChainId, useReadContract } from 'wagmi';
import { AlertTriangle, Clock, Landmark, ShieldCheck, TrendingUp, X } from 'lucide-react';
import { NbDialog } from '@/components/nb/Dialog';
import { useSignIn } from '@/components/nb/SignIn';
import { TxSteps } from '@/components/nb/TxSteps';
import { TestDollarFaucet } from '@/components/deposit/TestDollarFaucet';
import { useExitHold } from '@/components/deposit/ExitHoldNotice';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import { useUSDCBalance, useMaxWithdraw } from '@/hooks/useVaultData';
import { useDepositFlow } from '@/hooks/useDepositFlow';
import { useExitCadence } from '@/hooks/useExitCadence';
import { useWithdrawFlow } from '@/hooks/useWithdrawFlow';
import { useLensLPStatus, LensDataStatus } from '@/hooks/useNextBlockLens';
import { SHARE_SYMBOL } from '@/lib/disclosure';
import { parseUSDC } from '@/lib/formatting';
import { formatDay } from '@/lib/nb/format';
import { explorerTx, plainTxError } from '@/lib/nb/tx';

const ZERO = '0x0000000000000000000000000000000000000000' as const;

/** The same five risks on the vault's Risk tab and, with the last two reworded, before a deposit. */
export const vaultRisks = (cadence: string | null) => [
  { title: 'Returns vary', body: 'The yield is an estimate and changes while cover runs.' },
  { title: 'Claims reduce value', body: 'A paid claim lowers the share price. You can lose capital.' },
  { title: 'Exits can wait', body: `Above the free cash, exits join the ${cadence ?? 'exit'} queue. They pause while a claim is open.` },
  { title: 'Not a bank deposit', body: 'The vault share is not a stablecoin and is not insured.' },
  { title: 'Contracts', body: 'Smart contracts can contain errors. Network: Base Sepolia testnet.' },
];

const depositRisks = (cadence: string | null) => {
  const [returns, claims, exits] = vaultRisks(cadence);
  return [
    { icon: TrendingUp, ...returns },
    { icon: AlertTriangle, ...claims },
    { icon: Clock, ...exits },
    { icon: Landmark, title: 'Not a bank deposit', body: `${SHARE_SYMBOL} is a vault share, not a stablecoin, and it is not insured.` },
    { icon: ShieldCheck, title: 'Approved investors only', body: 'For institutions and other qualified investors that pass verification.' },
  ];
};

const usdc = (amount: bigint) => (Number(amount) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 });

type Mode = 'deposit' | 'withdraw';

/**
 * Deposit and withdraw, beside every tab of a vault. A deposit is reviewed in a side sheet,
 * where the risks are confirmed before the wallet is asked for anything.
 */
export function DepositPanel({ vault, name, navText, now }: { vault: `0x${string}`; name: string; navText: string; now: number }) {
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { openSignIn } = useSignIn();
  const [mode, setMode] = useState<Mode>('deposit');
  const [text, setText] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [changed, setChanged] = useState<string | null>(null);
  const amountId = useId();

  const balance = useUSDCBalance(address);
  const directMax = useMaxWithdraw(vault, address);
  const lpStatus = useLensLPStatus(vault, address);
  const { data: lp, lensDeployed } = lpStatus;
  const positionRead = lensDeployed && lp !== undefined && lp.vaultStatus === LensDataStatus.AVAILABLE;
  const complianceRead = lensDeployed && lp !== undefined && lp.complianceStatus === LensDataStatus.AVAILABLE;
  // The chain decides who may deposit. When it has already said no, the panel leads to Get access.
  const notApproved = complianceRead && lp !== undefined && (!lp.whitelisted || lp.blocked || lp.kycExpired);
  const maxWithdraw = (positionRead ? lp.maxWithdraw : directMax.data) ?? 0n;
  const hold = useExitHold(vault);
  const cadence = useExitCadence([vault]);

  const amount = parseUSDC(text);
  const wallet = balance.data;
  const receiver = address ?? ZERO;

  const deposit = useDepositFlow({ vaultAddress: vault, amount, receiver, onSuccess: () => void balance.refetch() });
  const withdraw = useWithdrawFlow({ vaultAddress: vault, amount, receiver, owner: receiver, onSuccess: () => void balance.refetch() });

  const quote = useReadContract({
    address: vault,
    abi: INSURANCE_VAULT_ABI,
    functionName: 'previewDeposit',
    args: [amount],
    query: { enabled: mode === 'deposit' && amount > 0n },
  });
  const shares = typeof quote.data === 'bigint' ? (Number(quote.data) / 1e18).toLocaleString('en-US', { maximumFractionDigits: 2 }) : null;
  const receive =
    amount <= 0n ? '0' : mode === 'withdraw' ? `${usdc(amount)} USDC` : shares !== null ? `${shares} ${SHARE_SYMBOL}` : quote.isLoading ? 'Reading…' : 'Not read';

  const max = mode === 'deposit' ? wallet ?? 0n : maxWithdraw;
  const overMax = amount > max;
  const busy = withdraw.state === 'WITHDRAWING' || checking;

  // Money moves only on figures read now: this vault is asked again before anything is signed.
  const check = async (go: () => void) => {
    setChecking(true);
    setChanged(null);
    try {
      if (mode === 'deposit') {
        const [held, quoted] = await Promise.all([balance.refetch(), quote.refetch()]);
        if (held.data === undefined || held.isError || typeof quoted.data !== 'bigint' || quoted.isError) setChanged('The vault did not answer. Try again in a moment.');
        else if (amount <= held.data) go();
      } else {
        const [free] = await Promise.all([directMax.refetch(), lpStatus.refetch()]);
        if (typeof free.data !== 'bigint' || free.isError) setChanged('The vault did not answer. Try again in a moment.');
        else if (amount > free.data) setChanged(`The free cash of the vault has changed. Now ${usdc(free.data)} USDC can be paid at once.`);
        else go();
      }
    } finally {
      setChecking(false);
    }
  };

  const choose = (next: Mode) => {
    if (next === mode) return;
    setMode(next);
    setText('');
    setChanged(null);
    withdraw.reset();
  };

  const closeReview = () => {
    setReviewing(false);
    if (deposit.state === 'SUCCESS') setText('');
    if (deposit.state === 'SUCCESS' || deposit.state === 'ERROR') deposit.reset();
  };

  return (
    <section className="nb-card nb-dpanel" aria-label="Deposit and withdraw">
      <div className="nb-seg nb-seg--block" role="group" aria-label="Action">
        <button type="button" aria-pressed={mode === 'deposit'} onClick={() => choose('deposit')}>
          Deposit
        </button>
        <button type="button" aria-pressed={mode === 'withdraw'} onClick={() => choose('withdraw')}>
          Withdraw
        </button>
      </div>

      <div className="nb-field">
        <div className="nb-dpanel__label">
          <label className="nb-label" htmlFor={amountId}>
            Amount
          </label>
          {isConnected && (
            <span className="nb-hint nb-num">
              {mode === 'deposit' ? `Wallet: ${wallet === undefined ? '…' : usdc(wallet)} USDC` : `Available now: ${usdc(maxWithdraw)} USDC`}
            </span>
          )}
        </div>
        <div className="nb-amount">
          <input
            id={amountId}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={text}
            disabled={busy}
            onChange={(e) => {
              setChanged(null);
              setText(e.target.value.replace(/[^0-9.,]/g, ''));
            }}
          />
          <span className="nb-amount__unit">USDC</span>
          <button type="button" className="nb-max" disabled={!isConnected || max <= 0n || busy} onClick={() => setText((Number(max) / 1e6).toString())}>
            Max
          </button>
        </div>
        {isConnected && amount > 0n && overMax && (
          <p className="nb-error" role="alert">
            {mode === 'deposit' ? 'More than the USDC in your wallet.' : `More than can be paid now. Larger exits join the ${cadence ?? 'exit'} queue from your Portfolio.`}
          </p>
        )}
      </div>

      <dl className="nb-rows nb-dpanel__rows">
        <div>
          <dt>You receive</dt>
          <dd>{receive}</dd>
        </div>
        <div>
          <dt>NAV per share</dt>
          <dd>
            {navText} · {formatDay(now)}
          </dd>
        </div>
        <div>
          <dt>Exit</dt>
          <dd>At once to the floor, then {cadence ? `${cadence} windows` : 'by queue'}</dd>
        </div>
      </dl>

      {mode === 'withdraw' && hold.held && (
        <p className="nb-notice" role="status">
          {hold.paused
            ? 'This vault is paused. Nothing moves in or out for now.'
            : `Exits are paused while a claim is open${hold.holdUntil > 0n ? `, until ${formatDay(hold.holdUntil)} at the latest` : ''}.`}
        </p>
      )}

      {mode === 'withdraw' && withdraw.state !== 'IDLE' && (
        <>
          <TxSteps
            steps={[
              {
                label: 'Withdraw',
                state: withdraw.state === 'SUCCESS' ? 'done' : withdraw.state === 'ERROR' ? 'failed' : 'active',
                note: withdraw.txHash ? 'Waiting for confirmation' : 'Confirm in your wallet',
                href: withdraw.txHash ? explorerTx(chainId, withdraw.txHash) : null,
              },
            ]}
          />
          {withdraw.state === 'ERROR' && (
            <p className="nb-error" role="alert">
              {plainTxError(withdraw.error, 'Nothing was withdrawn.')}
            </p>
          )}
        </>
      )}

      {changed && (
        <p className="nb-notice" role="status">
          {changed}
        </p>
      )}

      {!isConnected ? (
        <button type="button" className="nb-btn nb-btn--primary nb-btn--block" onClick={openSignIn}>
          Sign in
        </button>
      ) : mode === 'deposit' ? (
        notApproved ? (
          <Link href="/app/apply" className="nb-btn nb-btn--primary nb-btn--block">
            Get access
          </Link>
        ) : (
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" disabled={amount <= 0n || overMax || checking} onClick={() => void check(() => setReviewing(true))}>
            {checking ? 'Reading the vault' : 'Review deposit'}
          </button>
        )
      ) : withdraw.state === 'SUCCESS' ? (
        <button
          type="button"
          className="nb-btn nb-btn--secondary nb-btn--block"
          onClick={() => {
            withdraw.reset();
            setText('');
          }}
        >
          Done
        </button>
      ) : (
        <button type="button" className="nb-btn nb-btn--primary nb-btn--block" disabled={amount <= 0n || overMax || hold.held || busy} onClick={() => void check(withdraw.startWithdraw)}>
          {checking ? 'Reading the vault' : withdraw.state === 'ERROR' ? 'Try again' : busy ? 'Withdrawing' : 'Withdraw'}
        </button>
      )}

      <p className="nb-dpanel__lock">
        <ShieldCheck size={16} aria-hidden="true" />
        Approved investors only, checked on chain
      </p>

      {isConnected && mode === 'deposit' && wallet === 0n && !notApproved && (
        <div className="nb-dpanel__faucet">
          <span className="nb-hint">No USDC in this wallet.</span>
          <TestDollarFaucet onMinted={() => void balance.refetch()} />
        </div>
      )}

      <DepositSheet
        open={reviewing}
        onClose={closeReview}
        name={name}
        cadence={cadence}
        amount={amount}
        receive={shares !== null ? `${shares} ${SHARE_SYMBOL}` : null}
        flow={deposit}
        chainId={chainId}
      />
    </section>
  );
}

/**
 * "Before you deposit": the amount, five risks, one confirmation. After it, the two
 * transactions of the deposit are followed here, where they were started.
 */
function DepositSheet({
  open,
  onClose,
  name,
  cadence,
  amount,
  receive,
  flow,
  chainId,
}: {
  open: boolean;
  onClose: () => void;
  name: string;
  /** how often the queue of the vault pays, as read from it; null when not read */
  cadence: string | null;
  amount: bigint;
  receive: string | null;
  flow: ReturnType<typeof useDepositFlow>;
  chainId: number;
}) {
  const titleId = useId();
  const [accepted, setAccepted] = useState(false);
  const started = flow.state !== 'IDLE';
  const done = flow.state === 'SUCCESS';
  const failed = flow.state === 'ERROR';
  // Which of the two transactions a failure belongs to: the deposit one only once it was sent.
  const failedAtDeposit = failed && Boolean(flow.depositHash);

  const close = () => {
    setAccepted(false);
    onClose();
  };

  return (
    <NbDialog open={open} onClose={close} variant="sheet" labelledBy={titleId}>
      <div className="nb-dialog__head">
        <h2 id={titleId} className="nb-dialog__title">
          {done ? 'Deposit complete' : 'Before you deposit'}
        </h2>
        <button type="button" className="nb-icon-btn" aria-label="Close" onClick={close}>
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      <div className="nb-tile nb-dsheet__sum">
        <strong>{usdc(amount)} USDC</strong>
        <span>
          into {name}
          {receive ? ` · you receive ${receive}` : ''}
        </span>
      </div>

      {!started ? (
        <>
          <ul className="nb-dsheet__risks">
            {depositRisks(cadence).map((risk) => (
              <li key={risk.title}>
                <span className="nb-dsheet__icon" aria-hidden="true">
                  <risk.icon size={18} />
                </span>
                <span>
                  <strong>{risk.title}</strong>
                  <span>{risk.body}</span>
                </span>
              </li>
            ))}
          </ul>
          <label className="nb-check nb-check--boxed">
            <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
            <span>I confirm I am a qualified investor and I accept these risks.</span>
          </label>
        </>
      ) : (
        <div className="nb-dsheet__progress">
          <TxSteps
            steps={[
              {
                label: 'Approve USDC',
                state: flow.state === 'APPROVING' ? 'active' : failed && !failedAtDeposit && !flow.approveHash ? 'failed' : failed && !failedAtDeposit ? 'failed' : 'done',
                note: flow.approveHash ? 'Waiting for confirmation' : 'Confirm in your wallet',
                href: flow.approveHash ? explorerTx(chainId, flow.approveHash) : null,
              },
              {
                label: 'Deposit',
                state: done ? 'done' : flow.state === 'DEPOSITING' ? 'active' : failedAtDeposit ? 'failed' : 'waiting',
                note: flow.depositHash ? 'Waiting for confirmation' : 'Confirm in your wallet',
                href: flow.depositHash ? explorerTx(chainId, flow.depositHash) : null,
              },
            ]}
          />
          {failed && (
            <p className="nb-notice nb-notice--danger" role="alert">
              {plainTxError(flow.error, 'Nothing was deposited.')}
            </p>
          )}
          {done && <p className="nb-muted">Your shares are in your wallet. The position is in your Portfolio.</p>}
        </div>
      )}

      <div className="nb-sheet__foot">
        {done ? (
          <>
            <Link href="/app/portfolio" className="nb-btn nb-btn--primary nb-btn--block">
              Go to Portfolio
            </Link>
            <button type="button" className="nb-btn nb-btn--secondary nb-btn--block" onClick={close}>
              Close
            </button>
          </>
        ) : failed ? (
          <>
            <button type="button" className="nb-btn nb-btn--primary nb-btn--block" onClick={flow.startDeposit}>
              Try again
            </button>
            <button type="button" className="nb-btn nb-btn--secondary nb-btn--block" onClick={close}>
              Back
            </button>
          </>
        ) : (
          <>
            <button type="button" className="nb-btn nb-btn--primary nb-btn--block" disabled={!accepted || started || amount <= 0n} onClick={flow.startDeposit}>
              {started ? 'Depositing' : 'Confirm deposit'}
            </button>
            <button type="button" className="nb-btn nb-btn--secondary nb-btn--block" onClick={close}>
              Back
            </button>
          </>
        )}
      </div>
    </NbDialog>
  );
}

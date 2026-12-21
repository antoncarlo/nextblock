'use client';

import { useId, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { TxSteps } from '@/components/nb/TxSteps';
import type { TxSequence } from '@/hooks/useTxSequence';
import { explorerTx, plainTxError } from '@/lib/nb/tx';

/** "60,000" from USDC with six decimals. */
export const usdcText = (amount: bigint) => (Number(amount) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 });

/** "150,000" from shares with the given decimals. */
export const sharesText = (shares: bigint, decimals = 18) => (Number(shares) / 10 ** decimals).toLocaleString('en-US', { maximumFractionDigits: 2 });

/** The top of a sheet: the way back, what it does, and on which vault. */
export function SheetHead({ titleId, title, vault, onClose }: { titleId: string; title: string; vault: string; onClose: () => void }) {
  return (
    <>
      <button type="button" className="nb-sheet__back" onClick={onClose}>
        <ArrowLeft size={18} aria-hidden="true" />
        Back
      </button>
      <h2 id={titleId} className="nb-dialog__title">
        {title}
      </h2>
      <p className="nb-sheet__vault">{vault}</p>
    </>
  );
}

/** One amount in USDC, with what limits it said next to the label. */
export function AmountField({
  label,
  hint,
  value,
  onChange,
  onMax,
  disabled,
  error,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (next: string) => void;
  onMax?: () => void;
  disabled?: boolean;
  error?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="nb-field nb-sheet__field">
      <div className="nb-dpanel__label">
        <label className="nb-label" htmlFor={id}>
          {label}
        </label>
        {hint && <span className="nb-hint nb-num">{hint}</span>}
      </div>
      <div className="nb-amount">
        <input id={id} inputMode="decimal" autoComplete="off" placeholder="0" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value.replace(/[^0-9.,]/g, ''))} />
        <span className="nb-amount__unit">USDC</span>
        {onMax && (
          <button type="button" className="nb-max" disabled={disabled} onClick={onMax}>
            Max
          </button>
        )}
      </div>
      {error && (
        <p className="nb-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The transactions of a sheet as they go, and what went wrong in plain words. */
export function SequenceProgress({
  seq,
  chainId,
  reasons,
  nothing,
}: {
  seq: TxSequence;
  chainId: number;
  /** the refusals this sheet can explain, by the name the contract gives them */
  reasons: Readonly<Record<string, string>>;
  /** what stayed as it was, said after a failure */
  nothing: string;
}) {
  if (seq.status === 'idle') return null;
  const failure = seq.failure;
  const firstFailed = seq.steps.findIndex((s) => s.state === 'failed');
  const said =
    failure === null
      ? null
      : failure.errorName && reasons[failure.errorName]
        ? reasons[failure.errorName]!
        : failure.reverted
          ? 'The transaction was refused on chain. ' + (firstFailed > 0 ? 'The steps marked done went through.' : nothing)
          : plainTxError(failure.message, firstFailed > 0 ? 'The steps marked done went through.' : nothing);
  return (
    <div className="nb-dsheet__progress">
      <TxSteps
        steps={seq.steps.map((s) => ({
          label: s.label,
          state: s.state,
          note: s.sent ? 'Waiting for confirmation' : 'Confirm in your wallet',
          href: s.hash ? explorerTx(chainId, s.hash) : null,
        }))}
      />
      {said && (
        <p className="nb-notice nb-notice--danger" role="alert">
          {said}
        </p>
      )}
    </div>
  );
}

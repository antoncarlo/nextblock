'use client';

import { useState } from 'react';
import { useAccount, useReadContract } from 'wagmi';
import { keccak256, stringToHex, parseUnits } from 'viem';
import { CLAIM_MANAGER_ABI, PORTFOLIO_REGISTRY_ABI, PREMIUM_DISTRIBUTOR_ABI } from '@/config/contracts';
import { PREMIUM_TEXT, claimAfterOffset, mayKnowWhatIsOwed } from '@/lib/premium/owed';
import { useAddresses } from '@/hooks/useAddresses';
import { formatDate } from '@/hooks/usePortfolioRegistry';
import { describeFiling, judgeFiling, lossTimeFromInput } from '@/lib/claims/filing';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import {
  useAllClaims,
  ClaimType,
  ClaimStatus,
  CLAIM_STATUS_LABEL,
  formatUsdc,
  type ClaimView,
} from '@/hooks/useClaimLifecycle';
import { useClaimActions } from '@/hooks/useClaimActions';
import { Empty, Status } from '@/components/nb/ui';
import { formatDay } from '@/lib/nb/format';
import { usePaged } from '@/components/workspace/parts';

/**
 * Claim lifecycle panel: the institutional separation of powers rendered as a
 * role-aware queue. The connected wallet only sees the actions its on-chain
 * role can perform (cedant submit; sentinel dispute/freeze; committee
 * resolve/approve/reject; anyone attach assessment and execute payout). All
 * data comes from the canonical NextBlockLens read model; nothing privileged
 * is reachable from this UI without the corresponding on-chain role.
 */
export function ClaimLifecyclePanel() {
  const { isConnected } = useAccount();
  const access = useProtocolAccess();
  const { lensDeployed, claims, isLoading, count, refetch } = useAllClaims();
  const actions = useClaimActions(() => refetch());

  const [scope, setScope] = useState<'open' | 'all'>('open');
  const listed = scope === 'open' ? claims.filter((c) => c.status !== ClaimStatus.PAID && c.status !== ClaimStatus.REJECTED) : claims;
  const { shown, more } = usePaged(listed, 10);

  if (!lensDeployed) {
    return (
      <section className="nb-card">
        <Empty title="Claims cannot be read on this network yet" />
      </section>
    );
  }

  return (
    <section className="nb-card" aria-labelledby="claims-steps">
      <div className="nb-card__head nb-card__head--wrap">
        <h2 id="claims-steps" className="nb-h2">
          Claims, step by step
        </h2>
        {isConnected && (
          <div className="nb-seg" role="group" aria-label="Which claims">
            <button type="button" aria-pressed={scope === 'open'} onClick={() => setScope('open')}>
              Open
            </button>
            <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
              All {count}
            </button>
          </div>
        )}
      </div>
      <p className="nb-card__lead">
        A claim goes from filed to paid on chain. The automated assessment only advises, a claim can be disputed or
        frozen while it is open, and it is paid only after it is approved. The vault pays it.
      </p>

      <div className="nb-stack nb-stack--tight">
        {actions.isWrongChain && (
          <p className="nb-notice" role="status">
            Switch your wallet to Base Sepolia to act on claims.
          </p>
        )}
        {actions.error && (
          <p className="nb-notice nb-notice--danger" role="alert">
            {actions.error}
          </p>
        )}
        {actions.isSuccess && (
          <p className="nb-notice" role="status">
            Confirmed on chain.
          </p>
        )}

        {access.isCedant && <SubmitClaimForm actions={actions} />}

        {!isConnected ? (
          <Empty title="Sign in to follow claims and act on them" />
        ) : isLoading && claims.length === 0 ? (
          <span className="nb-skel" style={{ height: 96 }} aria-hidden="true" />
        ) : listed.length === 0 ? (
          <Empty title={claims.length === 0 ? 'No claim has been filed yet' : 'No claim is open now'} />
        ) : (
          <>
            <ul className="nb-claims">
              {shown.map((c) => (
                <ClaimRow key={c.claimId.toString()} claim={c} access={access} actions={actions} />
              ))}
            </ul>
            {more}
          </>
        )}
      </div>
    </section>
  );
}

type Actions = ReturnType<typeof useClaimActions>;
type Access = ReturnType<typeof useProtocolAccess>;

function SubmitClaimForm({ actions }: { actions: Actions }) {
  const [vault, setVault] = useState('');
  const [portfolioId, setPortfolioId] = useState('');
  const [amount, setAmount] = useState('');
  const [claimType, setClaimType] = useState<ClaimType>(ClaimType.NON_PARAMETRIC);
  const [evidence, setEvidence] = useState('');
  // The date of the loss, and the moment it was last entered: the form judges the
  // filing against the clock as it stood then, the contract against the block.
  const [lossInput, setLossInput] = useState('');
  const [checkedAt, setCheckedAt] = useState(0n);

  const evmAddress = /^0x[0-9a-fA-F]{40}$/;
  const hasPortfolio = portfolioId.trim() !== '';

  const { claimManager, portfolioRegistry } = useAddresses();

  // A claim states when the loss happened, and is filed while the cover is in force or
  // within the filing period from the loss. The period is read from the claim manager:
  // one deployed before the rule does not answer, and takes the claim without a date.
  const period = useReadContract({
    address: claimManager,
    abi: CLAIM_MANAGER_ABI,
    functionName: 'FILING_PERIOD',
    query: { enabled: Boolean(claimManager) },
  });
  const filingPeriod = typeof period.data === 'bigint' ? period.data : undefined;
  const dated = filingPeriod !== undefined;
  const cover = useReadContract({
    address: portfolioRegistry,
    abi: PORTFOLIO_REGISTRY_ABI,
    functionName: 'getPortfolio',
    args: [hasPortfolio ? BigInt(portfolioId) : 0n],
    query: { enabled: Boolean(portfolioRegistry) && dated && hasPortfolio },
  });
  const coverDates = cover.data as { inceptionTime: bigint; expiryTime: bigint } | undefined;
  const lossTime = lossTimeFromInput(lossInput);
  const verdict =
    dated && coverDates && lossTime !== null && checkedAt > 0n
      ? judgeFiling({
          lossTime,
          now: checkedAt,
          inception: coverDates.inceptionTime,
          expiry: coverDates.expiryTime,
          filingPeriod,
        })
      : undefined;
  const filingDays = filingPeriod !== undefined ? Number(filingPeriod / 86_400n) : 0;

  const valid =
    evmAddress.test(vault) &&
    hasPortfolio &&
    Number(amount) > 0 &&
    evidence.trim() !== '' &&
    (!dated || (lossTime !== null && verdict?.inTime !== false));

  // The parametric path is granted to a portfolio by the protocol, never chosen by the
  // cedant: the option appears only when the contract says this portfolio has it. If the
  // answer cannot be read, the claim is filed on the ordinary path.
  const eligibility = useReadContract({
    address: claimManager,
    abi: CLAIM_MANAGER_ABI,
    functionName: 'parametricEligible',
    args: [portfolioId.trim() === '' ? 0n : BigInt(portfolioId)],
    query: { enabled: Boolean(claimManager) && portfolioId.trim() !== '' },
  });
  const parametricAllowed = eligibility.data === true;
  const chosenType = parametricAllowed ? claimType : ClaimType.NON_PARAMETRIC;

  const submit = () => {
    if (!valid) return;
    const evidenceHash = keccak256(stringToHex(evidence.trim()));
    actions.submitClaim(
      vault as `0x${string}`,
      BigInt(portfolioId),
      parseUnits(amount, 6),
      chosenType,
      evidenceHash,
      dated && lossTime !== null ? lossTime : undefined,
    );
  };

  const pending = actions.isPending || actions.isConfirming;

  return (
    <div className="nb-subcard">
      <h3 className="nb-h3">File a claim</h3>
      <div className="nb-fields">
        <div className="nb-field">
          <label className="nb-label" htmlFor="claim-vault">
            Vault address
          </label>
          <input id="claim-vault" className="nb-input" value={vault} onChange={(e) => setVault(e.target.value)} placeholder="0x" autoComplete="off" spellCheck={false} />
        </div>
        <div className="nb-field">
          <label className="nb-label" htmlFor="claim-portfolio">
            Portfolio number
          </label>
          <input id="claim-portfolio" className="nb-input" inputMode="numeric" value={portfolioId} onChange={(e) => setPortfolioId(e.target.value.replace(/[^0-9]/g, ''))} />
        </div>
        <div className="nb-field">
          <label className="nb-label" htmlFor="claim-amount">
            Amount claimed, in USDC
          </label>
          <input id="claim-amount" className="nb-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="nb-field">
          <label className="nb-label" htmlFor="claim-path">
            How it is decided
          </label>
          <select id="claim-path" className="nb-input" value={chosenType} onChange={(e) => setClaimType(Number(e.target.value) as ClaimType)}>
            <option value={ClaimType.NON_PARAMETRIC}>Ordinary: assessment, then a dispute window</option>
            {parametricAllowed && <option value={ClaimType.PARAMETRIC}>Parametric: objective trigger, one day to dispute</option>}
          </select>
        </div>
        <div className="nb-field nb-field--wide">
          <label className="nb-label" htmlFor="claim-evidence">
            Reference of the evidence
          </label>
          <input id="claim-evidence" className="nb-input" value={evidence} onChange={(e) => setEvidence(e.target.value)} />
          <p className="nb-hint">Its fingerprint is recorded on chain, not the text.</p>
        </div>
        {dated && (
          <div className="nb-field nb-field--wide">
            <label className="nb-label" htmlFor="claim-loss">
              Date and time of the loss
            </label>
            <input
              id="claim-loss"
              className="nb-input"
              type="datetime-local"
              value={lossInput}
              onChange={(e) => {
                setLossInput(e.target.value);
                setCheckedAt(BigInt(Math.floor(Date.now() / 1000)));
              }}
            />
            <p className="nb-hint">
              A claim is filed while the cover is in force, or in any case within {filingDays} days from the date of
              the loss. The loss must have happened during the cover.
              {coverDates && hasPortfolio ? ` This cover runs from ${formatDate(coverDates.inceptionTime)} to ${formatDate(coverDates.expiryTime)}.` : ''}
            </p>
          </div>
        )}
      </div>
      {verdict && (
        <p className={verdict.inTime ? 'nb-notice' : 'nb-notice nb-notice--danger'} role="status">
          {describeFiling(verdict, formatDate, filingDays)}
        </p>
      )}
      <div>
        <button type="button" className="nb-btn nb-btn--primary" onClick={submit} disabled={!valid || pending}>
          {pending ? 'Filing' : 'File the claim'}
        </button>
      </div>
    </div>
  );
}

function ClaimRow({ claim, access, actions }: { claim: ClaimView; access: Access; actions: Actions }) {
  const [reason, setReason] = useState('');
  const [approveAmount, setApproveAmount] = useState('');
  const pending = actions.isPending || actions.isConfirming;

  // The date of the loss the cedant stated on filing. A claim manager deployed before
  // the filing rule has none, and then nothing is shown.
  const { claimManager } = useAddresses();
  const loss = useReadContract({
    address: claimManager,
    abi: CLAIM_MANAGER_ABI,
    functionName: 'lossTimeOf',
    args: [claim.claimId],
    query: { enabled: Boolean(claimManager) },
  });
  const lossTime = typeof loss.data === 'bigint' && loss.data > 0n ? loss.data : undefined;

  // A cedant that still owes premium is paid the claim less what it owes. The
  // contract says how much it would keep now; a deployment before the rule
  // has no such view and keeps nothing.
  const { premiumDistributor } = useAddresses();
  const viewer = useAccount().address;
  const offsetRead = useReadContract({
    address: premiumDistributor,
    abi: PREMIUM_DISTRIBUTOR_ABI,
    functionName: 'claimOffset',
    args: [claim.portfolioId, claim.approvedAmount],
    query: {
      enabled:
        Boolean(premiumDistributor) &&
        claim.status === ClaimStatus.APPROVED &&
        claim.approvedAmount > 0n &&
        mayKnowWhatIsOwed({
          viewer,
          cedant: claim.claimant,
          isOwner: access.isOwner,
          isCommittee: access.isCommittee,
        }),
      retry: false,
    },
  });
  const offset =
    typeof offsetRead.data === 'bigint' && offsetRead.data > 0n
      ? claimAfterOffset(claim.approvedAmount, offsetRead.data)
      : undefined;

  const canAttach = claim.status === ClaimStatus.SUBMITTED && claim.hasAssessment;
  const canExecute = claim.status === ClaimStatus.APPROVED;
  const committeeCanApprove =
    access.isCommittee &&
    !claim.frozen &&
    // Every claim waits its dispute window; a parametric one needs no assessment.
    claim.disputeWindowElapsed &&
    (claim.claimType === ClaimType.PARAMETRIC
      ? claim.status === ClaimStatus.SUBMITTED || claim.status === ClaimStatus.ASSESSED
      : claim.status === ClaimStatus.ASSESSED);
  const committeeCanReject =
    access.isCommittee && claim.status !== ClaimStatus.PAID && claim.status !== ClaimStatus.REJECTED;
  const sentinelCanDispute =
    access.isSentinel && (claim.status === ClaimStatus.SUBMITTED || claim.status === ClaimStatus.ASSESSED);

  const word = CLAIM_STATUS_LABEL[claim.status];
  const tone = claim.status === ClaimStatus.REJECTED || claim.status === ClaimStatus.DISPUTED ? 'danger' : claim.status === ClaimStatus.PAID || claim.status === ClaimStatus.APPROVED ? 'positive' : 'neutral';
  const id = claim.claimId.toString();

  return (
    <li className="nb-subcard">
      <div className="nb-card__head nb-card__head--wrap nb-card__head--flush">
        <h3 className="nb-h3">
          Claim #{id}
          <span className="nb-hint">
            {' '}
            on portfolio {claim.portfolioId.toString()}, {claim.claimType === ClaimType.PARAMETRIC ? 'parametric' : 'ordinary'}
          </span>
        </h3>
        <Status tone={tone}>{word}</Status>
      </div>

      <dl className="nb-facts-grid">
        <div>
          <dt>Claimed</dt>
          <dd>{formatUsdc(claim.requestedAmount)} USDC</dd>
        </div>
        <div>
          <dt>Approved</dt>
          <dd>{claim.approvedAmount > 0n ? formatUsdc(claim.approvedAmount) + ' USDC' : 'Not yet'}</dd>
        </div>
        <div>
          <dt>Challenge window</dt>
          <dd>{claim.disputeWindowElapsed ? 'Over' : 'Open'}</dd>
        </div>
        <div>
          <dt>Assessment</dt>
          <dd>{claim.hasAssessment ? `Score ${(claim.assessmentScoreBps / 100).toFixed(0)} of 100` : 'None yet'}</dd>
        </div>
        {lossTime !== undefined && (
          <div>
            <dt>Loss dated</dt>
            <dd>{formatDay(lossTime)}</dd>
          </div>
        )}
        {(claim.frozen || claim.anomalous) && (
          <div>
            <dt>Flags</dt>
            <dd>{[claim.frozen ? 'Frozen' : null, claim.anomalous ? 'Flagged as unusual' : null].filter(Boolean).join(', ')}</dd>
          </div>
        )}
      </dl>

      {offset && (
        <p className="nb-notice" role="status">
          {PREMIUM_TEXT.offsetNote} Kept as premium: {formatUsdc(offset.kept)} USDC. Paid to the Reinsurer: {formatUsdc(offset.paid)} USDC.
        </p>
      )}

      {(canAttach || canExecute || (access.isSentinel && claim.status !== ClaimStatus.PAID && claim.status !== ClaimStatus.REJECTED) || (access.isCommittee && claim.status === ClaimStatus.DISPUTED)) && (
        <div className="nb-actions nb-actions--flush">
          {/* Open to anyone */}
          {canAttach && <ActionButton label="Attach the assessment" onClick={() => actions.attachAssessment(claim.claimId)} disabled={pending} />}
          {canExecute && <ActionButton label="Pay the claim" onClick={() => actions.executeClaim(claim.claimId)} disabled={pending} primary />}

          {/* Governance watch */}
          {access.isSentinel && claim.status !== ClaimStatus.PAID && claim.status !== ClaimStatus.REJECTED && !claim.frozen && (
            <ActionButton label="Freeze" onClick={() => actions.freezeClaim(claim.claimId)} disabled={pending} />
          )}
          {access.isSentinel && claim.frozen && claim.status !== ClaimStatus.DISPUTED && (
            <ActionButton label="Unfreeze" onClick={() => actions.unfreezeClaim(claim.claimId)} disabled={pending} />
          )}

          {/* Deciding a standing dispute */}
          {access.isCommittee && claim.status === ClaimStatus.DISPUTED && (
            <>
              <ActionButton label="Uphold the dispute and reject" onClick={() => actions.resolveDispute(claim.claimId, true)} disabled={pending} />
              <ActionButton label="Return to assessed" onClick={() => actions.resolveDispute(claim.claimId, false)} disabled={pending} />
            </>
          )}
        </div>
      )}

      {sentinelCanDispute && (
        <ReasonAction
          id={'dispute-' + id}
          field="Reason for the dispute"
          label="Dispute"
          value={reason}
          onChange={setReason}
          disabled={pending}
          onSubmit={() => actions.disputeClaim(claim.claimId, reason.trim() || 'sentinel dispute')}
        />
      )}

      {committeeCanApprove && (
        <div className="nb-inline-form">
          <div className="nb-field">
            <label className="nb-label" htmlFor={'approve-' + id}>
              Amount to approve, up to {formatUsdc(claim.requestedAmount)} USDC
            </label>
            <input id={'approve-' + id} className="nb-input" inputMode="decimal" value={approveAmount} onChange={(e) => setApproveAmount(e.target.value)} />
          </div>
          <ActionButton label="Approve" primary disabled={pending || Number(approveAmount) <= 0} onClick={() => actions.approveClaim(claim.claimId, parseUnits(approveAmount || '0', 6))} />
        </div>
      )}

      {committeeCanReject && (
        <ReasonAction
          id={'reject-' + id}
          field="Reason for the rejection"
          label="Reject"
          value={reason}
          onChange={setReason}
          disabled={pending}
          onSubmit={() => actions.rejectClaim(claim.claimId, reason.trim() || 'claim documents not accepted')}
        />
      )}
    </li>
  );
}

function ActionButton({ label, onClick, disabled, primary }: { label: string; onClick: () => void; disabled?: boolean; primary?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={primary ? 'nb-btn nb-btn--primary nb-btn--sm' : 'nb-btn nb-btn--secondary nb-btn--sm'}>
      {label}
    </button>
  );
}

function ReasonAction({
  id,
  field,
  label,
  value,
  onChange,
  onSubmit,
  disabled,
}: {
  id: string;
  field: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="nb-inline-form">
      <div className="nb-field">
        <label className="nb-label" htmlFor={id}>
          {field}
        </label>
        <input id={id} className="nb-input" value={value} onChange={(e) => onChange(e.target.value)} />
      </div>
      <ActionButton label={label} onClick={onSubmit} disabled={disabled} />
    </div>
  );
}

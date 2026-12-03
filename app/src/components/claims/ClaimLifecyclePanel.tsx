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
  CLAIM_STATUS_COLOR,
  formatUsdc,
  type ClaimView,
} from '@/hooks/useClaimLifecycle';
import { useClaimActions } from '@/hooks/useClaimActions';
import { DataSourceBadge } from '@/components/shared/DataSourceBadge';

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

  if (!lensDeployed) {
    return (
      <Card>
        <Header />
        <p className="mt-3 text-xs text-red-700">
          NextBlockLens not deployed on this network. No claim data is shown by design.
        </p>
      </Card>
    );
  }

  return (
    <Card>
      <Header />
      <p className="mb-4 text-xs text-gray-500">
        Submitted to Paid follows the on-chain ClaimManager: AI assessment is advisory only,
        the Sentinel may dispute or freeze, and the Claims Committee is the sole approval
        authority. The vault is the only payout executor.
      </p>

      {actions.isWrongChain && (
        <div className="mb-3 p-3 text-xs font-medium glass-note glass-note-warn">
          Please switch to Base Sepolia (chain 84532) to act on claims.
        </div>
      )}
      {actions.error && (
        <div className="mb-3 p-3 text-xs glass-note glass-note-error">{actions.error}</div>
      )}
      {actions.isSuccess && (
        <div className="mb-3 p-3 text-xs glass-note glass-note-ok">
          Transaction confirmed.
        </div>
      )}

      {access.isCedant && <SubmitClaimForm actions={actions} />}

      {!isConnected && (
        <p className="text-xs text-gray-400">Connect a wallet to view and act on claims.</p>
      )}

      {isConnected && (
        <div className="mt-4 space-y-3">
          <p className="text-xs text-gray-500">{count} claim(s) on record</p>
          {isLoading && claims.length === 0 && (
            <p className="text-xs text-gray-400">Loading claims...</p>
          )}
          {!isLoading && claims.length === 0 && (
            <p className="text-xs text-gray-400">No claims submitted yet.</p>
          )}
          {claims.map(c => (
            <ClaimRow key={c.claimId.toString()} claim={c} access={access} actions={actions} />
          ))}
        </div>
      )}
    </Card>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="p-6 glass">{children}</div>;
}

function Header() {
  return (
    <div className="mb-1 flex items-center justify-between">
      <h3 className="text-sm font-semibold text-gray-900">Claim Lifecycle</h3>
      <DataSourceBadge source="onchain" title="Claims read from NextBlockLens" />
    </div>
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
    <div className="mb-4 p-4 glass-tile">
      <p className="mb-3 text-xs font-semibold text-gray-700">Submit a claim (Cedant)</p>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        <input
          value={vault}
          onChange={e => setVault(e.target.value)}
          placeholder="Vault address 0x..."
          className="rounded-lg border border-gray-200 px-3 py-2 text-xs"
        />
        <input
          value={portfolioId}
          onChange={e => setPortfolioId(e.target.value.replace(/[^0-9]/g, ''))}
          placeholder="Portfolio id"
          className="rounded-lg border border-gray-200 px-3 py-2 text-xs"
        />
        <input
          value={amount}
          onChange={e => setAmount(e.target.value)}
          placeholder="Requested amount (USDC)"
          className="rounded-lg border border-gray-200 px-3 py-2 text-xs"
        />
        <select
          value={chosenType}
          onChange={e => setClaimType(Number(e.target.value) as ClaimType)}
          aria-label="Claim path"
          className="rounded-lg border border-gray-200 px-3 py-2 text-xs"
        >
          <option value={ClaimType.NON_PARAMETRIC}>Ordinary (assessment and challenge window)</option>
          {parametricAllowed && (
            <option value={ClaimType.PARAMETRIC}>Parametric (objective trigger, one-day challenge window)</option>
          )}
        </select>
        <input
          value={evidence}
          onChange={e => setEvidence(e.target.value)}
          placeholder="Evidence reference (hashed on submit)"
          className="md:col-span-2 rounded-lg border border-gray-200 px-3 py-2 text-xs"
        />
        {dated && (
          <label className="md:col-span-2 flex flex-col gap-1 text-xs text-gray-700">
            Date and time of the loss
            <input
              type="datetime-local"
              value={lossInput}
              onChange={e => {
                setLossInput(e.target.value);
                setCheckedAt(BigInt(Math.floor(Date.now() / 1000)));
              }}
              className="rounded-lg border border-gray-200 px-3 py-2 text-xs"
            />
          </label>
        )}
      </div>
      {dated && (
        <p className="mt-2 text-[11px] leading-snug text-gray-500">
          A claim is filed while the cover is in force, or in any case within {filingDays} days from the
          date of the loss. The loss must have happened during the cover.
          {coverDates && hasPortfolio
            ? ` This cover runs from ${formatDate(coverDates.inceptionTime)} to ${formatDate(coverDates.expiryTime)}.`
            : ''}
        </p>
      )}
      {verdict && (
        <p
          className={`mt-2 p-2 text-xs glass-note ${verdict.inTime ? 'glass-note-ok' : 'glass-note-warn'}`}
          role="status"
        >
          {describeFiling(verdict, formatDate, filingDays)}
        </p>
      )}
      <button
        type="button"
        onClick={submit}
        disabled={!valid || pending}
        className="mt-3 text-xs glass-btn glass-btn-primary glass-btn-sm"
      >
        {pending ? 'Submitting...' : 'Submit claim'}
      </button>
    </div>
  );
}

function ClaimRow({ claim, access, actions }: { claim: ClaimView; access: Access; actions: Actions }) {
  const [reason, setReason] = useState('');
  const [approveAmount, setApproveAmount] = useState('');
  const sc = CLAIM_STATUS_COLOR[claim.status];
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
    // Every claim waits its challenge window; a parametric one needs no assessment.
    claim.disputeWindowElapsed &&
    (claim.claimType === ClaimType.PARAMETRIC
      ? claim.status === ClaimStatus.SUBMITTED || claim.status === ClaimStatus.ASSESSED
      : claim.status === ClaimStatus.ASSESSED);
  const committeeCanReject =
    access.isCommittee && claim.status !== ClaimStatus.PAID && claim.status !== ClaimStatus.REJECTED;
  const sentinelCanDispute =
    access.isSentinel && (claim.status === ClaimStatus.SUBMITTED || claim.status === ClaimStatus.ASSESSED);

  return (
    <div className="rounded-lg border border-gray-100 p-4">
      <div className="flex items-center justify-between">
        <div>
          <span className="text-sm font-semibold text-gray-900">Claim #{claim.claimId.toString()}</span>
          <span className="ml-2 text-xs text-gray-400">
            portfolio {claim.portfolioId.toString()} ·{' '}
            {claim.claimType === ClaimType.PARAMETRIC ? 'parametric' : 'non-parametric'}
          </span>
        </div>
        <span
          className="rounded-full px-2 py-0.5 text-xs font-semibold"
          style={{ background: sc.bg, color: sc.color }}
        >
          {CLAIM_STATUS_LABEL[claim.status]}
        </span>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-xs text-gray-600 md:grid-cols-3">
        <span>Requested: ${formatUsdc(claim.requestedAmount)}</span>
        <span>Approved: ${formatUsdc(claim.approvedAmount)}</span>
        <span>Dispute window: {claim.disputeWindowElapsed ? 'elapsed' : 'active'}</span>
        <span>Frozen: {claim.frozen ? 'yes' : 'no'}</span>
        {lossTime !== undefined && <span>Loss dated: {formatDate(lossTime)}</span>}
        <span>Assessment: {claim.hasAssessment ? `score ${claim.assessmentScoreBps}bps` : 'none'}</span>
        <span className={claim.anomalous ? 'font-semibold text-red-700' : ''}>
          Anomaly: {claim.anomalous ? 'flagged' : 'no'}
        </span>
      </div>

      {offset && (
        <p className="mt-3 p-2 text-xs leading-5 glass-note glass-note-warn" role="status">
          {PREMIUM_TEXT.offsetNote} Kept as premium: ${formatUsdc(offset.kept)}. Paid to the cedant: $
          {formatUsdc(offset.paid)}.
        </p>
      )}

      {/* Permissionless lifecycle helpers */}
      <div className="mt-3 flex flex-wrap gap-2">
        {canAttach && (
          <ActionButton label="Attach assessment" onClick={() => actions.attachAssessment(claim.claimId)} disabled={pending} />
        )}
        {canExecute && (
          <ActionButton label="Execute payout" onClick={() => actions.executeClaim(claim.claimId)} disabled={pending} primary />
        )}

        {/* Sentinel */}
        {access.isSentinel && claim.status !== ClaimStatus.PAID && claim.status !== ClaimStatus.REJECTED && !claim.frozen && (
          <ActionButton label="Freeze" onClick={() => actions.freezeClaim(claim.claimId)} disabled={pending} />
        )}
        {access.isSentinel && claim.frozen && claim.status !== ClaimStatus.DISPUTED && (
          <ActionButton label="Unfreeze" onClick={() => actions.unfreezeClaim(claim.claimId)} disabled={pending} />
        )}

        {/* Committee: resolve a standing dispute */}
        {access.isCommittee && claim.status === ClaimStatus.DISPUTED && (
          <>
            <ActionButton label="Uphold dispute (reject)" onClick={() => actions.resolveDispute(claim.claimId, true)} disabled={pending} />
            <ActionButton label="Return to assessed" onClick={() => actions.resolveDispute(claim.claimId, false)} disabled={pending} />
          </>
        )}
      </div>

      {/* Sentinel dispute with reason */}
      {sentinelCanDispute && (
        <ReasonAction
          placeholder="Dispute reason"
          label="Dispute"
          value={reason}
          onChange={setReason}
          disabled={pending}
          onSubmit={() => actions.disputeClaim(claim.claimId, reason.trim() || 'sentinel dispute')}
        />
      )}

      {/* Committee approve with amount */}
      {committeeCanApprove && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            value={approveAmount}
            onChange={e => setApproveAmount(e.target.value)}
            placeholder={`Approved amount (<= ${formatUsdc(claim.requestedAmount)})`}
            className="flex-1 rounded-lg border border-gray-200 px-3 py-1.5 text-xs"
          />
          <ActionButton
            label="Approve"
            primary
            disabled={pending || Number(approveAmount) <= 0}
            onClick={() => actions.approveClaim(claim.claimId, parseUnits(approveAmount || '0', 6))}
          />
        </div>
      )}

      {/* Committee reject with reason */}
      {committeeCanReject && (
        <ReasonAction
          placeholder="Rejection reason"
          label="Reject"
          value={reason}
          onChange={setReason}
          disabled={pending}
          onSubmit={() => actions.rejectClaim(claim.claimId, reason.trim() || 'committee rejection')}
        />
      )}
    </div>
  );
}

function ActionButton({
  label,
  onClick,
  disabled,
  primary,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={
        primary
          ? 'text-xs glass-btn glass-btn-primary glass-btn-sm'
          : 'text-xs glass-btn glass-btn-secondary glass-btn-sm'
      }
    >
      {label}
    </button>
  );
}

function ReasonAction({
  placeholder,
  label,
  value,
  onChange,
  onSubmit,
  disabled,
}: {
  placeholder: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <input
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="flex-1 rounded-lg border border-gray-200 px-3 py-1.5 text-xs"
      />
      <ActionButton label={label} onClick={onSubmit} disabled={disabled} />
    </div>
  );
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAccount, useSignMessage } from 'wagmi';
import { encodeFunctionData } from 'viem';
import { AppIcon } from '@/components/shared/AppIcon';
import { NEXTBLOCK_ADDRESSES } from '@/config/generated/addressBook';
import {
  operatorAuthMessage,
  isValidTransition,
  isKybPending,
  KYB_STATUSES,
  KYB_APPLICANT_TYPE_LABELS,
  type KybStatus,
  type KybApplicantType,
} from '@/lib/kyb/schema';
import { DataSourceBadge } from '@/components/shared/DataSourceBadge';
import { IdentityVerificationPanel } from '@/components/admin/IdentityVerificationPanel';
import type { QueueIdentity } from '@/lib/identity/types';
import { useEmailSession } from '@/hooks/useEmailSession';
import { useSetWhitelist, useSetKycExpiry } from '@/hooks/useComplianceAdmin';
import { useWhitelistStatuses, eligibilityLabel, type Eligibility } from '@/hooks/useWhitelistStatuses';

/**
 * KYB review queue for the KYC Operator.
 *
 * Authorization model: every API call is authenticated by signing a message
 * with the connected wallet; the SERVER verifies the signature and the
 * on-chain KYC_OPERATOR_ROLE / OWNER_ROLE membership. The client-side admin
 * gate is cosmetic; this signature+role check is the real one.
 *
 * DB approval is instructional only. For approved applications the panel
 * closes the loop in one click: a direct setWhitelist write from the connected
 * KYC-Operator wallet (the ComplianceRegistry enforces the role on-chain), with
 * the Safe calldata still shown as the governance-grade alternative.
 *
 * That distinction used to be stated here and nowhere the reviewer could see
 * it. The queue showed the database status alone, so an application marked
 * "approved" read as finished while the wallet remained unable to hold a share
 * — and the whitelist button sat inside a collapsed row. Every row now carries
 * the on-chain answer (`canReceive`) beside the database one, and an approved
 * application that is not yet whitelisted is called out above the list. The two
 * disagree exactly when it matters most, which is why both are shown.
 */

interface KybAppRow {
  id: string;
  applicant_type: KybApplicantType;
  wallet_address: string;
  company_name: string;
  legal_entity_type: string;
  jurisdiction: string;
  license_number: string | null;
  declared_portfolio: string | null;
  contact_name: string;
  contact_email: string;
  website: string | null;
  description: string | null;
  status: KybStatus;
  created_at: string;
  updated_at: string;
}

interface KybEventRow {
  id: string;
  application_id: string;
  actor_address: string;
  from_status: KybStatus;
  to_status: KybStatus;
  note: string | null;
  created_at: string;
}

type QueueState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'denied'; error: string }
  | { kind: 'ready'; apps: KybAppRow[]; events: KybEventRow[]; identity?: QueueIdentity };

const SET_WHITELIST_ABI = [
  {
    type: 'function',
    name: 'setWhitelist',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'user', type: 'address' },
      { name: 'allowed', type: 'bool' },
    ],
    outputs: [],
  },
] as const;

const STATUS_COLORS: Record<KybStatus, { bg: string; color: string }> = {
  submitted: { bg: '#EFF6FF', color: '#1D4ED8' },
  under_review: { bg: '#FFF7ED', color: '#C2410C' },
  approved: { bg: '#F0FDF4', color: '#166534' },
  rejected: { bg: '#FEF2F2', color: '#B91C1C' },
  needs_info: { bg: '#FAF5FF', color: '#7E22CE' },
};

/** Per-role badge so the reviewer can tell an LP capital application apart from
 *  a Reinsurer/Curator onboarding at a glance. LP uses the protocol green. */
const TYPE_BADGE: Record<KybApplicantType, { bg: string; color: string; short: string }> = {
  cedant: { bg: '#EEF2FF', color: '#3730A3', short: 'Reinsurer' },
  curator: { bg: '#FFF7ED', color: '#9A3412', short: 'Syndicate' },
  lp: { bg: '#F0FDF4', color: '#166534', short: 'Institutional LP' },
};

export function KybReviewQueue() {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const emailSession = useEmailSession();

  const [queue, setQueue] = useState<QueueState>({ kind: 'idle' });
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Reuse the list signature while it is still comfortably inside the server
  // auth window, so a review action does not force a second list signature.
  const [listAuth, setListAuth] = useState<{ timestamp: number; signature: string } | null>(null);

  // One-click on-chain whitelist for approved applications. The connected
  // wallet must hold KYC_OPERATOR_ROLE — the registry enforces it on-chain;
  // this button is a convenience over the WhitelistPanel / Safe path.
  const whitelist = useSetWhitelist();
  const kyc = useSetKycExpiry();
  const [whitelistTarget, setWhitelistTarget] = useState<string | null>(null);

  const fetchList = useCallback(
    async (auth: { timestamp: number; signature: string } | null) => {
      const headers: Record<string, string> = {};
      if (auth && address) {
        headers['x-kyb-address'] = address;
        headers['x-kyb-timestamp'] = String(auth.timestamp);
        headers['x-kyb-signature'] = auth.signature;
      } else if (emailSession.accessToken) {
        headers.Authorization = `Bearer ${emailSession.accessToken}`;
      }

      const res = await fetch('/api/kyb/applications', { headers });
      if (res.status === 503) {
        setQueue({ kind: 'unavailable' });
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setQueue({ kind: 'denied', error: typeof data.error === 'string' ? data.error : `HTTP ${res.status}` });
        return;
      }
      setQueue({ kind: 'ready', apps: data.applications ?? [], events: data.events ?? [], identity: data.identity });
    },
    [address, emailSession.accessToken],
  );

  const loadQueue = useCallback(async () => {
    if (!address && !(emailSession.canOperateKyb && emailSession.accessToken)) return;
    setQueue({ kind: 'loading' });
    try {
      if (address) {
        const timestamp = Math.floor(Date.now() / 1000);
        const signature = await signMessageAsync({ message: operatorAuthMessage('list', timestamp) });
        setListAuth({ timestamp, signature });
        await fetchList({ timestamp, signature });
      } else {
        setListAuth(null);
        await fetchList(null);
      }
    } catch {
      setQueue({ kind: 'idle' });
    }
  }, [address, emailSession.accessToken, emailSession.canOperateKyb, signMessageAsync, fetchList]);

  const refreshList = useCallback(async () => {
    const now = Math.floor(Date.now() / 1000);
    if (listAuth && now - listAuth.timestamp < 240) {
      await fetchList(listAuth);
    } else if (!address && emailSession.canOperateKyb && emailSession.accessToken) {
      await fetchList(null);
    } else {
      await loadQueue();
    }
  }, [address, emailSession.accessToken, emailSession.canOperateKyb, listAuth, fetchList, loadQueue]);

  const review = useCallback(
    async (id: string, toStatus: KybStatus) => {
      if (!address && !(emailSession.canOperateKyb && emailSession.accessToken)) return;
      setActionPending(true);
      setActionError(null);
      try {
        let res: Response;
        if (address) {
          // Single-use nonce: the server consumes it on verification, so this
          // signature cannot be replayed even inside the auth window.
          const nonceRes = await fetch('/api/kyb/auth/nonce', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address }),
          });
          const nonceData = await nonceRes.json().catch(() => ({}));
          if (!nonceRes.ok || typeof nonceData.nonce !== 'string') {
            setActionError('Could not obtain a review nonce; retry.');
            return;
          }
          const nonce: string = nonceData.nonce;

          const timestamp = Math.floor(Date.now() / 1000);
          const signature = await signMessageAsync({
            message: operatorAuthMessage(`review:${id}:${toStatus}`, timestamp, nonce),
          });
          res = await fetch(`/api/kyb/applications/${id}/review`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ toStatus, note, auth: { address, timestamp, signature, nonce } }),
          });
        } else {
          res = await fetch(`/api/kyb/applications/${id}/review`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${emailSession.accessToken}`,
            },
            body: JSON.stringify({ toStatus, note }),
          });
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setActionError(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
        } else {
          setNote('');
          await refreshList();
        }
      } catch {
        setActionError('Signature rejected or network error.');
      } finally {
        setActionPending(false);
      }
    },
    [address, emailSession.accessToken, emailSession.canOperateKyb, note, signMessageAsync, refreshList],
  );

  // Derived review state: surface a pending count/breakdown (the in-dashboard
  // "notification") and float applications that still need action to the top.
  const readyApps = queue.kind === 'ready' ? queue.apps : [];
  const pendingApps = readyApps.filter((a) => isKybPending(a.status));
  const pendingByType = pendingApps.reduce<Partial<Record<KybApplicantType, number>>>((acc, a) => {
    acc[a.applicant_type] = (acc[a.applicant_type] ?? 0) + 1;
    return acc;
  }, {});
  const pendingBreakdown = (Object.keys(pendingByType) as KybApplicantType[])
    .map((t) => `${pendingByType[t]} ${KYB_APPLICANT_TYPE_LABELS[t]}`)
    .join(' · ');
  const sortedApps = [...readyApps].sort((a, b) => {
    const ap = isKybPending(a.status) ? 0 : 1;
    const bp = isKybPending(b.status) ? 0 : 1;
    if (ap !== bp) return ap - bp;
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });

  // The database status and the chain can disagree, and only the chain governs
  // what the applicant may do. Approving here whitelists nobody, so an approved
  // row that is still not allowed on-chain has unfinished work behind it.
  const whitelistStatus = useWhitelistStatuses(readyApps.map((a) => a.wallet_address));
  const awaitingWhitelist = readyApps.filter(
    (a) => a.status === 'approved' && whitelistStatus.isAllowed(a.wallet_address) === false,
  );

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-6">
      <div className="mb-1 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-gray-900">KYB Review Queue (KYC Operator)</h3>
        <DataSourceBadge source={queue.kind === 'ready' ? 'backend' : queue.kind === 'unavailable' ? 'unavailable' : 'backend'} />
      </div>
      <p className="mb-4 text-xs text-gray-500">
        Instructional review pipeline. Access requires either a wallet signature
        verified server-side against the on-chain KYC Operator / Owner role, or a
        verified email session with app-level KYB/admin RBAC. Approval here never
        writes the on-chain whitelist.
      </p>

      {!isConnected && !emailSession.canOperateKyb && <p className="text-xs text-gray-400">Connect a wallet or sign in with an authorized email to load the queue.</p>}

      {(isConnected || emailSession.canOperateKyb) && queue.kind !== 'ready' && (
        <button
          type="button"
          onClick={loadQueue}
          disabled={queue.kind === 'loading'}
          className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800 disabled:bg-gray-200 disabled:text-gray-400"
        >
          {queue.kind === 'loading'
            ? 'Loading...'
            : isConnected
              ? 'Sign to load applications'
              : 'Load applications with email'}
        </button>
      )}

      {queue.kind === 'unavailable' && (
        <p className="mt-3 text-xs text-red-700">
          KYB backend unavailable (server not configured or unreachable). No data is shown by design.
        </p>
      )}
      {queue.kind === 'denied' && (
        <p className="mt-3 text-xs text-red-700">Access denied: {queue.error}</p>
      )}

      {queue.kind === 'ready' && (
        <div className="space-y-3">
          {pendingApps.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
              <p className="text-sm font-semibold text-amber-900">
                <AppIcon name="notification" size={18} color="78350F" style={{ marginRight: 6 }} />
                {pendingApps.length} application{pendingApps.length > 1 ? 's' : ''} awaiting your review
              </p>
              {pendingBreakdown && (
                <p className="mt-0.5 text-xs text-amber-700">{pendingBreakdown}</p>
              )}
            </div>
          )}
          <div className="flex items-center justify-between">
            <p className="text-xs text-gray-500">{queue.apps.length} application(s)</p>
            <button type="button" onClick={refreshList} className="text-xs font-medium text-blue-700 hover:text-blue-900">
              Refresh
            </button>
          </div>
          {queue.apps.length === 0 && (
            <p className="text-xs text-gray-400">No applications on record.</p>
          )}

          {awaitingWhitelist.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
              <p className="font-semibold">
                {awaitingWhitelist.length} approved application
                {awaitingWhitelist.length === 1 ? '' : 's'} still not whitelisted on-chain
              </p>
              <p className="mt-1">
                Approving here records a decision; it does not touch the ComplianceRegistry.
                Eligibility needs <strong>two</strong> writes: a whitelist entry and a KYC expiry
                in the future — an unset expiry reads as 0, which is always in the past, so
                whitelisting alone changes nothing. Open a row to see which one is missing.
              </p>
              <p className="mt-1 font-mono text-[11px]">
                {awaitingWhitelist.map((a) => a.wallet_address).join(' · ')}
              </p>
            </div>
          )}
          {sortedApps.map(app => {
            const sc = STATUS_COLORS[app.status];
            const appEvents = queue.events.filter(e => e.application_id === app.id);
            const expanded = expandedId === app.id;
            const nextStatuses = KYB_STATUSES.filter(s => isValidTransition(app.status, s));
            return (
              <div key={app.id} className="rounded-lg border border-gray-100">
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : app.id)}
                  className="flex w-full items-center justify-between px-4 py-3 text-left"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold"
                      style={{ background: TYPE_BADGE[app.applicant_type].bg, color: TYPE_BADGE[app.applicant_type].color }}
                    >
                      {TYPE_BADGE[app.applicant_type].short}
                    </span>
                    <div>
                      <span className="text-sm font-semibold text-gray-900">{app.company_name}</span>
                      <span className="ml-2 text-xs text-gray-400">
                        <code>{app.wallet_address.slice(0, 6)}...{app.wallet_address.slice(-4)}</code>
                      </span>
                    </div>
                  </div>
                  <span className="flex shrink-0 items-center gap-2">
                    {/* On-chain truth alongside the database status, because the
                        two disagree exactly when it matters most. */}
                    {(() => {
                      // Name the failing condition. "not eligible" sent someone
                      // to whitelist a wallet that was already whitelisted and
                      // only lacked a KYC expiry.
                      const e = whitelistStatus.get(app.wallet_address);
                      if (e === undefined) return null;
                      return (
                        <span
                          className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                          style={
                            e.canReceive
                              ? { background: '#D1FAE5', color: '#047857' }
                              : { background: '#FEF3C7', color: '#92400E' }
                          }
                          title={
                            e.canReceive
                              ? 'ComplianceRegistry.canReceive is true — the wallet may hold shares'
                              : `canReceive is false — whitelisted: ${e.whitelisted}, kycExpiry: ${e.kycExpiry.toString()}`
                          }
                        >
                          {eligibilityLabel(e.reason)}
                        </span>
                      );
                    })()}
                    <span
                      className="rounded-full px-2 py-0.5 text-xs font-semibold"
                      style={{ background: sc.bg, color: sc.color }}
                    >
                      {app.status.replace('_', ' ')}
                    </span>
                  </span>
                </button>

                {expanded && (
                  <div className="border-t border-gray-100 px-4 py-3 text-xs text-gray-600">
                    <div className="mb-3 grid grid-cols-2 gap-x-6 gap-y-1">
                      <span className="col-span-2 font-semibold text-gray-800">
                        Role: {KYB_APPLICANT_TYPE_LABELS[app.applicant_type]}
                      </span>
                      <span>Entity type: {app.legal_entity_type}</span>
                      <span>Jurisdiction: {app.jurisdiction}</span>
                      <span>License: {app.license_number ?? 'n/a'}</span>
                      <span>Declared figure: {app.declared_portfolio ?? 'n/a'}</span>
                      <span>Contact: {app.contact_name} ({app.contact_email})</span>
                      <span>Website: {app.website ?? 'n/a'}</span>
                      <span className="col-span-2">Wallet: <code>{app.wallet_address}</code></span>
                      {app.description && <span className="col-span-2">Notes: {app.description}</span>}
                    </div>

                    <IdentityVerificationPanel
                      identity={queue.identity}
                      applicationId={app.id}
                      declaredName={app.company_name}
                      declaredJurisdiction={app.jurisdiction}
                    />

                    {appEvents.length > 0 && (
                      <div className="mb-3">
                        <p className="mb-1 font-semibold text-gray-700">Audit trail</p>
                        {appEvents.map(e => (
                          <p key={e.id} className="text-gray-500">
                            {new Date(e.created_at).toLocaleString()} — {e.from_status} → {e.to_status} by{' '}
                            <code>{e.actor_address.slice(0, 6)}...{e.actor_address.slice(-4)}</code>
                            {e.note ? ` — "${e.note}"` : ''}
                          </p>
                        ))}
                      </div>
                    )}

                    {nextStatuses.length > 0 && (
                      <div className="mb-3">
                        <input
                          type="text"
                          value={note}
                          onChange={e => setNote(e.target.value)}
                          placeholder="Review note (recorded in the audit trail)"
                          className="mb-2 w-full rounded-lg border border-gray-200 px-3 py-2 text-xs"
                        />
                        <div className="flex flex-wrap gap-2">
                          {nextStatuses.map(s => (
                            <button
                              key={s}
                              type="button"
                              disabled={actionPending}
                              onClick={() => review(app.id, s)}
                              className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-800 transition-colors hover:bg-gray-50 disabled:opacity-50"
                            >
                              {actionPending ? '...' : `Mark ${s.replace('_', ' ')}`}
                            </button>
                          ))}
                        </div>
                        {actionError && <p className="mt-2 text-red-700">{actionError}</p>}
                      </div>
                    )}

                    {app.status === 'approved' && (
                      <div className="rounded-lg bg-gray-50 p-3">
                        {/* What completes an approval depends on the applicant.
                            A Reinsurer and a Syndicate are finished by a role
                            grant on ProtocolRoles; an LP is finished by a
                            whitelist entry on a different contract entirely.
                            Saying so is the difference between "approved" and
                            "approved and able to do anything". */}
                        <CompletionGuide applicantType={app.applicant_type} />
                        <p className="mb-1 font-semibold text-gray-700">Whitelist on ComplianceRegistry</p>
                        <div className="mb-3 flex flex-wrap items-center gap-2">
                          {/* A disabled button gives no feedback at all, so the
                              reason it cannot act goes ON it. Pressing something
                              that silently does nothing reads as a broken app. */}
                          <button
                            type="button"
                            disabled={
                              !isConnected ||
                              !whitelist.callerIsOperator ||
                              isProtocolContract(app.wallet_address) ||
                              whitelist.isPending ||
                              whitelist.isConfirming
                            }
                            onClick={() => {
                              setWhitelistTarget(app.wallet_address.toLowerCase());
                              whitelist.setWhitelist(app.wallet_address as `0x${string}`, true);
                            }}
                            className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 disabled:bg-gray-200 disabled:text-gray-400"
                          >
                            {!isConnected
                              ? 'Connect a wallet to whitelist'
                              : isProtocolContract(app.wallet_address)
                                ? 'Cannot whitelist — this is a protocol contract'
                                : !whitelist.callerIsOperator
                                  ? 'This wallet is not the KYC Operator'
                                  : whitelistTarget === app.wallet_address.toLowerCase() &&
                                    (whitelist.isPending || whitelist.isConfirming)
                                  ? 'Whitelisting…'
                                  : 'Whitelist on-chain now'}
                          </button>
                          <KycExpiryButton
                            wallet={app.wallet_address}
                            eligibility={whitelistStatus.get(app.wallet_address)}
                            kyc={kyc}
                            onDone={whitelistStatus.refetch}
                          />
                          {whitelistTarget === app.wallet_address.toLowerCase() && whitelist.isSuccess && (
                            <>
                              <span className="text-xs font-semibold text-emerald-700">Whitelisted ✓ — the applicant can now operate.</span>
                              {/* Re-read, or the row badge keeps asserting the
                                  state that was true a moment ago. */}
                              <WhitelistRefresh onSuccess={whitelistStatus.refetch} />
                            </>
                          )}
                          {whitelistTarget === app.wallet_address.toLowerCase() && whitelist.error && (
                            <span className="text-xs text-red-700">{whitelist.error}</span>
                          )}
                          {!isConnected && (
                            <span className="text-xs text-gray-500">Connect the KYC Operator wallet to whitelist directly.</span>
                          )}
                        </div>
                        <p className="mb-2 text-gray-500">
                          Governance alternative — propose via the protocol Safe as KYC Operator on ComplianceRegistry:
                        </p>
                        <p className="font-mono break-all text-gray-700">
                          target: {NEXTBLOCK_ADDRESSES.complianceRegistry}
                        </p>
                        <p className="font-mono break-all text-gray-700">
                          calldata (setWhitelist):{' '}
                          {encodeFunctionData({
                            abi: SET_WHITELIST_ABI,
                            functionName: 'setWhitelist',
                            args: [app.wallet_address as `0x${string}`, true],
                          })}
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Fires the whitelist re-read once, when the write confirms. A component
 * rather than an inline effect because it mounts only on success, which is
 * exactly the condition — no guard flag needed, and nothing runs on the rows
 * that were not touched.
 */
function WhitelistRefresh({ onSuccess }: { onSuccess: () => void }) {
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    onSuccess();
  }, [onSuccess]);
  return null;
}

/**
 * What actually completes an approval, per applicant.
 *
 * The three participants are approved the same way and finished in two
 * different places, which is what makes an approved LP look broken next to an
 * approved Reinsurer. A Reinsurer and a Syndicate are completed by a role grant
 * on ProtocolRoles — the app then reads `hasRole` and lets them work. An
 * Institutional LP has no role: eligibility to hold nbUSDC is a whitelist entry
 * on ComplianceRegistry, read as `canReceive`. Grant the LP a role and nothing
 * changes; whitelist the LP and everything does.
 */
function CompletionGuide({ applicantType }: { applicantType: KybApplicantType }) {
  const copy: Record<KybApplicantType, { needs: string; why: string }> = {
    cedant: {
      needs: 'AUTHORIZED_CEDANT_ROLE on ProtocolRoles',
      why: 'A cedant is recognised by the role. Whitelisting also matters if this address is to receive claim payouts, but the role is what opens submission.',
    },
    curator: {
      needs: 'UNDERWRITING_CURATOR_ROLE on ProtocolRoles',
      why: 'A syndicate is recognised by the role — it gates vault creation and curation.',
    },
    lp: {
      needs: 'a whitelist entry on ComplianceRegistry — not a role',
      why: 'There is no LP role. The vault asks canReceive before minting a share, so an LP granted protocol roles but not whitelisted still cannot deposit. This is the step that is easy to miss.',
    },
  };
  const c = copy[applicantType];
  return (
    <div className="mb-3 rounded-lg border border-blue-200 bg-blue-50 p-2 text-[11px] leading-5 text-blue-900">
      <strong>{KYB_APPLICANT_TYPE_LABELS[applicantType]} — completed by {c.needs}.</strong> {c.why}
    </div>
  );
}

/**
 * True when an application's wallet is one of the protocol's own contracts.
 *
 * Two LP applications arrived carrying the ComplianceRegistry's address as the
 * applicant wallet — almost certainly copied from the "target:" line of the
 * governance-alternative block on this very panel. Approving one and pressing
 * whitelist would have added a protocol contract to the compliance whitelist:
 * harmless in effect, wrong in the record, and confusing to everyone who read
 * it afterwards.
 *
 * The check is on the address book rather than on-chain code detection,
 * because the point is not "is this a contract" — it is "is this us".
 */
function isProtocolContract(wallet: string): boolean {
  const w = wallet.toLowerCase();
  return Object.values(NEXTBLOCK_ADDRESSES).some(
    (v) => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v) && v.toLowerCase() === w,
  );
}

/**
 * The second half of eligibility.
 *
 * `canReceive` needs a whitelist entry AND `kycExpiry >= now`. An unset expiry
 * is 0, which is always in the past, so a successful whitelist write on its own
 * leaves the applicant exactly as unable to hold a share as before — the state
 * that cost real time to diagnose here.
 *
 * The button only appears once the whitelist is in place, because that is the
 * order the registry cares about and offering both at once invites setting an
 * expiry on a wallet nobody has admitted.
 */
function KycExpiryButton({
  wallet,
  eligibility,
  kyc,
  onDone,
}: {
  wallet: string;
  eligibility: Eligibility | undefined;
  kyc: ReturnType<typeof useSetKycExpiry>;
  onDone: () => void;
}) {
  const [pressed, setPressed] = useState(false);

  if (!eligibility || !eligibility.whitelisted || eligibility.canReceive) return null;

  const expired = eligibility.kycExpiry > 0n;
  // One year from the moment of the click, computed at press time rather than
  // during render: the clock is not a pure input.
  const grant = () => {
    setPressed(true);
    kyc.setKycExpiry(wallet as `0x${string}`, BigInt(Math.floor(Date.now() / 1000) + 365 * 86_400));
  };

  return (
    <>
      <button
        type="button"
        disabled={!kyc.callerIsOperator || kyc.isPending || kyc.isConfirming}
        onClick={grant}
        className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 disabled:bg-gray-200 disabled:text-gray-400"
      >
        {!kyc.callerIsOperator
          ? 'This wallet is not the KYC Operator'
          : kyc.isPending || kyc.isConfirming
            ? 'Setting KYC expiry…'
            : expired
              ? 'Renew KYC expiry (1 year)'
              : 'Set KYC expiry (1 year) — required'}
      </button>
      {pressed && kyc.isSuccess && (
        <>
          <span className="text-xs font-semibold text-emerald-700">
            KYC expiry set — the applicant is now eligible.
          </span>
          <WhitelistRefresh onSuccess={onDone} />
        </>
      )}
      {pressed && kyc.error && <span className="text-xs text-red-700">{kyc.error}</span>}
    </>
  );
}

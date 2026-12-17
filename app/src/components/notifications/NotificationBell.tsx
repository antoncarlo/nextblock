'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAccount, useSignMessage } from 'wagmi';
import { operatorAuthMessage } from '@/lib/kyb/schema';
import { useApplicantApplications } from '@/hooks/useApplicantApplications';
import { AppIcon } from '@/components/shared/AppIcon';
import { verificationReminder, VERIFICATION_ACTION_LABELS } from '@/lib/kyb/applicant-journey';
import { useKycExpiryAlerts } from '@/hooks/useKycExpiryAlerts';
import { kycExpirySummary } from '@/lib/admin/user-registry';

/**
 * In-app notification bell.
 *
 * UX: the bell is a click-to-open dropdown. What the wallet still has to do (the
 * company verification) comes from the public status lookup: it shows at once, with a
 * dot on the bell, and needs no signature. Claim notifications are private, so reading
 * them needs one: it is asked only when the person asks for them. We don't auto-poll
 * them, because prompting on every poll would be hostile. Closing and reopening asks
 * again.
 *
 * Backend status is checked at mount and again on open; when unavailable, the
 * panel renders a degraded message instead of inventing state.
 *
 * For an operator (showOperatorAlerts), the bell also carries the verification expiry
 * watch: whitelisted wallets whose ComplianceRegistry KYC date has passed or falls within
 * 30 days, read from the subgraph and the registry (public data, no signature), with a
 * link to the users console.
 */

interface NotificationRow {
  id: string;
  claim_id: number;
  vault: string;
  kind: 'status_change' | 'evidence_uploaded';
  from_status: number | null;
  to_status: number | null;
  message: string;
  read_at: string | null;
  created_at: string;
}

type PanelState =
  | { phase: 'idle' }
  | { phase: 'unavailable' }
  | { phase: 'signing' }
  | { phase: 'loading' }
  | { phase: 'ready'; items: NotificationRow[]; unreadCount: number }
  | { phase: 'error'; message: string };

export function NotificationBell({ showOperatorAlerts = false }: { showOperatorAlerts?: boolean }) {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [open, setOpen] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [state, setState] = useState<PanelState>({ phase: 'idle' });
  const { pending } = useApplicantApplications();
  const kycWatch = useKycExpiryAlerts({ enabled: showOperatorAlerts });
  const kycAlerts = showOperatorAlerts ? kycWatch.alerts : [];
  const todo = pending.length + (kycAlerts.length > 0 ? 1 : 0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/notifications/status');
        const json = (await res.json()) as { available: boolean };
        if (!cancelled) setAvailable(json.available);
      } catch {
        if (!cancelled) setAvailable(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadList = useCallback(async () => {
    if (!isConnected || !address) {
      setState({ phase: 'error', message: 'Connect your wallet.' });
      return;
    }
    if (available === false) {
      setState({ phase: 'unavailable' });
      return;
    }
    setState({ phase: 'signing' });
    const timestamp = Math.floor(Date.now() / 1000);
    const action = `notifications:list:${address.toLowerCase()}`;
    let signature: `0x${string}`;
    try {
      signature = await signMessageAsync({ message: operatorAuthMessage(action, timestamp) });
    } catch {
      setState({ phase: 'error', message: 'Signature declined.' });
      return;
    }
    setState({ phase: 'loading' });
    try {
      const qs = new URLSearchParams({ address, timestamp: String(timestamp), signature, limit: '50' });
      const res = await fetch(`/api/notifications?${qs}`);
      if (res.status === 503) {
        setState({ phase: 'unavailable' });
        return;
      }
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setState({ phase: 'error', message: j.error ?? `HTTP ${res.status}` });
        return;
      }
      const json = (await res.json()) as { notifications: NotificationRow[] };
      const items = json.notifications ?? [];
      const unreadCount = items.filter((n) => n.read_at === null).length;
      setState({ phase: 'ready', items, unreadCount });
    } catch (err) {
      setState({ phase: 'error', message: err instanceof Error ? err.message : 'fetch failed' });
    }
  }, [address, available, isConnected, signMessageAsync]);

  const markAllRead = useCallback(async () => {
    if (!isConnected || !address || state.phase !== 'ready') return;
    const timestamp = Math.floor(Date.now() / 1000);
    const action = `notifications:read:${address.toLowerCase()}`;
    let signature: `0x${string}`;
    try {
      signature = await signMessageAsync({ message: operatorAuthMessage(action, timestamp) });
    } catch {
      return;
    }
    try {
      const res = await fetch('/api/notifications', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          auth: { address, timestamp, signature },
          all: true,
        }),
      });
      if (res.ok) {
        setState({
          ...state,
          items: state.items.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() })),
          unreadCount: 0,
        });
      }
    } catch {
      // swallow — non-fatal
    }
  }, [address, isConnected, signMessageAsync, state]);

  const handleToggle = () => {
    if (open) {
      setOpen(false);
      setState({ phase: 'idle' });
    } else {
      setOpen(true);
    }
  };

  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        onClick={handleToggle}
        aria-label={todo > 0 ? `Notifications: ${todo} to do` : 'Notifications'}
        aria-expanded={open}
        title="Notifications"
        className="glass-pill"
        style={{ position: 'relative', width: 38, height: 38, padding: 0, justifyContent: 'center', cursor: 'pointer' }}
      >
        <AppIcon name="notification" size={20} />
        {todo > 0 && (
          <span
            aria-hidden
            style={{ position: 'absolute', top: 1, right: 1, width: 10, height: 10, borderRadius: 5, background: '#DC2626', border: '2px solid #FAFAF8' }}
          />
        )}
      </button>

      {open && (
        // On a phone the bell is not at the edge, so the panel takes the width of the
        // screen; from 640px up it hangs from the bell.
        <div
          data-notification-panel
          className="glass-panel fixed inset-x-3 top-16 sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-[360px]"
          style={{ maxHeight: 420, overflowY: 'auto', zIndex: 50 }}
        >
          <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--glass-line)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 13, color: '#111827' }}>Notifications</strong>
            {state.phase === 'ready' && state.unreadCount > 0 && (
              <button
                type="button"
                onClick={() => void markAllRead()}
                style={{ fontSize: 12, color: '#1B3A6B', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
              >
                Mark all read
              </button>
            )}
          </div>
          <div style={{ padding: 8 }}>
            {kycAlerts.length > 0 && (
              <Link
                href="/app/admin/users#kyc-expiry"
                onClick={handleToggle}
                className="glass glass-hover mb-2 flex items-start gap-3 p-3 no-underline"
              >
                <span className="glass-chip">
                  <AppIcon name="compliance" size={22} />
                </span>
                <span className="flex flex-col gap-1">
                  <span className="text-[13px] leading-snug text-[color:var(--ink)]">{kycExpirySummary(kycAlerts)}</span>
                  <span className="text-[13px] font-semibold text-[color:var(--tint)]">Review verification expiry</span>
                </span>
              </Link>
            )}
            {pending.map((item) => (
              <Link
                key={item.applicantType}
                href="/app/apply"
                onClick={handleToggle}
                className="glass glass-hover mb-2 flex items-start gap-3 p-3 no-underline"
              >
                <span className="glass-chip">
                  <AppIcon name="compliance" size={22} />
                </span>
                <span className="flex flex-col gap-1">
                  <span className="text-[13px] leading-snug text-[color:var(--ink)]">{verificationReminder(item)}</span>
                  <span className="text-[13px] font-semibold text-[color:var(--tint)]">
                    {VERIFICATION_ACTION_LABELS[item.action]}
                  </span>
                </span>
              </Link>
            ))}
            {state.phase === 'idle' && available === false && (
              <p style={{ fontSize: 12, color: '#6b7280', padding: 8 }}>Claim notifications are not configured yet.</p>
            )}
            {state.phase === 'idle' && available !== false && (
              <div style={{ padding: 8 }}>
                <button
                  type="button"
                  onClick={() => void loadList()}
                  style={{ fontSize: 12, fontWeight: 600, color: '#1B3A6B', background: 'none', border: '1px solid rgba(27,58,107,0.25)', borderRadius: 8, padding: '6px 10px', cursor: 'pointer' }}
                >
                  Show claim notifications
                </button>
                <p style={{ fontSize: 11, color: '#6b7280', marginTop: 6 }}>Your wallet asks for a signature to read them.</p>
              </div>
            )}
            {state.phase === 'signing' && <p style={{ fontSize: 12, color: '#6b7280', padding: 8 }}>Sign in your wallet to view notifications…</p>}
            {state.phase === 'loading' && <p style={{ fontSize: 12, color: '#6b7280', padding: 8 }}>Loading…</p>}
            {state.phase === 'unavailable' && <p style={{ fontSize: 12, color: '#6b7280', padding: 8 }}>Notification backend not configured yet.</p>}
            {state.phase === 'error' && <p style={{ fontSize: 12, color: '#b91c1c', padding: 8 }}>{state.message}</p>}
            {state.phase === 'ready' && state.items.length === 0 && (
              <p style={{ fontSize: 12, color: '#6b7280', padding: 8 }}>No claim notifications.</p>
            )}
            {state.phase === 'ready' &&
              state.items.map((n) => (
                <div
                  key={n.id}
                  style={{
                    padding: 8,
                    borderRadius: 8,
                    background: n.read_at ? 'transparent' : 'rgba(27,58,107,0.04)',
                    marginBottom: 4,
                  }}
                >
                  <div style={{ fontSize: 12, color: '#111827' }}>{n.message}</div>
                  <div style={{ fontSize: 10, color: '#9ca3af', marginTop: 2 }}>
                    {new Date(n.created_at).toLocaleString()}
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

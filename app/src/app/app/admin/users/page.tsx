'use client';

import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useAccount, useSignMessage } from 'wagmi';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { useEmailSession } from '@/hooks/useEmailSession';
import { useLinkedWalletAccess } from '@/hooks/useLinkedWalletAccess';
import { useKycExpiryAlerts } from '@/hooks/useKycExpiryAlerts';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { DataSourceBadge } from '@/components/shared/DataSourceBadge';
import { KycExpiryPanel } from '@/components/admin/KycExpiryPanel';
import { UserLogDetail } from '@/components/admin/UserLogDetail';
import { operatorAuthMessage } from '@/lib/kyb/schema';
import { downloadCsv, csvDateStamp } from '@/lib/admin/download-csv';
import {
  buildUserRegistry,
  matchesUser,
  registryCsv,
  type RegistrySnapshot,
  type RegistrySource,
} from '@/lib/admin/user-registry';

/**
 * Users console: the registry of everyone the application holds a record on, the log of
 * what each of them did, and the verification expiry watch.
 *
 * Like the rest of the admin area, the gate on this page only decides what renders. The
 * registry is served by /api/admin/users, which checks a fresh wallet signature against
 * the on-chain roles (or an authorised e-mail session) on every read. The expiry watch
 * reads public data only: the protocol subgraph and the ComplianceRegistry.
 */

type LoadState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'denied'; error: string }
  | { kind: 'ready'; snapshot: RegistrySnapshot; truncated: RegistrySource[] };

const SHOWN = 200;

export default function AdminUsersPage() {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const emailSession = useEmailSession();
  const linkedWallet = useLinkedWalletAccess();
  const access = useProtocolAccess();
  const now = Number(useNowSeconds());

  const hasOnchainAdminRole = access.status === 'onchain' && (access.isOwner || access.isSentinel || access.isCommittee);
  const isEmailAdmin = emailSession.isEmailAuthenticated && emailSession.isAppAdmin;
  const isAdmin = hasOnchainAdminRole || isEmailAdmin || linkedWallet.isAppAdmin || linkedWallet.canOperateKyb;

  const [load, setLoad] = useState<LoadState>({ kind: 'idle' });
  const [term, setTerm] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const snapshot = load.kind === 'ready' ? load.snapshot : null;
  const recordWallets = useMemo(() => {
    if (!snapshot) return [];
    return [...snapshot.applications.map((a) => a.walletAddress), ...snapshot.accounts.flatMap((a) => a.wallets.map((w) => w.address))];
  }, [snapshot]);

  const kyc = useKycExpiryAlerts({ enabled: isAdmin, extraWallets: recordWallets });

  const users = useMemo(
    () => (snapshot ? buildUserRegistry(snapshot, [...kyc.expiryByWallet.keys()]) : []),
    [snapshot, kyc.expiryByWallet],
  );
  const filtered = useMemo(() => users.filter((u) => matchesUser(u, term)), [users, term]);
  const selected = users.find((u) => u.key === selectedKey) ?? null;

  const labelOf = useCallback(
    (wallet: string) => users.find((u) => u.wallets.includes(wallet.toLowerCase()))?.label ?? '',
    [users],
  );

  const loadRegistry = useCallback(async () => {
    const headers: Record<string, string> = {};
    setLoad({ kind: 'loading' });
    try {
      if (address) {
        const timestamp = Math.floor(Date.now() / 1000);
        const signature = await signMessageAsync({ message: operatorAuthMessage('users:list', timestamp) });
        headers['x-kyb-address'] = address;
        headers['x-kyb-timestamp'] = String(timestamp);
        headers['x-kyb-signature'] = signature;
      } else if (emailSession.accessToken) {
        headers.Authorization = `Bearer ${emailSession.accessToken}`;
      } else {
        setLoad({ kind: 'denied', error: 'Connect an authorised wallet or sign in with an authorised e-mail.' });
        return;
      }
    } catch {
      setLoad({ kind: 'idle' });
      return;
    }
    try {
      const res = await fetch('/api/admin/users', { headers });
      if (res.status === 503) {
        setLoad({ kind: 'unavailable' });
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string; snapshot?: RegistrySnapshot; truncated?: RegistrySource[] };
      if (!res.ok || !data.snapshot) {
        setLoad({ kind: 'denied', error: data.error ?? `HTTP ${res.status}` });
        return;
      }
      setLoad({ kind: 'ready', snapshot: data.snapshot, truncated: data.truncated ?? [] });
    } catch (e) {
      setLoad({ kind: 'denied', error: e instanceof Error ? e.message : 'request failed' });
    }
  }, [address, emailSession.accessToken, signMessageAsync]);

  const selectWallet = useCallback(
    (wallet: string) => {
      const u = users.find((x) => x.wallets.includes(wallet.toLowerCase()));
      if (u) setSelectedKey(u.key);
    },
    [users],
  );

  if (!isConnected && !isEmailAdmin) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12 text-center sm:px-6 lg:px-8">
        <h1 className="text-2xl font-bold text-gray-900">Users</h1>
        <p className="mt-2 text-sm text-gray-500">Connect an authorised wallet or sign in with an authorised admin e-mail.</p>
      </div>
    );
  }
  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12 text-center sm:px-6 lg:px-8">
        <h1 className="text-2xl font-bold text-gray-900">Users</h1>
        <p className="mt-2 text-sm text-gray-500">
          {linkedWallet.loading || access.status === 'loading' ? 'Checking access…' : 'This console is restricted to protocol operators.'}
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <div>
        <Link href="/app/admin" className="text-xs text-gray-500 hover:underline">
          Admin
        </Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Users</h1>
        <p className="mt-1 text-sm text-gray-500">
          Registry of the people the application holds a record on, the log of their operations and the expiry of their
          verification. Read-only.
        </p>
      </div>

      <KycExpiryPanel
        alerts={kyc.alerts}
        loading={kyc.loading}
        indexerUnavailable={kyc.indexerUnavailable}
        truncated={kyc.truncated}
        checked={kyc.checked}
        labelOf={labelOf}
        onSelect={snapshot ? selectWallet : undefined}
      />

      <section className="glass p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-gray-900">User registry</h2>
            <p className="mt-1 text-xs leading-5 text-gray-500">
              Accounts, linked wallets, onboarding applications, review decisions, identity checks, sanctions screenings and
              notifications, with the wallets known to the ComplianceRegistry. Reading it asks your wallet for a signature.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <DataSourceBadge source={load.kind === 'unavailable' ? 'unavailable' : 'backend'} />
            {snapshot && (
              <button
                type="button"
                onClick={() => downloadCsv(`user-registry-${csvDateStamp()}.csv`, registryCsv(users, kyc.expiryByWallet))}
                className="glass-pill px-3 py-1.5 text-xs font-semibold text-[color:var(--tint)]"
              >
                Export registry CSV
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadRegistry()}
              disabled={load.kind === 'loading'}
              className="glass-pill px-3 py-1.5 text-xs font-semibold text-[color:var(--tint)] disabled:opacity-40"
            >
              {load.kind === 'ready' ? 'Reload' : 'Load registry'}
            </button>
          </div>
        </div>

        {load.kind === 'loading' && <p className="mt-4 text-xs text-gray-500">Loading…</p>}
        {load.kind === 'unavailable' && (
          <p className="mt-4 p-3 text-xs glass-note glass-note-warn">The application database is not configured on this deployment.</p>
        )}
        {load.kind === 'denied' && <p className="mt-4 text-xs text-red-700">{load.error}</p>}

        {load.kind === 'ready' && (
          <>
            {load.snapshot.unavailable.length > 0 && (
              <p className="mt-4 p-3 text-xs glass-note glass-note-warn">
                These records could not be read and are missing from the registry: {load.snapshot.unavailable.join(', ')}.
              </p>
            )}
            {load.truncated.length > 0 && (
              <p className="mt-4 p-3 text-xs glass-note glass-note-warn">
                Only the most recent 1,000 rows were read from: {load.truncated.join(', ')}.
              </p>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <input
                type="search"
                value={term}
                onChange={(e) => setTerm(e.target.value)}
                placeholder="Search by name, e-mail, entity or wallet"
                className="w-full max-w-md rounded-lg border border-gray-200 bg-white/70 px-3 py-2 text-sm"
              />
              <span className="text-xs text-gray-500">
                {filtered.length} of {users.length} user{users.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-gray-500">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Name</th>
                    <th className="py-2 pr-3 font-medium">Account</th>
                    <th className="py-2 pr-3 font-medium">Wallets</th>
                    <th className="py-2 pr-3 font-medium">Latest application</th>
                    <th className="py-2 font-medium">KYC date</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(0, SHOWN).map((u) => {
                    const latest = [...u.applications].sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
                    const expiries = u.wallets.map((w) => kyc.expiryByWallet.get(w)).filter((e): e is bigint => e !== undefined && e > 0n);
                    const earliest = expiries.length > 0 ? expiries.reduce((a, b) => (a < b ? a : b)) : null;
                    return (
                      <tr
                        key={u.key}
                        onClick={() => setSelectedKey(u.key)}
                        className={`cursor-pointer border-t border-gray-100 hover:bg-black/5 ${selectedKey === u.key ? 'bg-black/5' : ''}`}
                      >
                        <td className="py-2 pr-3 font-semibold text-gray-900">{u.label}</td>
                        <td className="py-2 pr-3 text-gray-600">{u.account ? u.account.email : '—'}</td>
                        <td className="py-2 pr-3 font-mono text-gray-600">
                          {u.wallets.length === 0 ? '—' : `${u.wallets[0].slice(0, 8)}…${u.wallets[0].slice(-4)}`}
                          {u.wallets.length > 1 ? ` +${u.wallets.length - 1}` : ''}
                        </td>
                        <td className="py-2 pr-3 text-gray-600">{latest ? `${latest.applicantType}, ${latest.status}` : '—'}</td>
                        <td className="py-2 font-mono text-gray-600">
                          {earliest === null ? '—' : new Date(Number(earliest) * 1000).toISOString().slice(0, 10)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {filtered.length > SHOWN && (
                <p className="mt-2 text-xs text-gray-500">
                  Showing the first {SHOWN}. Narrow the search, or export the registry to see every row.
                </p>
              )}
            </div>
          </>
        )}
      </section>

      {selected && <UserLogDetail user={selected} expiryByWallet={kyc.expiryByWallet} now={now} onClose={() => setSelectedKey(null)} />}
    </div>
  );
}

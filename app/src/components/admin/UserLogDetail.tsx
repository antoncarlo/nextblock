'use client';

import { useMemo } from 'react';
import { DataSourceBadge } from '@/components/shared/DataSourceBadge';
import { useWalletsActivity } from '@/hooks/useWalletsActivity';
import { downloadCsv, csvDateStamp } from '@/lib/admin/download-csv';
import {
  backendLogEntries,
  classifyKycExpiry,
  mergeLog,
  onchainLogEntries,
  userLogCsv,
  type RegistryUser,
} from '@/lib/admin/user-registry';

const EXPLORER_TX = 'https://sepolia.basescan.org/tx/';

function when(ts: number): string {
  return `${new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}
function day(iso: string): string {
  return iso ? iso.slice(0, 10) : '—';
}
function short(a: string): string {
  return a ? `${a.slice(0, 8)}…${a.slice(-6)}` : '—';
}

function ExpiryCell({ expiry, now }: { expiry: bigint | undefined; now: number }) {
  if (expiry === undefined) return <span className="text-gray-400">Not read</span>;
  const state = classifyKycExpiry(expiry, now);
  if (state === 'not-set') return <span className="text-gray-500">Not set</span>;
  const date = new Date(Number(expiry) * 1000).toISOString().slice(0, 10);
  const tone = state === 'expired' ? 'text-red-700' : state === 'expiring' ? 'text-amber-700' : 'text-gray-800';
  const label = state === 'expired' ? 'expired' : state === 'expiring' ? 'expires soon' : 'valid';
  return (
    <span className={`font-mono ${tone}`}>
      {date} ({label})
    </span>
  );
}

/**
 * One person in the registry: the records the application holds on them and the log of
 * everything they did, on-chain (from the protocol subgraph, for each of their wallets)
 * and in the onboarding pipeline, newest first, exportable as CSV.
 */
export function UserLogDetail({
  user,
  expiryByWallet,
  now,
  onClose,
}: {
  user: RegistryUser;
  expiryByWallet: ReadonlyMap<string, bigint>;
  now: number;
  onClose: () => void;
}) {
  const activity = useWalletsActivity(user.wallets);

  const log = useMemo(
    () => mergeLog(backendLogEntries(user), ...user.wallets.map((w) => onchainLogEntries(w, activity.byWallet.get(w) ?? []))),
    [user, activity.byWallet],
  );

  const fileName = `user-log-${(user.wallets[0] ?? user.key).slice(0, 12)}-${csvDateStamp()}.csv`;

  return (
    <section className="glass p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-wider text-gray-400">User</p>
          <h2 className="mt-1 text-lg font-semibold text-gray-900">{user.label}</h2>
          {user.account && (
            <p className="mt-1 text-xs text-gray-500">
              {user.account.email} · account {user.account.status} · roles {user.account.roles.join(', ') || 'none'} · since{' '}
              {day(user.account.createdAt)}
            </p>
          )}
          {!user.account && <p className="mt-1 text-xs text-gray-500">No application account: known by wallet only.</p>}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => downloadCsv(fileName, userLogCsv(log))}
            disabled={log.length === 0}
            className="glass-pill px-3 py-1.5 text-xs font-semibold text-[color:var(--tint)] disabled:opacity-40"
          >
            Export log CSV
          </button>
          <button type="button" onClick={onClose} className="glass-pill px-3 py-1.5 text-xs text-gray-600">
            Close
          </button>
        </div>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-2">
        <div>
          <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-gray-500">
            Wallets <DataSourceBadge source="onchain" />
          </h3>
          {user.wallets.length === 0 ? (
            <p className="text-xs text-gray-500">No wallet linked.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="text-gray-500">
                <tr>
                  <th className="py-1 pr-3 font-medium">Address</th>
                  <th className="py-1 font-medium">KYC date on the registry</th>
                </tr>
              </thead>
              <tbody>
                {user.wallets.map((w) => (
                  <tr key={w} className="border-t border-gray-100">
                    <td className="py-1.5 pr-3 font-mono">{w}</td>
                    <td className="py-1.5">
                      <ExpiryCell expiry={expiryByWallet.get(w)} now={now} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div>
          <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-gray-500">
            Applications <DataSourceBadge source="backend" />
          </h3>
          {user.applications.length === 0 ? (
            <p className="text-xs text-gray-500">No onboarding application.</p>
          ) : (
            <ul className="space-y-2">
              {user.applications.map((a) => {
                const checks = user.identity.filter((i) => i.applicationId === a.id);
                return (
                  <li key={a.id} className="rounded-lg border border-gray-100 p-3 text-xs">
                    <p className="font-semibold text-gray-900">
                      {a.companyName} <span className="font-normal text-gray-500">({a.applicantType})</span>
                    </p>
                    <p className="mt-1 text-gray-600">
                      {a.legalEntityType}, {a.jurisdiction}
                      {a.licenseNumber ? `, licence ${a.licenseNumber}` : ''}
                    </p>
                    <p className="text-gray-600">
                      Contact {a.contactName} ({a.contactEmail})
                    </p>
                    <p className="mt-1 text-gray-600">
                      Status <span className="font-semibold">{a.status}</span> · submitted {day(a.createdAt)} · updated {day(a.updatedAt)}
                    </p>
                    {checks.length > 0 && (
                      <p className="mt-1 text-gray-600">
                        Identity check: {checks.map((c) => `${c.status} (${c.environment})`).join(', ')}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <div className="mt-6">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-gray-500">Log</h3>
        {activity.state === 'unavailable' && user.wallets.length > 0 && (
          <p className="mb-2 p-3 text-xs glass-note glass-note-warn">
            The indexer is not answering: on-chain deposits, withdrawals and exit requests are not listed. The records below are
            from the application database only.
          </p>
        )}
        {activity.state !== 'unavailable' && activity.failed.length > 0 && (
          <p className="mb-2 p-3 text-xs glass-note glass-note-warn">
            The on-chain history of {activity.failed.length} wallet{activity.failed.length === 1 ? '' : 's'} could not be read and is
            not listed.
          </p>
        )}
        {activity.state === 'loading' && <p className="mb-2 text-xs text-gray-500">Reading on-chain history…</p>}
        {log.length === 0 ? (
          <p className="text-xs text-gray-500">No recorded activity.</p>
        ) : (
          <div className="max-h-[480px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-white/80 text-gray-500 backdrop-blur">
                <tr>
                  <th className="py-2 pr-3 font-medium">Date</th>
                  <th className="py-2 pr-3 font-medium">Source</th>
                  <th className="py-2 pr-3 font-medium">Event</th>
                  <th className="py-2 pr-3 font-medium">Detail</th>
                  <th className="py-2 pr-3 text-right font-medium">Amount (USDC)</th>
                  <th className="py-2 font-medium">Reference</th>
                </tr>
              </thead>
              <tbody>
                {log.map((e, i) => (
                  <tr key={`${e.reference}-${e.category}-${i}`} className="border-t border-gray-100 align-top">
                    <td className="whitespace-nowrap py-1.5 pr-3 font-mono">{when(e.timestamp)}</td>
                    <td className="py-1.5 pr-3 text-gray-500">{e.source === 'on-chain' ? 'On-chain' : 'Backend'}</td>
                    <td className="py-1.5 pr-3 font-semibold text-gray-800">{e.category}</td>
                    <td className="py-1.5 pr-3 text-gray-600">
                      {e.detail}
                      {e.wallet && user.wallets.length > 1 ? <span className="ml-1 font-mono text-gray-400">{short(e.wallet)}</span> : null}
                    </td>
                    <td className="py-1.5 pr-3 text-right font-mono">{e.amountUsdc || '—'}</td>
                    <td className="py-1.5 font-mono">
                      {e.source === 'on-chain' ? (
                        <a href={`${EXPLORER_TX}${e.reference}`} target="_blank" rel="noreferrer" className="text-[color:var(--tint)]">
                          {e.reference.slice(0, 10)}…
                        </a>
                      ) : (
                        <span className="text-gray-400">{e.reference.slice(0, 8)}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

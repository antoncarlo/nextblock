'use client';

import { DataSourceBadge } from '@/components/shared/DataSourceBadge';
import { downloadCsv, csvDateStamp } from '@/lib/admin/download-csv';
import { kycExpiryCsv, kycExpirySummary, KYC_ALERT_WINDOW_DAYS } from '@/lib/admin/user-registry';
import type { KycExpiryRow } from '@/hooks/useKycExpiryAlerts';

/**
 * Verification expiry watch: whitelisted wallets whose ComplianceRegistry KYC date has
 * passed or falls within the alert window. Read-only: renewing a date is a separate act
 * of the KYC Operator (setKycExpiry), from the KYB queue or the Safe.
 */
export function KycExpiryPanel({
  alerts,
  loading,
  indexerUnavailable,
  truncated,
  checked,
  labelOf,
  onSelect,
}: {
  alerts: KycExpiryRow[];
  loading: boolean;
  indexerUnavailable: boolean;
  truncated: boolean;
  checked: number;
  labelOf: (wallet: string) => string;
  onSelect?: (wallet: string) => void;
}) {
  return (
    <section id="kyc-expiry" className="glass p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">Verification expiry</h2>
          <p className="mt-1 text-xs leading-5 text-gray-500">
            Whitelisted wallets whose KYC date on the ComplianceRegistry has passed or falls within the next{' '}
            {KYC_ALERT_WINDOW_DAYS} days. A wallet past its date can no longer receive vault shares until the date is renewed.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <DataSourceBadge source={indexerUnavailable && checked === 0 ? 'unavailable' : 'onchain'} />
          <button
            type="button"
            disabled={alerts.length === 0}
            onClick={() => downloadCsv(`kyc-expiry-${csvDateStamp()}.csv`, kycExpiryCsv(alerts, labelOf))}
            className="glass-pill px-3 py-1.5 text-xs font-semibold text-[color:var(--tint)] disabled:opacity-40"
          >
            Export CSV
          </button>
        </div>
      </div>

      {indexerUnavailable && (
        <p className="mt-3 p-3 text-xs glass-note glass-note-warn">
          The indexer is not answering, so the registry cannot be listed in full. Only the wallets held in the application
          records are checked, once the user registry below is loaded.
        </p>
      )}
      {truncated && (
        <p className="mt-3 p-3 text-xs glass-note glass-note-warn">
          The indexer returned its page limit: wallets beyond it were not checked.
        </p>
      )}

      {loading ? (
        <p className="mt-4 text-xs text-gray-500">Reading the registry…</p>
      ) : (
        <>
          <p className="mt-4 text-sm text-gray-800">{kycExpirySummary(alerts)}</p>
          <p className="mt-1 text-xs text-gray-400">
            {checked} wallet{checked === 1 ? '' : 's'} checked.
          </p>
          {alerts.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-gray-500">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Wallet</th>
                    <th className="py-2 pr-3 font-medium">Name</th>
                    <th className="py-2 pr-3 font-medium">KYC date</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 font-medium">Read from</th>
                  </tr>
                </thead>
                <tbody>
                  {alerts.map((a) => (
                    <tr key={a.wallet} className="border-t border-gray-100">
                      <td className="py-2 pr-3 font-mono">
                        {onSelect ? (
                          <button type="button" onClick={() => onSelect(a.wallet)} className="text-[color:var(--tint)] hover:underline">
                            {a.wallet.slice(0, 10)}…{a.wallet.slice(-6)}
                          </button>
                        ) : (
                          <>
                            {a.wallet.slice(0, 10)}…{a.wallet.slice(-6)}
                          </>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-gray-700">{labelOf(a.wallet) || '—'}</td>
                      <td className="py-2 pr-3 font-mono">{new Date(a.expiry * 1000).toISOString().slice(0, 10)}</td>
                      <td className="py-2 pr-3">
                        {a.state === 'expired' ? (
                          <span className="font-semibold text-red-700">
                            Expired {Math.abs(a.days)} day{Math.abs(a.days) === 1 ? '' : 's'} ago
                          </span>
                        ) : (
                          <span className="font-semibold text-amber-700">
                            Expires in {a.days} day{a.days === 1 ? '' : 's'}
                          </span>
                        )}
                      </td>
                      <td className="py-2 text-gray-500">{a.source === 'chain' ? 'Registry' : 'Indexer'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

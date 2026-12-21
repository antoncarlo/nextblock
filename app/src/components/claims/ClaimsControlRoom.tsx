'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useReadContracts } from 'wagmi';
import { INSURANCE_VAULT_ABI } from '@/config/contracts';
import {
  useAllClaims,
  CLAIM_STATUS_LABEL,
  formatUsdc,
  type ClaimStatus,
} from '@/hooks/useClaimLifecycle';
import { filterClaims, isOverdue, claimAgeSeconds, severityOf } from '@/lib/claimsqueue';
import { NbTable, TableSkeleton, type NbColumn } from '@/components/nb/Table';
import { Empty, Status } from '@/components/nb/ui';
import { usePaged } from '@/components/workspace/parts';
import { ClaimTimeline } from './ClaimTimeline';
import { EvidencePanel } from './EvidencePanel';
import { AuditTrailPanel } from './AuditTrailPanel';

const SLA_THRESHOLD_SEC = 7n * 24n * 60n * 60n; // 7 days
const STATUS_VALUES = [0, 1, 2, 3, 4, 5] as const;

function shortAddr(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

/**
 * Claims Control Room (sub-project 1): filterable queue of all claims read from
 * the lens, with SLA-age badges and a per-row decision timeline. Read-only;
 * actions live in the embedded ClaimLifecyclePanel.
 */
export function ClaimsControlRoom() {
  const { claims, lensDeployed, isLoading } = useAllClaims();
  const [statusFilter, setStatusFilter] = useState<number | 'all'>('all');
  const [vaultFilter, setVaultFilter] = useState<string>('all');
  const [anomalyOnly, setAnomalyOnly] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  // eslint-disable-next-line
  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  const vaults = Array.from(new Set(claims.map((c) => c.vault)));
  // The vault's own on-chain name; the short address stays when the read fails.
  const names = useReadContracts({
    allowFailure: true,
    contracts: vaults.map((v) => ({ address: v as `0x${string}`, abi: INSURANCE_VAULT_ABI, functionName: 'name' as const })),
    query: { enabled: vaults.length > 0, staleTime: 300_000 },
  });
  const vaultLabel = (v: string) => {
    const r = names.data?.[vaults.indexOf(v as (typeof vaults)[number])];
    return r?.status === 'success' && typeof r.result === 'string' && r.result.length > 0 ? r.result : shortAddr(v);
  };
  const rows = filterClaims(claims, {
    status: statusFilter === 'all' ? undefined : statusFilter,
    vault: vaultFilter === 'all' ? undefined : (vaultFilter as `0x${string}`),
    anomalyOnly,
  });

  const { shown, more } = usePaged(rows, 15);
  const open = expanded === null ? undefined : claims.find((c) => c.claimId.toString() === expanded);

  const columns: NbColumn<(typeof rows)[number]>[] = [
    { key: 'claim', label: 'Claim', cell: (c) => <span className="nb-num">#{c.claimId.toString()}</span> },
    {
      key: 'vault',
      label: 'Vault',
      cell: (c) => (
        <Link href={'/app/vault/' + c.vault} className="nb-table__link">
          {vaultLabel(c.vault)}
        </Link>
      ),
    },
    { key: 'amount', label: 'Amount', align: 'right', cell: (c) => formatUsdc(c.requestedAmount) + ' USDC' },
    {
      key: 'status',
      label: 'Status',
      cell: (c) => {
        const word = CLAIM_STATUS_LABEL[c.status as ClaimStatus] ?? 'Not read';
        return <Status tone={/reject|disput/i.test(word) ? 'danger' : /paid|approved/i.test(word) ? 'positive' : 'neutral'}>{word}</Status>;
      },
    },
    {
      key: 'age',
      label: 'Waiting',
      align: 'right',
      cell: (c) => {
        const days = Number(claimAgeSeconds(c, nowSec) / 86_400n);
        return (days === 1 ? '1 day' : days + ' days') + (isOverdue(c, nowSec, SLA_THRESHOLD_SEC) ? ', over a week' : '');
      },
    },
    { key: 'size', label: 'Size', cell: (c) => (severityOf(c) === 'high' ? 'Large' : 'Ordinary') },
    {
      key: 'open',
      label: 'Detail',
      align: 'right',
      cell: (c) => {
        const id = c.claimId.toString();
        return (
          <button type="button" className="nb-link nb-link--button" aria-expanded={expanded === id} onClick={() => setExpanded(expanded === id ? null : id)}>
            {expanded === id ? 'Close' : 'Open'}
          </button>
        );
      },
    },
  ];

  return (
    <section className="nb-card" aria-labelledby="claims-queue">
      <div className="nb-card__head nb-card__head--wrap">
        <h2 id="claims-queue" className="nb-h2">
          All claims
        </h2>
        <div className="nb-card__tools">
          <select className="nb-control" aria-label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
            <option value="all">All statuses</option>
            {STATUS_VALUES.map((s) => (
              <option key={s} value={s}>
                {CLAIM_STATUS_LABEL[s as ClaimStatus]}
              </option>
            ))}
          </select>
          <select className="nb-control" aria-label="Vault" value={vaultFilter} onChange={(e) => setVaultFilter(e.target.value)}>
            <option value="all">All vaults</option>
            {vaults.map((v) => (
              <option key={v} value={v}>
                {vaultLabel(v)}
              </option>
            ))}
          </select>
          <label className="nb-check">
            <input type="checkbox" checked={anomalyOnly} onChange={(e) => setAnomalyOnly(e.target.checked)} />
            Flagged only
          </label>
        </div>
      </div>

      {!lensDeployed ? (
        <Empty title="Claims cannot be read on this network yet" />
      ) : isLoading && claims.length === 0 ? (
        <TableSkeleton rows={5} />
      ) : rows.length === 0 ? (
        <Empty title={claims.length === 0 ? 'No claim has been filed yet' : 'No claim matches these filters'}>
          {claims.length > 0 && (
            <button
              type="button"
              className="nb-btn nb-btn--secondary nb-btn--sm"
              onClick={() => {
                setStatusFilter('all');
                setVaultFilter('all');
                setAnomalyOnly(false);
              }}
            >
              Clear filters
            </button>
          )}
        </Empty>
      ) : (
        <>
          <NbTable columns={columns} rows={shown} rowKey={(c) => c.claimId.toString()} caption="All claims on record" />
          {more}
        </>
      )}

      {open && (
        <div className="nb-claim" aria-label={'Claim ' + open.claimId.toString()}>
          <h3 className="nb-h3">
            Claim #{open.claimId.toString()} on {vaultLabel(open.vault)}
          </h3>
          <div className="nb-claim__grid">
            <ClaimTimeline claim={open} />
            <EvidencePanel claimId={open.claimId} evidenceHash={open.evidenceHash} />
            <AuditTrailPanel claimId={open.claimId} />
          </div>
        </div>
      )}

      <p className="nb-sheet__note">How long a claim has waited is shown for information. A document is recorded on chain as its fingerprint, not as the file.</p>
    </section>
  );
}
